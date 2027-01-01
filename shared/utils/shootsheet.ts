// Shoot codes, folder paths and the export builders (spec §10). Pure: shared by the
// builder, the shot sheet and the Nitro export routes.
import type { BundleText, TextLine, TextShot } from './textVideos'
import { hasTextVideos } from './textVideos'
import type { BundleStatics } from './statics'
import type { LibraryTick } from './brollLibrary'
import { libraryChannels } from './brollLibrary'
import { buildStaticPlan } from './kanvas'
import type { Beat, SlotContext } from './slots'
import { allSections, beatSections, beatWordings, buildSlotContext, channelSlotsIn, estimateSeconds, joinBeats, parseBeats, parseTakeKey, renderBeats, renderScript, slugify, takeKey } from './slots'
import { parseSlotValues } from './orgProfile'
import type { ItemKind } from './calculator'
import { backdropRoles, isDrawable, needsBroll, planHash } from './klip'

/**
 * 12: a shoot with static formats carries `static` (docs/contract-kanvas.md): its static formats,
 * the brand's design kit, the static copy filled per channel and the stills.
 * 11: hooks and CTAs carry `alternates`, their other wordings, each a take of its own
 * (`<code>-<option>`, docs/contract.md §3).
 * 10: treatments drop `sidecar` and `applies_to`: Klip makes building blocks, and what each
 * treatment needs follows from its `component` (docs/contract.md §5). Only treatments the renderer
 * can draw are listed.
 * 9: each treatment says what Klip makes for it: `description` (what the AI writes its text
 * from), `sidecar` (the sidecar's name, or null for a layout) and `applies_to` (the clips that get
 * one: hook, vo, cta).
 * 8: beats can be shown `screen` (text on a phone screen, not filmed: file null) or `voice_note`;
 * treatments can be curated combinations (`parts`).
 * 7: the plan lists the treatments that are on (`treatments`).
 * 6: VO beats are takes, one per wording (`option`, with alternates), each saying how it's shown
 * (`show`: face or broll); VO items say if they're `standalone`; formats carry `kind` and
 * `beat_display`; the shoot carries `wording_variations`.
 * 5: hooks carry `hook_type` (was `angle`); VOs no longer carry one. 4: VO items carry `hooks` /
 * `ctas`, the codes they're linked to (null = any), and the shoot carries `vo_variations` (with
 * `broll_variations`, now used). 3: b-roll shots no
 * longer carry product_visible or min_clips. 2: custom slot values moved to plan.shoot.
 */
export const SHOOTSHEET_SCHEMA_VERSION = 12
export const DEFAULT_BEATS = ['problem', 'product', 'result']

export interface BundleChannel {
  id: string
  name: string
  slug: string
  folder_slug: string
  /** what's on the channel (still sent in the manifest) */
  dogs?: string[]
  /** the channel's value for each channel slot */
  slot_values: unknown
}

export interface BundleItem {
  id: string
  code: string
  kind: ItemKind
  person_id: string
  channel_id: string | null
  script_snapshot: unknown
  script_override: unknown
  /** hooks and CTAs: wordings 2, 3… of the line, for everyone on the shoot (each its own take) */
  alternates?: string[]
  cta_mode: string | null
  location: string | null
  status: string
  take_notes?: string | null
  sort_order: number
  template_id: string
  /** hooks: the hook type (Confession, Curiosity…) */
  hook_type: string | null
  /** hooks: how to film it, from the template */
  filming_notes?: string | null
  /** hooks: suggested post caption, copied from the template like the script and frozen when planned */
  caption?: string | null
  title?: string | null
  /** VOs: the person on the cast who wrote it. Null = anyone. */
  writer_id?: string | null
  /** VOs: the channel it's for (one of the writer's): everyone on it reads it, there only. Null = each of the writer's */
  cast_channel_id?: string | null
  /** the Library template's source link, if it has one */
  source_url?: string | null
  /** how the filmed clip did, for later shortlists: good ones favoured, bad ones left out */
  rating?: 'good' | 'bad' | null
  /** hooks and CTAs: where it lives. 'shoot' = written in this shoot only; 'product' = kept for the product; null = a general Library one */
  home?: 'shoot' | 'product' | null
  /** VOs: the hook / CTA templates it's linked to; it only goes with those. Empty = any. */
  linked_hooks?: string[]
  linked_ctas?: string[]
  /** VOs: the slug of the product feature it's about (matches feature b-roll folders) */
  feature_slug?: string | null
  format: {
    code: string
    cta_modes: string[]
    beats: string[]
    id?: string
    name?: string
    description?: string | null
    /** beat -> what to write in it (guidance) */
    beat_descriptions?: Record<string, string> | null
    /** beat -> an example line */
    beat_examples?: Record<string, string> | null
    /** beat -> suggested b-roll shots */
    /** modular (Library hook + VO + CTA) or standalone (its first beat is the hook, its last the CTA) */
    kind?: string
    /** beat -> face (the speaker on camera) or broll (their voice over b-roll) */
    beat_display?: Record<string, string> | null
    source_url?: string | null
  } | null
}

/** A standalone format's first and last beats: the video's hook and CTA, filmed like any beat. */
export const STANDALONE_HOOK_BEAT = 'hook'
export const STANDALONE_CTA_BEAT = 'cta'

/** A VO in a standalone format: it opens and closes itself, so it's never paired with hooks or CTAs. */
export const isStandalone = (item: Pick<BundleItem, 'kind' | 'format'>) => item.kind === 'body' && item.format?.kind === 'standalone'

/**
 * Whether any recipe uses an item. VOs always are; hooks and CTAs only go with modular VOs, so a
 * hook or CTA is used only where a modular VO is filmed for its channel. On a shoot of standalone
 * VOs alone, its hooks and CTAs aren't needed and aren't filmed.
 */
export function usedByRecipes(item: Pick<BundleItem, 'kind' | 'channel_id'>, items: Pick<BundleItem, 'kind' | 'format' | 'channel_id'>[]): boolean {
  if (item.kind === 'body') return true
  return items.some(other => other.kind === 'body' && !isStandalone(other)
    && (!other.channel_id || !item.channel_id || other.channel_id === item.channel_id))
}

/**
 * How a VO beat is shown:
 * - face: filmed, the speaker on camera (treatments decide how its footage is used: Over b-roll,
 *   greenscreen, picture-in-picture);
 * - broll: their voice over b-roll. Only in manifests from before formats were footage-agnostic
 *   (Joe, 2026-11-30): a format no longer puts a beat over b-roll, the Over b-roll treatment does;
 * - screen: its text as a message bubble on a phone screen, not filmed (its length is its reading time);
 * - voice_note: a voice-note bubble on that screen, playing the take's sound (filmed like any beat).
 * Set per beat on the format: filmed (face), screen or voice_note.
 */
export type BeatShow = 'face' | 'broll' | 'screen' | 'voice_note'
export const BEAT_SHOWS: BeatShow[] = ['face', 'broll', 'screen', 'voice_note']
export function beatShow(format: Pick<NonNullable<BundleItem['format']>, 'kind' | 'beat_display'> | null | undefined, beat: string): BeatShow {
  const set = format?.beat_display?.[beat]
  // formats are footage-agnostic: a filmed beat is on camera, and treatments decide the rest
  return set === 'screen' || set === 'voice_note' ? set : 'face'
}

/**
 * The beats of a format b-roll can go under (the Over b-roll treatment, greenscreen,
 * picture-in-picture): its filmed VO beats. Never a standalone format's own hook and CTA, which
 * always play their own take, and never a beat on screen or a voice note.
 */
export function brollBeats(format: Pick<NonNullable<BundleItem['format']>, 'kind' | 'beat_display' | 'beats'>): string[] {
  const ends = format.kind === 'standalone' ? [STANDALONE_HOOK_BEAT, STANDALONE_CTA_BEAT] : []
  return format.beats.filter(beat => !ends.includes(beat) && beatShow(format, beat) === 'face')
}
/** a beat shown on screen is text, not filmed: it has no take */
export const isFilmed = (show: BeatShow) => show !== 'screen'

export interface BundleBroll {
  id?: string
  channel_id: string | null
  /** an older shoot's format-beat b-roll: its format (null on a VO's shot, a text format's, or older general product shots) */
  format_id?: string | null
  /** the VO it plays under (b-roll under the VOs, Joe 2026-12-18): its template; null on older shots and text shots */
  body_template_id?: string | null
  /** a VO shot's section of its beat (1, or 2, 3… for a beat with more to say) */
  part?: number
  /** a VO shot's number under its beat and part, never changed: its folder (…/b-roll/<VO>/<beat>/<NN>) */
  shot_number?: number | null
  beat: string
  description: string
  status: string
  sort_order?: number
  /** the product feature this b-roll is for (its folder and the VOs it can go under); null = generic */
  feature?: { slug: string, name: string } | null
  /** a text video format's shot (docs/contract.md §7b): filmed per channel, never under a VO */
  text_format_id?: string | null
  /** the text format (its code names the shot's folder) */
  text_format?: { code: string, name: string } | null
  /** the order it plays in: a VO shot's under its beat and part, a text format shot's place in its format (from 1) */
  position?: number | null
  /** a photo, not a clip (text format shots only) */
  still?: boolean
}

/** A text video format's shot (not a structured format's b-roll). */
export const isTextShot = (shot: Pick<BundleBroll, 'text_format_id'>) => !!shot.text_format_id

/** A shot under a VO's beat (b-roll under the VOs, Joe 2026-12-18), not an older shoot's format-beat b-roll. */
export const isVoShot = (shot: Pick<BundleBroll, 'body_template_id'>) => !!shot.body_template_id

/** A VO shot's place under its VO: the beat's folder name, `-p2`… for a further section ("problem", "problem-p2"). */
export const voShotSection = (shot: Pick<BundleBroll, 'beat' | 'part'>) =>
  `${slugify(shot.beat) || 'misc'}${(shot.part ?? 1) > 1 ? `-p${shot.part}` : ''}`

/** A VO shot's VO on the shoot (its first item: every person's copy has the code and format), if it's still on it. */
export const voOfShot = <I extends Pick<BundleItem, 'kind' | 'template_id'>>(items: I[], shot: Pick<BundleBroll, 'body_template_id'>): I | undefined =>
  shot.body_template_id ? items.find(item => item.kind === 'body' && item.template_id === shot.body_template_id) : undefined

/**
 * A VO beat's shots in the order they play (position, then number). `shots` is the shoot's b-roll;
 * skipped shots are left out unless `skipped`.
 */
export function voBeatShots<S extends Pick<BundleBroll, 'body_template_id' | 'beat' | 'part' | 'position' | 'shot_number' | 'status'>>(
  shots: S[], templateId: string, beat: string, part = 1, { skipped = true }: { skipped?: boolean } = {}
): S[] {
  return shots
    .filter(shot => shot.body_template_id === templateId && shot.beat === beat && (shot.part ?? 1) === part && (skipped || shot.status !== 'skipped'))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || (a.shot_number ?? 0) - (b.shot_number ?? 0))
}

/**
 * Klip holds each b-roll clip on screen for 0.8 to 1.6 s (its shot_min and shot_max), dropping the
 * last clips that don't fit at the minimum and showing the speaker where they run out (docs/contract.md §8).
 */
export const BROLL_SHOT_MIN_SECONDS = 0.8
export const BROLL_SHOT_MAX_SECONDS = 1.6

/**
 * How many shots a VO beat (one section) wants for its length: at least enough to cover it at the
 * longest a clip holds, at most what fits at the shortest (more are dropped). Null for no length.
 */
export function beatShotRange(seconds: number): { min: number, max: number } | null {
  if (!(seconds > 0)) return null
  return { min: Math.max(1, Math.ceil(seconds / BROLL_SHOT_MAX_SECONDS - 1e-9)), max: Math.max(1, Math.floor(seconds / BROLL_SHOT_MIN_SECONDS + 1e-9)) }
}

/** A Library treatment that's on: applied to every recipe that has what it needs (§12b). */
export interface BundleTreatment {
  name: string
  /** what it is: Klip's AI writes the treatment's text from it */
  description?: string | null
  /** layout (which footage plays), overlay (drawn on top) or footage (the editor prepares clips) */
  kind: string
  /** hook, video or cta */
  placement: string
  /** text, speaker_video, old_footage, offer */
  needs: string[]
  component: string
  settings: unknown
  /** a curated combination: the treatments it's made of (each drawn on its own part of the video) */
  parts?: BundleTreatment[]
}

export interface ShootBundle {
  shoot: {
    id?: string
    code: string
    shoot_date: string | null
    status: string
    /** gone (Joe, 2026-12-16): ignored if there; the plan always says 1, for Klip */
    broll_variations?: number
    /** mixed versions per VO per channel (beats swapped between the people cast on it) */
    vo_variations?: number
    /** extra versions per VO from combining alternate beat wordings, per person */
    wording_variations?: number
    submission_rate: number
    /** static ads: extra recipes per copy from its slots' other wordings */
    static_wording_variations?: number
    /** custom slots filled in for this shoot ({{benefit}}…); built-ins fill themselves */
    slot_values?: unknown
  }
  brand: { name: string, slug: string }
  product: { name: string, slug: string }
  people: { id: string, slug: string, name: string }[]
  channels: BundleChannel[]
  items: BundleItem[]
  broll: BundleBroll[]
  /** library b-roll the shoot ticked for its shots instead of filming them (B-roll libraries) */
  libraryBroll?: LibraryTick[]
  /** the Kreate Dropbox folder as a full path ("/UGC"): library clips are given to Klip by full path */
  dropboxRoot?: string
  /** the Library's treatments that are on, applied to the shoot's recipes */
  treatments?: BundleTreatment[]
  /** shoot people linked to each channel; on those channels recipes mix people */
  channelPeople?: Record<string, string[]>
  /** its static formats, static copy and stills (docs/spec-statics.md) */
  statics?: BundleStatics
  /** its text videos: text formats and text (docs/contract.md §7b) */
  text?: BundleText
  /** the org's channel slots (Settings → Scripts): a line that uses one is filmed per channel */
  channelSlots?: string[]
}

// --- codes -----------------------------------------------------------------

/** H = hook, V = body (VO), C = CTA */
/**
 * Whether someone on a channel performs an item there (callers only ask about channels the person
 * is on). Hooks and CTAs: everyone. A VO is read by everyone on its channel: the one picked for it
 * (`cast_channel_id`, one of its writer's), or with none, each channel its writer is on. So a VO
 * for a channel only its writer is on is theirs alone, and one for a shared channel is read by
 * everyone on it, whose beats can then be mixed. `channelPeople` (who on the shoot is on each
 * channel) finds the writer's channels; without it, only the writer reads a VO with no channel.
 */
export function performs(
  item: Pick<BundleItem, 'kind' | 'writer_id' | 'cast_channel_id'>,
  personId: string,
  channelId: string | null,
  channelPeople?: Record<string, string[]>
): boolean {
  if (item.kind !== 'body' || !item.writer_id) return true
  if (item.cast_channel_id) return channelId === item.cast_channel_id
  if (item.writer_id === personId) return true
  return !!channelId && !!channelPeople?.[channelId]?.includes(item.writer_id)
}

export function itemPrefix(kind: ItemKind): 'H' | 'V' | 'C' {
  if (kind === 'hook') return 'H'
  return kind === 'body' ? 'V' : 'C'
}

export function formatItemCode(prefix: string, n: number): string {
  return prefix + String(n).padStart(2, '0')
}

/** The next `count` free codes for a prefix, continuing after the highest one in use. */
export function nextItemCodes(existingCodes: string[], prefix: string, count: number): string[] {
  let highest = 0
  for (const code of existingCodes) {
    const match = code.match(/^([A-Z])(\d+)$/)
    if (match && match[1] === prefix) highest = Math.max(highest, Number(match[2]))
  }
  return Array.from({ length: count }, (_, index) => formatItemCode(prefix, highest + index + 1))
}

/**
 * Every item is filmed per person per channel, but a script that uses no channel slot reads the
 * same on every channel, so the person records it once and that one take fills each channel's
 * spot. Items with the same key are one recording. A draft's script still says {{pet}} (say), so
 * it's per channel; a planned shoot's has each channel's value filled in, so it differs anyway.
 */
export function recordingKey(item: Pick<BundleItem, 'person_id' | 'channel_id' | 'code' | 'script_snapshot' | 'script_override' | 'alternates'>, channelSlots: readonly string[] = []): string {
  const script = JSON.stringify([item.script_override ?? item.script_snapshot ?? '', ...(item.alternates ?? [])])
  const perChannel = channelSlotsIn(script, channelSlots).length > 0
  return `${item.person_id}|${item.code}|${perChannel ? item.channel_id : '*'}|${script}`
}

/** The channels a person films for on a shoot: the shoot's channels they're linked to. */
export function channelsFor(bundle: Pick<ShootBundle, 'channels' | 'channelPeople'>, personId: string) {
  return bundle.channels.filter(channel => bundle.channelPeople?.[channel.id]?.includes(personId))
}

// --- scripts ---------------------------------------------------------------

/** Every channel slot the shoot knows of: the org's, and any a channel on it has a value for. */
function channelSlotNames(bundle: Pick<ShootBundle, 'channels' | 'channelSlots'>): string[] {
  return [...new Set([...(bundle.channelSlots ?? []), ...bundle.channels.flatMap(channel => Object.keys(parseSlotValues(channel.slot_values)))])]
}

/**
 * Channel slots come from the channel. For several channels at once (an item used for every
 * channel, or one line filmed for each), a slot is filled as long as every one of them has a
 * value: it shows each ("my Doberman / my Vizsla") so the person filming can see the options.
 * It's only unfilled when one of them has no value.
 */
export function channelValuesFor(bundle: Pick<ShootBundle, 'channels' | 'channelSlots'>, channelIds: (string | null)[]): Record<string, string | null> {
  const ids = [...new Set(channelIds)]
  const channels = ids.includes(null) ? bundle.channels : bundle.channels.filter(channel => ids.includes(channel.id))
  const values = channels.map(channel => parseSlotValues(channel.slot_values))
  return Object.fromEntries(channelSlotNames(bundle).map((name) => {
    const filled = values.map(value => value[name] ?? '')
    return [name, filled.length && filled.every(Boolean) ? [...new Set(filled)].join(' / ') : null]
  }))
}

export function itemSlotContext(bundle: Pick<ShootBundle, 'shoot' | 'brand' | 'product' | 'channels' | 'channelSlots'>, channelId: string | null): SlotContext {
  return groupSlotContext(bundle, [channelId])
}

/**
 * A slot context for several channels at once: a channel slot reads as every channel's value
 * joined with " / " ("my Vizsla / our two dogs"), for showing one line filmed for each of them.
 */
export function groupSlotContext(bundle: Pick<ShootBundle, 'shoot' | 'brand' | 'product' | 'channels' | 'channelSlots'>, channelIds: (string | null)[]): SlotContext {
  return buildSlotContext({
    brand: bundle.brand.name,
    product: bundle.product.name,
    slotValues: bundle.shoot.slot_values,
    channelValues: channelValuesFor(bundle, channelIds)
  })
}

/**
 * One line from several channels' versions of it: where they differ (usually a channel slot), the
 * variants are joined with " / ", whole words only. "Watch my Vizsla try it" + "Watch our two
 * dogs try it" -> "Watch my Vizsla / our two dogs try it".
 */
export function mergeVariants(texts: string[]): string {
  const unique = [...new Set(texts)]
  if (unique.length <= 1) return unique[0] ?? ''
  const first = unique[0]!
  const shortest = Math.min(...unique.map(text => text.length))
  let prefix = 0
  while (prefix < shortest && unique.every(text => text[prefix] === first[prefix])) prefix++
  // back off to a word boundary
  if (prefix < shortest && first[prefix - 1] !== ' ') prefix = first.lastIndexOf(' ', prefix - 1) + 1
  let suffix = 0
  while (suffix < shortest - prefix && unique.every(text => text[text.length - 1 - suffix] === first[first.length - 1 - suffix])) suffix++
  if (suffix > 0 && first[first.length - suffix] !== ' ') {
    const space = first.indexOf(' ', first.length - suffix)
    suffix = space < 0 ? 0 : first.length - space
  }
  const middles = [...new Set(unique.map(text => text.slice(prefix, text.length - suffix)))]
  return first.slice(0, prefix) + middles.join(' / ') + first.slice(first.length - suffix)
}

export interface ResolvedScript {
  /** hooks and CTAs */
  text: string | null
  /** hooks and CTAs: wordings 2, 3…, slots filled ([] for VOs: theirs are on each beat) */
  alternates: string[]
  /** bodies */
  beats: Beat[] | null
  unfilled: string[]
  overridden: boolean
}

/** The script that will be performed: override over snapshot, slots filled. */
export function resolveItemScript(
  bundle: Pick<ShootBundle, 'shoot' | 'brand' | 'product' | 'channels'>,
  item: Pick<BundleItem, 'kind' | 'channel_id' | 'script_snapshot' | 'script_override' | 'alternates'>
): ResolvedScript {
  const overridden = item.script_override !== null && item.script_override !== undefined
  const source = overridden ? item.script_override : item.script_snapshot
  const context = itemSlotContext(bundle, item.channel_id)
  if (item.kind === 'body') {
    const result = renderBeats(parseBeats(source), context)
    return { text: null, beats: result.beats, unfilled: result.unfilled, overridden, alternates: [] }
  }
  const result = renderScript(typeof source === 'string' ? source : '', context)
  const unfilled = [...result.unfilled]
  const alternates = (item.alternates ?? []).map((wording) => {
    const rendered = renderScript(wording, context)
    for (const name of rendered.unfilled) if (!unfilled.includes(name)) unfilled.push(name)
    return rendered.text
  })
  return { text: result.text, beats: null, unfilled, overridden, alternates }
}

/** The script as one line of text: a VO's beats joined, a hook or CTA's wordings numbered after the first. */
export function scriptAsText(script: ResolvedScript): string {
  if (script.beats) return joinBeats(script.beats)
  return [script.text ?? '', ...script.alternates.map((wording, index) => `[${index + 2}] ${wording}`)].join(' ')
}

/** Items that still have unfilled slots: these block "Mark as planned" and exports. */
export function unfilledItems(bundle: ShootBundle): { code: string, slots: string[] }[] {
  // one entry per code: everyone films the same items, so a code repeats once per person
  const byCode = new Map<string, Set<string>>()
  for (const item of bundle.items) {
    if (item.status === 'skipped') continue
    const slots = resolveItemScript(bundle, item).unfilled
    if (!slots.length) continue
    const set = byCode.get(item.code) ?? new Set<string>()
    for (const slot of slots) set.add(slot)
    byCode.set(item.code, set)
  }
  return [...byCode].map(([code, slots]) => ({ code, slots: [...slots] }))
}

// --- shot list -------------------------------------------------------------

/** Everyone on a shoot films the same list: one entry per template, with one item per person. */
export interface ShotGroup {
  key: string
  kind: ItemKind
  code: string
  template_id: string
  items: BundleItem[]
}

export const templateKey = (item: Pick<BundleItem, 'kind' | 'template_id'>) => `${item.kind}:${item.template_id}`

/** Items grouped by template, in code order (H01, H02, … then U, V, C). */
export function groupShotList(items: BundleItem[]): ShotGroup[] {
  const groups = new Map<string, ShotGroup>()
  for (const item of items) {
    const key = templateKey(item)
    let group = groups.get(key)
    if (!group) {
      group = { key, kind: item.kind, code: item.code, template_id: item.template_id, items: [] }
      groups.set(key, group)
    }
    group.items.push(item)
  }
  return [...groups.values()].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
}

/**
 * What to write back when a shoot is marked planned: snapshots (and overrides) with slots
 * filled, so later edits to templates or the product never change this shoot.
 */
export function planSnapshots(bundle: ShootBundle): {
  id: string
  script_snapshot: string | Beat[]
  script_override: string | Beat[] | null
  alternates: string[]
  caption: string | null
}[] {
  return bundle.items.map((item) => {
    const snapshot = resolveItemScript(bundle, { ...item, script_override: null })
    const override = item.script_override === null || item.script_override === undefined
      ? null
      : resolveItemScript(bundle, item)
    return {
      id: item.id,
      script_snapshot: snapshot.beats ?? snapshot.text ?? '',
      script_override: override ? override.beats ?? override.text ?? '' : null,
      alternates: snapshot.alternates,
      caption: item.caption ? renderScript(item.caption, itemSlotContext(bundle, item.channel_id)).text : null
    }
  })
}

// --- folders ---------------------------------------------------------------

export const KIND_FOLDER: Record<ItemKind, string> = { hook: 'hooks', body: 'vo', cta: 'ctas' }

/**
 * Everything from a shoot lives in its shoot folder. `raw/` and `edited/` have the same tree:
 * Kreate uploads clips into raw/, and editors put each edited clip in the same place under
 * edited/ (same name; the extension can differ). Hooks, VOs and CTAs are files named by code,
 * so their paths here have no extension; captions sit next to their clip under the same name.
 * B-roll is loose footage: clips go straight into their beat folder under their own names.
 * Renders go in the shoot's renders/.
 */
export type ClipStage = 'raw' | 'edited'

/** Paths are relative to the Dropbox `UGC/` root folder. */
export function productFolder(bundle: Pick<ShootBundle, 'brand' | 'product'>): string {
  return `${bundle.brand.slug}/${bundle.product.slug}`
}

/** Named by the shoot code alone (e.g. `S014`), so it never changes if the date moves. */
export function shootFolder(bundle: Pick<ShootBundle, 'brand' | 'product' | 'shoot'>): string {
  return `${productFolder(bundle)}/shoots/${bundle.shoot.code}`
}

/** Everything under raw/ and edited/ is split by channel first: `topdognix/`, `topdogwhiskey/`… */
export function channelFolder(bundle: Pick<ShootBundle, 'channels'>, channelId: string | null): string {
  return bundle.channels.find(c => c.id === channelId)?.slug ?? 'all'
}

/**
 * A hook, VO or CTA within raw/ or edited/, as a file without extension:
 * `<channel>/<kind>/<person>/<code>`. A VO is recorded beat by beat, each beat in its own
 * folder as with b-roll: `<channel>/vo/<person>/problem/V01`; an alternate wording of a beat is
 * its own take beside it, numbered: `problem/V01-2`; a beat's further section too, `problem/V01-p2`
 * (its wordings `problem/V01-p2-2`). `beat` is a take key (see takeKey).
 */
export function takeSpot(bundle: ShootBundle, item: BundleItem, beat: string | null = null): string {
  const person = bundle.people.find(p => p.id === item.person_id)?.slug ?? 'unknown'
  const folder = `${channelFolder(bundle, item.channel_id)}/${KIND_FOLDER[item.kind]}/${person}`
  if (!beat) return `${folder}/${item.code}`
  const take = parseTakeKey(beat)
  // a hook or CTA's other wordings sit beside it: H01-2
  if (!take.beat) return `${folder}/${item.code}-${take.option}`
  return `${folder}/${slugify(take.beat) || 'beat'}/${item.code}${take.part > 1 ? `-p${take.part}` : ''}${take.option > 1 ? `-${take.option}` : ''}`
}

/** A hook, VO or CTA for its channel, relative to the Dropbox `UGC/` root (see takeSpot). */
export function itemPath(bundle: ShootBundle, item: BundleItem, stage: ClipStage = 'raw', beat: string | null = null): string {
  return `${shootFolder(bundle)}/${stage}/${takeSpot(bundle, item, beat)}`
}

/**
 * A b-roll shot's folder for one channel, each channel filming its own. A VO's shot (b-roll under
 * the VOs, Joe 2026-12-18): `<channel>/b-roll/<VO code>/<beat>[-p<part>]/<NN>`. An older shoot's:
 * `<channel>/b-roll/<beat>` for a format's shots (beats are filed by name, so the same beat in
 * different formats shares a folder) and `<channel>/b-roll/general` for general product shots.
 * B-roll for one product feature goes a level down, `…/b-roll/<beat>/<feature slug>`, and only
 * under VOs about that feature; what's directly in the beat folder is generic.
 */
export function brollFolder(bundle: Pick<ShootBundle, 'brand' | 'product' | 'shoot' | 'channels' | 'items'>, shot: Pick<BundleBroll, 'format_id' | 'beat' | 'feature'> & Partial<Pick<BundleBroll, 'text_format_id' | 'text_format' | 'position' | 'body_template_id' | 'part' | 'shot_number'>>, channelId: string | null, stage: ClipStage = 'raw'): string {
  // a VO's shot: b-roll/<VO code>/<beat>[-p<part>]/<NN>, NN its number (never its place in the order)
  if (shot.body_template_id) {
    const code = voOfShot(bundle.items, shot)?.code ?? 'V00'
    const number = String(shot.shot_number ?? shot.position ?? 1).padStart(2, '0')
    return `${shootFolder(bundle)}/${stage}/${channelFolder(bundle, channelId)}/b-roll/${code}/${voShotSection(shot)}/${number}`
  }
  // a text format's shot: b-roll/_text/<format code>/<position> (the underscore keeps it apart from
  // any beat's folder, so a structured VO never draws on it)
  if (shot.text_format_id) return `${shootFolder(bundle)}/${stage}/${channelFolder(bundle, channelId)}/b-roll/_text/${shot.text_format?.code ?? 'TF'}/${shot.position ?? 1}`
  const section = shot.format_id ? slugify(shot.beat) || 'misc' : 'general'
  const feature = shot.feature?.slug ? `/${shot.feature.slug}` : ''
  return `${shootFolder(bundle)}/${stage}/${channelFolder(bundle, channelId)}/b-roll/${section}${feature}`
}

/**
 * Stills for static ads (statics spec §5; Joe 2026-12-12, Kanvas contract v3), one photo each, loose
 * in their folder like b-roll: a product still is the shoot's, taken once by anyone
 * (`raw/stills/product/`); an avatar still is each channel's (`raw/<channel>/stills/avatar/`).
 * `channelId` is the avatar still's channel (product stills ignore it).
 */
export function stillFolder(bundle: ShootBundle, kind: 'product' | 'avatar', channelId: string | null, stage: ClipStage = 'raw'): string {
  if (kind === 'product') return `${shootFolder(bundle)}/${stage}/stills/product`
  return `${shootFolder(bundle)}/${stage}/${channelFolder(bundle, channelId)}/stills/avatar`
}
/** The owner a product still's photo is filed under on the checklist: the shoot, not a channel. */
export const PRODUCT_STILL_OWNER = 'shoot'

// --- recordings ----------------------------------------------------------------

/**
 * Voiceover: VOs and VO CTAs, which play over b-roll. Every take is filmed on camera (video),
 * so their picture is there for treatments; a voiceover's length is checked against its script.
 */
export const isVoiceover = (item: Pick<BundleItem, 'kind' | 'cta_mode'>) =>
  item.kind === 'body' || (item.kind === 'cta' && item.cta_mode === 'vo')

/**
 * The takes a VO is recorded in, one file each: every wording of every section of every filmed beat,
 * as take keys (the beat's name for its first wording, `<beat>~2`… for alternates, `<beat>#2`… for
 * its further sections). A beat shown on screen is
 * text, not filmed, so it has none. A hook or CTA is a take per wording: the line (null), then
 * `~2`, `~3`… for its alternates.
 */
export function itemBeats(item: Pick<BundleItem, 'kind' | 'script_snapshot' | 'format' | 'alternates'>): (string | null)[] {
  if (item.kind !== 'body') return [null, ...(item.alternates ?? []).map((_, index) => takeKey('', index + 2))]
  const takes = parseBeats(item.script_snapshot)
    .filter(beat => isFilmed(beatShow(item.format, beat.beat)))
    .flatMap(beat => beatSections(beat).flatMap(section => beatWordings(section).map(wording => takeKey(beat.beat, wording.option, section.part))))
  return takes.length ? takes : [null]
}

/** "problem", "problem (2)" for its second wording, "problem, part 2" for its second section: how a take is labelled. */
export function takeLabel(key: string): string {
  const take = parseTakeKey(key)
  if (!take.beat) return `wording ${take.option}`
  return `${take.beat}${take.part > 1 ? `, part ${take.part}` : ''}${take.option > 1 ? ` (${take.option})` : ''}`
}

/**
 * One take to film or record: a hook, a CTA or one VO beat, by one person. A script that
 * uses no channel slot is one take for all of the person's channels (`items` holds one item per
 * channel it fills); one that does is a take per channel.
 */
export interface Recording {
  key: string
  kind: ItemKind
  code: string
  person_id: string
  beat: string | null
  items: BundleItem[]
}

export function recordingsOf(items: BundleItem[], channelSlots: readonly string[] = []): Recording[] {
  const byKey = new Map<string, Recording>()
  for (const item of items) {
    for (const beat of itemBeats(item)) {
      const key = `${recordingKey(item, channelSlots)}|${beat ?? ''}`
      let recording = byKey.get(key)
      if (!recording) {
        recording = { key, kind: item.kind, code: item.code, person_id: item.person_id, beat, items: [] }
        byKey.set(key, recording)
      }
      recording.items.push(item)
    }
  }
  return [...byKey.values()]
}



// --- exports ---------------------------------------------------------------

function sortedItems(bundle: ShootBundle): BundleItem[] {
  return [...bundle.items].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
}

/** A shared shot (no channel) is filmed by every channel, into each channel's folder. */
/**
 * The channels that film a b-roll shot: its own channel, or (a shared shot) every channel on the
 * shoot, but only those it can be used on. B-roll only ever goes under a VO on the same channel:
 * a format's shot under VOs with its beat (beats are filed by name, so any format with it), and a
 * product feature's only under VOs about that feature. So it's filmed on channels with such a VO;
 * with none anywhere, nobody films it. A shot with no format (general product shots, before
 * 2026-12-02; Live shoots can still have them) is filmed everywhere.
 */
export function brollChannelIds(
  bundle: { channels: { id: string }[], items: (Pick<BundleItem, 'kind' | 'status' | 'feature_slug' | 'channel_id'> & { template_id?: string, format?: { beats: string[] } | null })[] },
  shot: Pick<BundleBroll, 'channel_id' | 'feature' | 'format_id' | 'beat'> & Partial<Pick<BundleBroll, 'text_format_id' | 'body_template_id'>>
): (string | null)[] {
  const channels = shot.channel_id || !bundle.channels.length ? [shot.channel_id] : bundle.channels.map(channel => channel.id)
  // a text format's shot is filmed on every channel: each channel's text videos use its own footage
  if (shot.text_format_id) return channels
  // a VO's shot: on each channel with that VO
  if (shot.body_template_id) {
    return channels.filter(channelId => bundle.items.some(item =>
      item.kind === 'body' && item.status !== 'skipped' && item.template_id === shot.body_template_id
      && (channelId === null || item.channel_id === channelId)))
  }
  const feature = shot.feature?.slug
  if (!feature && !shot.format_id) return channels
  return channels.filter(channelId => bundle.items.some(item =>
    item.kind === 'body' && item.status !== 'skipped'
    && (!feature || item.feature_slug === feature)
    && (!shot.format_id || !!item.format?.beats.includes(shot.beat))
    && (channelId === null || item.channel_id === channelId)))
}

/**
 * Why a shoot needs b-roll: the treatments on it that play b-roll (Over b-roll, greenscreen,
 * picture-in-picture), by name. Formats are footage-agnostic and hooks and CTAs always play their
 * own take, so treatments alone decide it (Joe, 2026-11-30). Empty when none does: the B-roll tab
 * is greyed out, the checklist leaves b-roll out and the calculator doesn't count it.
 */
export function brollNeeds(bundle: { treatments?: BundleTreatment[] }): string[] {
  return [...new Set((bundle.treatments ?? []).filter(treatment => isDrawable(treatment) && needsBroll(treatment)).map(treatment => treatment.name))]
}

/**
 * Whether a b-roll shot is filmed: a text format's shot always (its text videos are its footage), a
 * structured format's only when a treatment on the shoot plays b-roll (brollNeeds).
 */
export function brollWanted(bundle: { treatments?: BundleTreatment[] }, shot: Pick<BundleBroll, 'text_format_id'> & { from_library?: boolean }): boolean {
  // a shot that is a library clip is never filmed (Joe, 2026-12-11)
  if (shot.from_library) return false
  return isTextShot(shot) || brollNeeds(bundle).length > 0
}

/** Why a shoot films b-roll at all: brollNeeds, plus its text formats. Empty: the B-roll tab is greyed out. */
export function brollReasonsFor(bundle: { treatments?: BundleTreatment[], text?: BundleText }): string[] {
  return [...brollNeeds(bundle), ...(bundle.text?.formats.length ? ['text videos'] : [])]
}

/** About how long one b-roll clip runs, for planning (shots are asked for at under 2s). */
export const BROLL_CLIP_SECONDS = 1.8

/**
 * Planner warnings: VOs whose b-roll would run out. The treatments that play b-roll (Over b-roll,
 * greenscreen, picture-in-picture) play it under every VO beat that's filmed (never the hook or
 * CTA), from the channel's b-roll that can go under the VO (generic, or for its feature): a clip
 * about BROLL_CLIP_SECONDS long, each shot filmed once per channel. A clip never
 * plays twice in a video, so where the VO runs longer than that the speaker shows full frame
 * instead. This says where, from each beat's script length at the speech pace.
 */
export function brollShortfalls(
  bundle: Pick<ShootBundle, 'shoot' | 'items' | 'broll' | 'channels'> & Partial<Pick<ShootBundle, 'treatments'>>,
  wordsPerSecond: number
): string[] {
  const names = brollNeeds(bundle)
  if (!names.length) return []
  const named = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
  const scriptOf = (item: ShootBundle['items'][number]) => item.script_override ?? item.script_snapshot ?? ''
  const seconds = (shots: number) => shots * BROLL_CLIP_SECONDS
  const round = (value: number) => Math.round(value)
  const warnings: string[] = []
  const checked = new Set<string>()
  // b-roll under the VOs (Joe, 2026-12-18): each beat (section) plays its own shots, so say which
  // beats have too few for their length, once per VO
  if (bundle.broll.some(isVoShot) || bundle.shoot.status === 'draft') {
    for (const item of bundle.items) {
      if (item.kind !== 'body' || item.status === 'skipped' || !item.format || checked.has(item.template_id)) continue
      checked.add(item.template_id)
      const under = brollBeats(item.format)
      const thin = allSections(parseBeats(scriptOf(item)))
        .filter(section => under.includes(section.beat))
        .flatMap((section) => {
          const range = beatShotRange(estimateSeconds(section.script, wordsPerSecond))
          const have = voBeatShots(bundle.broll, item.template_id, section.beat, section.part, { skipped: false }).length
          return range && have < range.min ? [`${section.beat}${section.part > 1 ? `, part ${section.part}` : ''} has ${have} of the ${range.min}+ it needs`] : []
        })
      if (!thin.length) continue
      warnings.push(`${item.code}: ${named} play${names.length > 1 ? '' : 's'} b-roll under every VO beat, and the speaker shows where a beat's shots run out: ${thin.join('; ')}. Add shots under those beats (VOs tab), or turn ${names.length > 1 ? 'them' : 'it'} off for this shoot.`)
    }
    return warnings
  }
  for (const item of bundle.items) {
    if (item.kind !== 'body' || item.status === 'skipped' || !item.channel_id || !item.format) continue
    const key = `${item.code}|${item.channel_id}`
    if (checked.has(key)) continue
    checked.add(key)
    const shots = bundle.broll.filter(shot => shot.status !== 'skipped' && !isTextShot(shot)
      && (!shot.feature || shot.feature.slug === (item.feature_slug ?? null))
      && brollChannelIds(bundle, shot).includes(item.channel_id))
    const under = brollBeats(item.format)
    const length = allSections(parseBeats(scriptOf(item)))
      .filter(beat => under.includes(beat.beat))
      .reduce((total, beat) => total + estimateSeconds(beat.script, wordsPerSecond), 0)
    const have = seconds(shots.length)
    if (!length || length <= have) continue
    const channel = bundle.channels.find(entry => entry.id === item.channel_id)?.name ?? ''
    warnings.push(`${item.code}${channel ? ` (${channel})` : ''}: ${named} play${names.length > 1 ? '' : 's'} b-roll under every VO beat, about ${round(length)}s, but its b-roll gives about ${round(have)}s (${shots.length} shot${shots.length === 1 ? '' : 's'}), so those versions show the speaker full frame where the b-roll runs out. Plan more b-roll shots, or turn ${names.length > 1 ? 'them' : 'it'} off for this shoot.`)
  }
  return warnings
}

/**
 * Where a checklist clip target (`item:<id>[:<beat>]`, `broll:<shot>:<channel>:<n>`) sits on the
 * shoot: the shot it's for and a name for it. One person's line is one shot across their channels
 * (the same take fills each), and a b-roll shot is one shot across channels and clips; anything
 * else with the same file is a different shot. Null when the target isn't on the shoot.
 */
export function clipSpotInfo(
  bundle: Pick<ShootBundle, 'items' | 'broll' | 'people' | 'channels' | 'statics'>,
  target: string
): { shot: string, label: string, brollFormat?: string | null, brollFeature?: string | null, brollChannel?: string | null } | null {
  const [kind, id, part] = target.split(':')
  const channelName = (channelId: string | null | undefined) => bundle.channels.find(channel => channel.id === channelId)?.name
  if (kind === 'item') {
    const item = bundle.items.find(entry => entry.id === id)
    if (!item) return null
    const beat = part ? (itemBeats(item).find(name => !!name && slugify(name) === part) ?? part.replace(/-/g, ' ')) : null
    const person = bundle.people.find(entry => entry.id === item.person_id)?.name
    return {
      shot: `item:${item.template_id}|${part ?? ''}|${item.person_id ?? ''}`,
      label: [`${item.code}${beat ? ` ${beat}` : ''}`, person, channelName(item.channel_id)].filter(Boolean).join(' · ')
    }
  }
  if (kind === 'broll') {
    const shot = bundle.broll.find(entry => entry.id === id)
    if (!shot) return null
    return {
      shot: `broll:${shot.id}`,
      label: [`${shot.text_format ? `${shot.text_format.code} ${shot.still ? 'still' : 'shot'} ${shot.position}` : 'b-roll'} "${shot.description}"`, channelName(part === 'shared' ? null : part)].filter(Boolean).join(' · '),
      // its format's section (null: general product shots, which go under any VO)
      brollFormat: shot.format_id ?? null,
      // the feature it shows (null: generic, under any VO) and the channel it's filmed for (null: shared)
      brollFeature: shot.feature?.slug ?? null,
      brollChannel: part && part !== 'shared' ? part : null
    }
  }
  if (kind === 'still') {
    const still = bundle.statics?.stills.find(entry => entry.id === id)
    if (!still) return null
    const owner = still.kind === 'product' ? null : channelName(part)
    return { shot: `still:${still.id}`, label: [`still "${still.description}"`, owner].filter(Boolean).join(' · ') }
  }
  return null
}

function channelSlug(bundle: ShootBundle, channelId: string | null): string | null {
  return bundle.channels.find(channel => channel.id === channelId)?.slug ?? null
}

/**
 * The codes on this shoot of the hook (or CTA) templates a VO is linked to, or null when it isn't
 * linked (it goes with any). Linked ones that aren't on the shoot are left out, so a VO whose links
 * are all missing goes with none.
 */
export function linkedCodes(bundle: Pick<ShootBundle, 'items'>, item: BundleItem, kind: 'hook' | 'cta'): string[] | null {
  const ids = kind === 'hook' ? item.linked_hooks : item.linked_ctas
  if (!ids?.length) return null
  return [...new Set(bundle.items.filter(other => other.kind === kind && ids.includes(other.template_id)).map(other => other.code))].sort()
}

/** The plan (spec §10c): the shoot, people, channels, formats, items and b-roll shots. Part of the manifest. */
/** A text video in the plan (contract §7b): what Klip and the text recipes work from. */
export interface PlanText {
  formats: { code: string, name: string, shots: (TextShot & { position: number })[] }[]
  texts: {
    code: string
    /** text (T##) or, from before, one of the shoot's hooks used as text (H##, scored as that hook) */
    source: 'text' | 'hook'
    /** the format code it plays over; absent (text from before formats held their text): every format */
    format?: string | null
    /** only this channel's videos (its slug); null = every channel */
    channel: string | null
    /** the lines on each channel, slots filled (a channel's own words: its dog's name…) */
    lines: Record<string, TextLine[]>
  }[]
}

/**
 * A shoot's text videos for the plan: each format's shots as they were added, and each text's lines
 * as they'll show on each channel. A hook used as text shows the hook as it's filmed there; other
 * text has its slots filled like any line. Null when the shoot makes none.
 */
export function textPlan(bundle: ShootBundle): PlanText | null {
  const text = bundle.text
  if (!text || !hasTextVideos(text)) return null
  const channelSlug = (id: string | null) => bundle.channels.find(channel => channel.id === id)?.slug ?? null
  return {
    formats: text.formats.map(format => ({
      code: format.code,
      name: format.name,
      shots: format.shots.map((shot, index) => ({ ...shot, position: index + 1 }))
    })),
    texts: text.texts.map(entry => ({
      code: entry.code,
      source: entry.source,
      // only when it has one, so plans made before formats held their text keep their hash
      ...(entry.format_id ? { format: text.formats.find(format => format.id === entry.format_id)?.code ?? null } : {}),
      channel: channelSlug(entry.cast_channel_id),
      lines: Object.fromEntries(bundle.channels
        .filter(channel => !entry.cast_channel_id || channel.id === entry.cast_channel_id)
        .map((channel) => {
          const hook = entry.source === 'hook'
            ? bundle.items.find(item => item.kind === 'hook' && item.template_id === entry.template_id && item.channel_id === channel.id)
            : undefined
          const lines = hook
            ? [{ ...entry.lines[0]!, text: (resolveItemScript(bundle, hook).text ?? entry.lines[0]!.text).replace(/\s+/g, ' ').trim() }, ...entry.lines.slice(1)]
            : entry.lines.map(line => ({
                ...line,
                text: resolveItemScript(bundle, { kind: 'hook', channel_id: channel.id, script_snapshot: line.text, script_override: null, alternates: [] }).text ?? line.text
              }))
          return [channel.slug, lines]
        }))
    }))
  }
}

export function buildShootsheet(bundle: ShootBundle) {
  const staticPlan = buildStaticPlan(bundle)
  const texts = textPlan(bundle)
  const formats = new Map<string, NonNullable<BundleItem['format']>>()
  for (const item of bundle.items) if (item.format) formats.set(item.format.code, item.format)

  return {
    schema_version: SHOOTSHEET_SCHEMA_VERSION,
    shoot: {
      code: bundle.shoot.code,
      date: bundle.shoot.shoot_date,
      brand: { name: bundle.brand.name, slug: bundle.brand.slug },
      product: { name: bundle.product.name, slug: bundle.product.slug },
      // b-roll variations are gone (Joe, 2026-12-16): always one selection, one clip per shot per channel
      broll_variations: 1,
      vo_variations: bundle.shoot.vo_variations ?? 0,
      wording_variations: bundle.shoot.wording_variations ?? 0,
      submission_rate: Number(bundle.shoot.submission_rate),
      slot_values: bundle.shoot.slot_values ?? {}
    },
    people: bundle.people.map(person => ({
      slug: person.slug,
      name: person.name,
      // channels this person is linked to; recipes on a channel can mix its linked people
      channels: bundle.channels.filter(channel => bundle.channelPeople?.[channel.id]?.includes(person.id)).map(channel => channel.slug)
    })),
    channels: bundle.channels.map(channel => ({ slug: channel.slug, folder_slug: channel.folder_slug, dogs: channel.dogs ?? [] })),
    formats: [...formats.values()]
      .sort((a, b) => a.code.localeCompare(b.code))
      .map(format => ({
        code: format.code,
        cta_modes: format.cta_modes,
        kind: format.kind ?? 'modular',
        beats: format.beats,
        // beat -> face or broll, for every beat
        beat_display: Object.fromEntries(format.beats.map(beat => [beat, beatShow(format, beat)]))
      })),
    items: sortedItems(bundle).filter(item => item.status !== 'skipped').map((item) => {
      const script = resolveItemScript(bundle, item)
      const base = {
        code: item.code,
        kind: item.kind,
        person: bundle.people.find(p => p.id === item.person_id)?.slug ?? null,
        channel: channelSlug(bundle, item.channel_id),
        template_id: item.template_id
      }
      // clips as files without extension: file = the edited clip, which the worker reads;
      // raw_file = where it was uploaded. A VO is recorded beat by beat, a file each.
      const folders = { file: itemPath(bundle, item, 'edited'), raw_file: itemPath(bundle, item, 'raw') }
      // a hook or CTA's other wordings: each its own take beside it (H01-2)
      const wordingTakes = () => script.alternates.map((text, index) => ({
        option: index + 2,
        script: text,
        file: itemPath(bundle, item, 'edited', takeKey('', index + 2)),
        raw_file: itemPath(bundle, item, 'raw', takeKey('', index + 2))
      }))
      if (item.kind === 'hook') {
        const caption = item.caption ? renderScript(item.caption, itemSlotContext(bundle, item.channel_id)).text : null
        return { ...base, hook_type: item.hook_type, script: script.text ?? '', caption, ...folders, alternates: wordingTakes() }
      }
      if (item.kind === 'body') {
        // a take per wording of each section of each beat (a beat's further sections carry `part`, 2…)
        const beats = (script.beats ?? []).flatMap(beat => beatSections(beat).flatMap(section => beatWordings(section).map(wording => ({
          beat: beat.beat,
          ...(section.part > 1 ? { part: section.part } : {}),
          option: wording.option,
          script: wording.script,
          hook_type: wording.hook_type,
          show: beatShow(item.format, beat.beat),
          // a beat shown on screen is text: there's no file
          file: isFilmed(beatShow(item.format, beat.beat)) ? itemPath(bundle, item, 'edited', takeKey(beat.beat, wording.option, section.part)) : null,
          raw_file: isFilmed(beatShow(item.format, beat.beat)) ? itemPath(bundle, item, 'raw', takeKey(beat.beat, wording.option, section.part)) : null
        }))))
        // linked hooks / CTAs: the only ones it goes with (null = any); a standalone VO goes with none
        return {
          ...base, format: item.format?.code ?? null, standalone: isStandalone(item), feature: item.feature_slug ?? null,
          hooks: linkedCodes(bundle, item, 'hook'), ctas: linkedCodes(bundle, item, 'cta'), beats
        }
      }
      return { ...base, cta_mode: item.cta_mode, script: script.text ?? '', ...folders, alternates: wordingTakes() }
    }),
    // the treatments that are on and can be drawn: recipes get a version for each one that applies
    // (§12b). Klip makes what each needs from its component (docs/contract.md §5).
    treatments: (bundle.treatments ?? []).filter(isDrawable).map(treatment => ({
      slug: slugify(treatment.name),
      name: treatment.name,
      description: treatment.description ?? null,
      kind: treatment.kind,
      placement: treatment.placement,
      needs: treatment.needs,
      component: treatment.component,
      settings: treatment.settings ?? {},
      // a combination's parts, each as the renderer draws it
      parts: (treatment.parts ?? []).map(part => ({
        slug: slugify(part.name),
        name: part.name,
        description: part.description ?? null,
        kind: part.kind,
        placement: part.placement,
        needs: part.needs,
        component: part.component,
        settings: part.settings ?? {}
      }))
    })),
    // one entry per shot per channel; its clips go loose into the folder, under their own names
    broll: bundle.broll.filter(shot => shot.status !== 'skipped').flatMap(shot =>
      brollChannelIds(bundle, shot).map(channelId => ({
        channel: channelSlug(bundle, channelId),
        general: !shot.format_id && !shot.text_format_id && !shot.body_template_id,
        // a text video format's shot (contract §7b): its format and place in it; a still is a photo,
        // which Klip leaves unedited (only on text shots, so other plans and their hashes don't change)
        ...(shot.text_format_id ? { text_format: shot.text_format?.code ?? null, position: shot.position ?? null, kind: shot.still ? 'still' as const : 'clip' as const } : {}),
        // a VO's shot (contract v10): its VO, the beat's section and its place in the order there
        // (only on VO shots, so older plans and their hashes don't change)
        ...(shot.body_template_id ? { vo: voOfShot(bundle.items, shot)?.code ?? null, part: shot.part ?? 1, position: shot.position ?? null } : {}),
        beat: shot.beat,
        /** the feature slug (its folder); null = generic */
        feature: shot.feature?.slug ?? null,
        description: shot.description,
        folder: brollFolder(bundle, shot, channelId, 'edited'),
        raw_folder: brollFolder(bundle, shot, channelId, 'raw')
      }))),
    // library b-roll the shoot ticked (contract v6): Klip brings each up to date while it edits
    ...(libraryPlan(bundle).length ? { library_broll: libraryPlan(bundle) } : {}),
    // static ads (statics spec): what Kanvas works from, when the shoot has static formats
    ...(staticPlan ? { static: staticPlan } : {}),
    // text videos (contract §7b): only on shoots that make them, so other plans' hashes don't change
    ...(texts ? { text: texts } : {})
  }
}

/** A library clip as Klip is given it in the plan (contract v6): full Dropbox paths. */
export interface LibraryPlanClip {
  file: string
  raw_file: string | null
  /** the b-roll shot it's ticked for */
  shot: string
  /** the channels it fills (slugs): the one that filmed it, or every channel the shot is filmed for */
  channels: string[]
}

/**
 * The library clips a shoot ticked for its shots (B-roll libraries), one per tick, as `plan.library_broll`
 * (contract v6). Paths are full Dropbox paths, so it needs `bundle.dropboxRoot`; none without it.
 */
export function libraryPlan(bundle: ShootBundle): LibraryPlanClip[] {
  const root = bundle.dropboxRoot
  if (!root || !bundle.libraryBroll?.length) return []
  return bundle.libraryBroll.flatMap((tick) => {
    const shot = bundle.broll.find(entry => entry.id === tick.shot_id)
    if (!shot || shot.status === 'skipped') return []
    const channels = libraryChannels(tick.clip, brollChannelIds(bundle, shot)).map(id => channelSlug(bundle, id)).filter((slug): slug is string => !!slug)
    if (!channels.length) return []
    return [{ file: `${root}/${tick.clip.edited_path}`, raw_file: tick.clip.raw_path ? `${root}/${tick.clip.raw_path}` : null, shot: tick.shot_id, channels }]
  }).sort((a, b) => a.file.localeCompare(b.file) || a.shot.localeCompare(b.shot))
}

export type Shootsheet = ReturnType<typeof buildShootsheet>

export const CSV_COLUMNS = ['shoot', 'person', 'kind', 'code', 'channel', 'hook_type', 'cta_mode', 'location', 'script', 'status', 'raw_path'] as const

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** One row per shoot item and b-roll shot. Bodies are joined as `[problem] … [product] … [result] …`. */
export function buildCsv(bundle: ShootBundle): string {
  const rows: unknown[][] = [[...CSV_COLUMNS]]
  for (const item of sortedItems(bundle)) {
    rows.push([
      bundle.shoot.code,
      bundle.people.find(p => p.id === item.person_id)?.slug ?? '',
      item.kind,
      item.code,
      channelSlug(bundle, item.channel_id) ?? '',
      item.hook_type ?? '',
      item.cta_mode ?? '',
      item.location ?? '',
      scriptAsText(resolveItemScript(bundle, item)),
      item.status,
      itemBeats(item).map(beat => itemPath(bundle, item, 'raw', beat)).join(' ')
    ])
  }
  for (const shot of bundle.broll) {
    for (const channelId of brollChannelIds(bundle, shot)) {
      rows.push([
        bundle.shoot.code,
        '',
        'broll',
        '',
        channelSlug(bundle, channelId) ?? '',
        '',
        '',
        '',
        `[${shot.body_template_id ? `${voOfShot(bundle.items, shot)?.code ?? 'VO'} ${shot.beat}${(shot.part ?? 1) > 1 ? ` part ${shot.part}` : ''} #${shot.position ?? 1}` : shot.format_id ? shot.beat : 'general'}] ${shot.description}`,
        shot.status,
        brollFolder(bundle, shot, channelId, 'raw')
      ])
    }
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

const parentFolder = (path: string) => path.slice(0, path.lastIndexOf('/'))

/**
 * Every folder in the skeleton zip, relative to the Dropbox `UGC/` root folder: the folder of every clip
 * in the plan under both raw/ and edited/, plus the shoot's renders/ (spec §10d).
 */
export function skeletonFolders(bundle: ShootBundle): string[] {
  const sheet = buildShootsheet(bundle)
  const shoot = shootFolder(bundle)
  const folders = new Set<string>([`${shoot}/raw`, `${shoot}/edited`, `${shoot}/renders`])
  for (const item of sheet.items) {
    const files = 'beats' in item ? item.beats.flatMap(beat => [beat.file, beat.raw_file]) : [item.file, item.raw_file]
    // beats shown on screen have no file, so no folder
    for (const file of files) if (file) folders.add(parentFolder(file))
  }
  for (const shot of sheet.broll) {
    folders.add(shot.folder)
    folders.add(shot.raw_folder)
  }
  // stills for static ads: product stills the shoot's, avatar stills each channel's
  const stills = bundle.statics?.stills.filter(still => still.status !== 'skipped') ?? []
  if (stills.some(still => still.kind === 'product')) folders.add(stillFolder(bundle, 'product', null))
  if (stills.some(still => still.kind === 'avatar')) for (const channel of bundle.channels) folders.add(stillFolder(bundle, 'avatar', channel.id))
  return [...folders].sort()
}

/**
 * 15: recipes combine the plan's treatments by section (one on the hook, one on the VO, one on
 * the CTA; AUTO_COMBINATIONS_FROM), and greenscreen and picture-in-picture are on the VO only
 * (placement `vo`); curated combinations are no longer in the plan.
 * 14: a b-roll file ticked for several shots on the checklist is listed once under each channel,
 * section and feature it fills (the same `file` in several entries); each entry's `shot` is the one
 * it fills there.
 * 13: the plan follows shoot sheet 12 (`static`), and a Live manifest of a shoot with static formats
 * carries `static_assets`: each still's photos (Kanvas contract v3: the shoot's product photos, and each channel's avatar photos; before it, by channel and person).
 * 12: a hook or CTA clip can be another wording of it (`option` 2, 3…, its file `<code>-<option>`);
 * the plan follows shoot sheet 11.
 * 11: the manifest carries `plan_hash` (what Klip works from, hashed); take clips carry `role`,
 * `blocks` (captions and what treatments need, replacing `caption` and `sidecars`) and `text` (what
 * Klip wrote for treatments), with lengths from Klip's index; the plan follows shoot sheet 10
 * (docs/contract.md §7).
 * 10: take clips carry `sidecars` (treatment sidecar -> its file beside the clip in edited/); the
 * plan follows shoot sheet 9.
 * 9: a VO beat shown on screen is a clip with no file (`file` ''), its text in `script` and its
 * reading time as `duration`; `show` can be screen or voice_note (shoot sheet 8).
 * 8: the plan carries the treatments that are on (shoot sheet 7).
 * 7: VO clips are takes: `option` (which wording of the beat), `show` (face or broll) and, for a
 * standalone hook beat, `hook_type`; the plan follows shoot sheet 6.
 * 21 (2027-01-01): a beat under the VOs plays every shot it has (recipes only, same shape): never the
 * speaker throughout because its clips cover under half of it, and cut down, not dropped, to give the
 * speaker its 1.5 s (Joe). Live shoots before it keep their recipes and batches.
 * 20 (2026-12-18): b-roll under the VOs (contract v10). A shoot's structured b-roll shots belong to a
 * VO's beat (and section), in the order they play: the plan's `broll` entries for them carry `vo`,
 * `part` and `position` (folders `<channel>/b-roll/<VO>/<beat>[-pN]/<NN>`), and their clips carry the
 * same, so recipes play each beat's shots in order. Older shoots' b-roll keeps its shape.
 * 19 (2026-12-04): text videos (contract v8 §7b). The plan has `text` (formats with their shots,
 * text with its lines on each channel) and its text shots in `broll` (with `text_format`, `position`
 * and `kind`); the Live manifest lists text shots' clips as b-roll clips in section
 * `text:<format code>:<position>`, their stills in `text_stills` and each format's songs in
 * `text_tracks`. Only shoots with text videos have any of it.
 * 18 (2026-12-02): no general product shots. B-roll only goes under its own beat (Joe): recipes no
 * longer top a beat (or a backdrop) up with product shots or other beats' clips when its own run
 * short; the speaker shows instead. Same shape.
 * 17 (2026-11-30): b-roll libraries (contract v6): the plan lists the library clips the shoot ticked
 * (`library_broll`, full Dropbox paths), and the Live manifest lists them as b-roll clips by full path.
 * 16 (2026-11-30): formats are footage-agnostic: every filmed VO beat is `face`, a CTA is always
 * `sync`, and the Over b-roll treatment (on the VO only) puts the VO over b-roll; hooks and CTAs,
 * a standalone VO's own too, always play their own take.
 * 6: hook clips carry `hook_type` (was `angle`); VO clips no longer carry one. 5: VO clips carry
 * `hooks` / `ctas`, the codes they only go with (null = any); the plan carries the shoot's
 * `vo_variations`. 4: b-roll clips no
 * longer carry product_visible. 3: clips carry `feature` (VOs the feature they're about, b-roll its
 * feature folder or null).
 */
export const MANIFEST_SCHEMA_VERSION = 21

/**
 * The manifest before the edits are in (spec §14): just the plan, version 0, no clips. Written
 * when the shoot is planned and again when editing starts (for Klip); going Live replaces it with the full one.
 */
export function planManifest(bundle: ShootBundle) {
  return { schema_version: MANIFEST_SCHEMA_VERSION, version: 0, plan_hash: planHash(bundle), generated_at: null, plan: buildShootsheet(bundle), clips: [] }
}

/** Files in the skeleton zip: a `.keep` per folder plus the plan's manifest.json in the shoot folder. */
export function skeletonFiles(bundle: ShootBundle): Record<string, string> {
  const files: Record<string, string> = {}
  for (const folder of skeletonFolders(bundle)) files[`${folder}/.keep`] = ''
  files[`${shootFolder(bundle)}/manifest.json`] = JSON.stringify(planManifest(bundle), null, 2)
  return files
}
