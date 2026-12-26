// The shoot's manifest (spec §14): one index of every clip in edited/, built when the shoot goes
// Live, so batching and later tools read it instead of Dropbox. Pure: the app lists Dropbox and
// reads Klip's index (edited/_klip.json), and passes them in.
//
// Klip edits each take in raw/ into building blocks in edited/: the clip, its captions, and
// whatever the shoot's treatments need (a cut-out, retro captions), plus text for some treatments.
// Its index says what it made; Kreate never inspects edited/ media (docs/contract.md).
//
// Paths here are relative to the shoot's raw/ or edited/ folder, e.g.
// "topdognix/hooks/joe/H01.mov" or "topdognix/b-roll/problem/IMG_4821.mov".

import type { BundleItem, ShootBundle } from './shootsheet'
import type { BeatShow } from './shootsheet'
import { KIND_FOLDER, MANIFEST_SCHEMA_VERSION, beatShow, brollFolder, buildShootsheet, channelFolder, isStandalone, itemBeats, libraryPlan, linkedCodes, resolveItemScript, shootFolder, takeLabel, takeSpot, voOfShot, voShotSection } from './shootsheet'
import type { Ingredient, KlipIndex, KlipTake, TakeBlocks, TakeRole, TakeText } from './klip'
import { BLOCKS, ingredientsFor, isDrawable, isTextIngredient, planHash, takeRole, treatmentIngredients } from './klip'
import { DEFAULT_WORDS_PER_SECOND, beatSections, beatWordings, estimateSeconds, parseBeats, parseTakeKey, slugify, takeWording } from './slots'

const MEDIA = new Set(['mov', 'mp4', 'm4v', 'hevc', 'webm', 'm4a', 'mp3', 'wav', 'aac', 'caf', 'aif', 'aiff'])

const extension = (path: string) => path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : ''
const withoutExtension = (path: string) => path.lastIndexOf('.') > path.lastIndexOf('/') ? path.slice(0, path.lastIndexOf('.')) : path
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
/** a media file (not captions, notes or Klip's index), and not hidden */
export const isMedia = (path: string) => MEDIA.has(extension(path)) && !fileName(path).startsWith('.')
/** one of Klip's blocks beside a clip (<spot>.<block>.<ext>): never a clip of its own */
const isBlockFile = (path: string) => BLOCKS.some(block => withoutExtension(fileName(path)).toLowerCase().endsWith(`.${block}`))
/** a clip in a listing: media, and not a block */
export const isClip = (path: string) => isMedia(path) && !isBlockFile(path)

/** A take's file relative to raw/ or edited/, without extension: "topdognix/vo/joe/problem/V01". */
export const spotPath = (bundle: ShootBundle, item: BundleItem, beat: string | null): string => takeSpot(bundle, item, beat)

/**
 * Every take the shoot's items need: one per item per beat (hooks and CTAs one). Every item that
 * isn't skipped, as in the plan Klip is given (a take filmed but not ticked off on the checklist
 * still counts: Joe 2026-12-26, S016 went Live with no recipes because none was ticked).
 */
export function expectedSpots(bundle: ShootBundle) {
  return bundle.items
    .filter(item => item.status !== 'skipped')
    .flatMap(item => itemBeats(item).map(beat => ({ item, beat, spot: spotPath(bundle, item, beat), role: takeRole(item, beat) })))
}

/** The treatments Klip makes things for: those that are on, can be drawn, and need something. */
export const shootIngredients = (bundle: ShootBundle) => (bundle.treatments ?? [])
  .filter(isDrawable)
  .map(treatment => ({ name: treatment.name, needs: treatmentIngredients(treatment) }))
  .filter(treatment => treatment.needs.length)

/** Does Klip's take have an ingredient (a block made, or text written)? */
function indexHas(take: KlipTake, ingredient: Ingredient) {
  if (isTextIngredient(ingredient)) return !!take.text?.[ingredient]
  return !!take.files[ingredient]
}

// --- checking Klip's work ----------------------------------------------------------

export interface EditsCheck {
  ok: boolean
  problems: string[]
  /** things a person should look at; they never block going Live */
  warnings: string[]
  rawClips: number
  editedClips: number
}

/**
 * Before a shoot goes Live (docs/contract.md §7): Klip's index is there, for this plan; every
 * filmed take was edited, with its clip and captions in edited/; every treatment that's on has its
 * ingredients for the takes it covers; every raw media file is accounted for; and nothing is still
 * waiting on a phone. `index` is edited/_klip.json, parsed (null: not there), or an error reading it.
 */
/** Klip's sidecar beside an edited library clip, `<file>.klip.json` (contract v6): the KlipBroll fields and its edit version. */
export interface LibrarySidecar {
  status: 'edited' | 'failed'
  file: string | null
  duration: number | null
  edit_version?: string | null
  /** Klip's suggestion: is the product in it? */
  product_visible?: boolean | null
  /** "worth a look" (e.g. a re-edit failed and the older edit was kept): a warning, never a blocker */
  review?: { needed: boolean, reasons: string[], notes: string[] }
}

/** A sidecar's text, read leniently: null when it isn't one. */
export function parseLibrarySidecar(text: string | null): LibrarySidecar | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as Partial<LibrarySidecar>
    if (value.status !== 'edited' && value.status !== 'failed') return null
    const strings = (list: unknown) => Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === 'string') : []
    const review = value.review && typeof value.review === 'object'
      ? { needed: value.review.needed === true, reasons: strings(value.review.reasons), notes: strings(value.review.notes) }
      : undefined
    return { status: value.status, file: typeof value.file === 'string' ? value.file : null, duration: typeof value.duration === 'number' ? value.duration : null, edit_version: typeof value.edit_version === 'string' ? value.edit_version : null, product_visible: typeof value.product_visible === 'boolean' ? value.product_visible : null, review }
  } catch {
    return null
  }
}

/**
 * The skipped take a raw file is filed under, as "V11 (Jess, topdogarlo)", or null. A take's files
 * sit at `<channel>/<kind>/<person>/[<beat>/]<code>[-…].<ext>` (takeSpot), so a file matches a
 * skipped item with the same channel, kind, person and code. Only when no take on the plan has it.
 */
export function skippedTakeOf(bundle: ShootBundle, file: string): string | null {
  const parts = file.split('/')
  if (parts.length < 4) return null
  const [channel, kind, person] = parts
  const code = parts.at(-1)!.replace(/\.[^.]+$/, '').split('-')[0]!.toUpperCase()
  const live = (item: BundleItem) => item.status !== 'skipped'
  const matches = bundle.items.filter(item => item.code.toUpperCase() === code
    && KIND_FOLDER[item.kind] === kind
    && channelFolder(bundle, item.channel_id) === channel
    && (bundle.people.find(p => p.id === item.person_id)?.slug ?? 'unknown') === person)
  const skipped = matches.find(item => !live(item))
  if (!skipped || matches.some(live)) return null
  const name = bundle.people.find(p => p.id === skipped.person_id)?.name ?? 'someone'
  const channelName = bundle.channels.find(c => c.id === skipped.channel_id)?.name ?? 'no channel'
  return `${skipped.code} (${name}, ${channelName})`
}

export function checkEdits(
  bundle: ShootBundle,
  raw: string[],
  edited: string[],
  index: KlipIndex | null | { error: string },
  /** `onPhones`: the clips saved on a phone and not uploaded yet, by name (one clip filling several spots once), or how many */
  options: { onPhones?: number | string[], planHash?: string, librarySidecars?: Map<string, LibrarySidecar | null> } = {}
): EditsCheck {
  const problems: string[] = []
  const warnings: string[] = []
  const person = (id: string) => bundle.people.find(p => p.id === id)?.name ?? 'someone'
  const channel = (id: string | null) => bundle.channels.find(c => c.id === id)?.name ?? 'no channel'
  const list = (files: string[]) => files.slice(0, 6).join(', ') + (files.length > 6 ? `… (${files.length - 6} more)` : '')
  const rawMedia = raw.filter(isMedia)
  const done = (editedClips = 0) => ({ ok: !problems.length, problems, warnings, rawClips: rawMedia.length, editedClips })
  const onPhones = Array.isArray(options.onPhones) ? options.onPhones.length : options.onPhones ?? 0
  if (onPhones) {
    const named = Array.isArray(options.onPhones) ? ` (${list(options.onPhones)})` : ''
    problems.push(`${onPhones} clip${onPhones === 1 ? ' is' : 's are'} still on phones${named}: upload them from the checklist on the phone that has them`)
  }

  if (!index) {
    problems.push('Klip hasn\'t finished: there\'s no edited/_klip.json yet')
    return done()
  }
  if ('error' in index) {
    problems.push(index.error)
    return done()
  }
  const expectedHash = options.planHash ?? planHash(bundle)
  if (index.plan_hash !== expectedHash) problems.push('Klip worked from a different plan (the takes or treatments changed since): run Klip again')

  const listed = new Set(edited.map(file => file.toLowerCase()))
  const bySpot = new Map(index.takes.map(take => [take.spot.toLowerCase(), take]))
  const treatments = shootIngredients(bundle)
  const missing = new Map(treatments.map(treatment => [treatment.name, [] as string[]]))

  // library b-roll the shoot ticked (contract v6): Klip brings each up to date as it edits the shoot
  if (options.librarySidecars) {
    const seen = new Set<string>()
    for (const clip of libraryPlan(bundle)) {
      if (seen.has(clip.file)) continue
      seen.add(clip.file)
      const name = clip.file.split('/').pop()
      const sidecar = options.librarySidecars.get(clip.file)
      if (!sidecar) problems.push(`Library b-roll ${name}: not edited for this shoot yet (no ${name}.klip.json beside it)`)
      else if (sidecar.status !== 'edited' || !sidecar.file) problems.push(`Library b-roll ${name}: Klip couldn't edit it`)
      else if (sidecar.review?.needed) warnings.push(`Library b-roll ${name}: ${[...sidecar.review.reasons, ...sidecar.review.notes].join('; ') || 'worth a look'}`)
    }
  }

  for (const { item, beat, spot, role } of expectedSpots(bundle)) {
    const label = `${item.code}${beat ? ` ${takeLabel(beat)}` : ''} (${person(item.person_id)}, ${channel(item.channel_id)})`
    const take = bySpot.get(spot.toLowerCase())
    if (!take) {
      problems.push(`${label}: not edited yet (no take at ${spot})`)
      continue
    }
    if (take.status === 'failed') {
      problems.push(`${label}: Klip couldn't edit it${take.review.reasons.length ? ` (${take.review.reasons.join('; ')})` : ''}`)
      continue
    }
    for (const block of ['clip', 'captions'] as const) {
      const file = take.files[block]
      if (!file) problems.push(`${label}: no ${block === 'clip' ? 'edited clip' : 'captions'} yet`)
      else if (!listed.has(file.toLowerCase())) problems.push(`${label}: edited/${file} isn't in Dropbox`)
    }
    if (take.review.needed) warnings.push(`${label}: ${[...take.review.reasons, ...take.review.notes].join('; ') || 'worth a look'}`)
    // each treatment's ingredients, on the takes it covers
    for (const treatment of treatments) {
      for (const need of treatment.needs.filter(need => need.roles.includes(role))) {
        if (!indexHas(take, need.ingredient)) missing.get(treatment.name)!.push(`${spot} (${need.ingredient})`)
        else if (!isTextIngredient(need.ingredient) && !listed.has(take.files[need.ingredient]!.toLowerCase())) {
          missing.get(treatment.name)!.push(`${spot} (${need.ingredient} not in Dropbox)`)
        }
      }
    }
  }
  for (const [name, spots] of missing) {
    if (spots.length) problems.push(`${name}: missing for ${spots.length} take${spots.length === 1 ? '' : 's'} (${list(spots)})`)
  }

  // every raw media file is accounted for: a take, b-roll, or something Klip set aside
  const known = new Set([...index.takes.map(take => take.raw_file), ...index.broll.map(clip => clip.raw_file)].map(file => file.toLowerCase()))
  const setAside = new Map(index.unknown.map(entry => [entry.raw_file.toLowerCase(), entry.reason]))
  const waiting = rawMedia.filter(file => !known.has(file.toLowerCase()) && !setAside.has(file.toLowerCase()))
  if (waiting.length) problems.push(`Not edited yet: ${list(waiting)}`)
  const duplicates = index.unknown.filter(entry => entry.reason === 'duplicate').map(entry => entry.raw_file)
  const noSpot = index.unknown.filter(entry => entry.reason === 'no spot').map(entry => entry.raw_file)
  if (duplicates.length) problems.push(`More than one file at the same place in raw/, so Klip edited none of them: ${list(duplicates)}`)
  // a file filed under a take that was skipped on the checklist (its folder and code match) isn't
  // misplaced: the plan leaves skipped takes out, so Klip had nowhere to put it. It can't break a video.
  const skippedFiles = new Map<string, string[]>()
  const misplaced: string[] = []
  for (const file of noSpot) {
    const take = skippedTakeOf(bundle, file)
    if (!take) misplaced.push(file)
    else skippedFiles.set(take, [...(skippedFiles.get(take) ?? []), file])
  }
  if (misplaced.length) problems.push(`In raw/ but not where any take or b-roll goes (renamed or misplaced?): ${list(misplaced)}`)
  if (skippedFiles.size) {
    const files = [...skippedFiles.values()].flat()
    const it = files.length === 1 ? 'it' : 'them'
    warnings.push(`Filed under ${skippedFiles.size === 1 ? 'a take' : 'takes'} skipped on the checklist, so Klip left ${it} out: ${[...skippedFiles.keys()].join(', ')} (${list(files)}). Move ${it} out of raw/ if ${files.length === 1 ? 'it isn\'t' : 'they aren\'t'} needed.`)
  }
  const failedBroll = index.broll.filter(clip => clip.status === 'failed').map(clip => clip.raw_file)
  if (failedBroll.length) problems.push(`Klip couldn't edit this b-roll: ${list(failedBroll)}`)

  return done(index.takes.filter(take => take.status === 'edited').length + index.broll.filter(clip => clip.status === 'edited').length)
}

// --- the manifest -----------------------------------------------------------------------

interface ClipBase {
  channel: string
  /**
   * relative to edited/ (what the stitcher reads) and raw/ (where it was uploaded); each keeps
   * its own extension, and raw_file is null when there's no clip at that place in raw/
   */
  file: string
  raw_file: string | null
  /** seconds, from Klip's index */
  duration: number | null
}

export interface TakeClip extends ClipBase {
  kind: 'hook' | 'vo' | 'cta'
  /** the shoot item (one per channel; a take that fills several channels appears once per channel) */
  item_id: string
  person: string
  code: string
  /** VOs: the beat this file is */
  beat: string | null
  /** which wording: of a VO's beat (1 = the first; alternates 2, 3…), or of a hook or CTA (null = the first) */
  option?: number | null
  /** VOs: which section of its beat (a beat extended with more to say: 2, 3…; absent or null = the first) */
  part?: number | null
  /** VOs: how many sections its beat has (absent = 1): a version needs every one */
  parts?: number
  /**
   * VOs: how the beat is shown: the speaker on camera (face), their voice over b-roll (broll), a
   * voice-note bubble (voice_note), or text on screen (screen: not filmed, so no file; `script` is
   * the message and `duration` its reading time)
   */
  show?: BeatShow | null
  /** VOs: a standalone format's VO, which opens and closes itself (its hook and cta beats) */
  standalone?: boolean
  /** VOs: the format */
  format: string | null
  /** VOs: the slug of the product feature it's about; feature b-roll only goes under VOs about its feature */
  feature: string | null
  /** VOs: the hook / CTA codes it's linked to, the only ones it goes with; null = any */
  hooks?: string[] | null
  ctas?: string[] | null
  /** CTAs: sync (on camera) or vo (over b-roll) */
  mode: string | null
  /** hooks, and a standalone VO's hook-beat wordings: the hook type */
  hook_type: string | null
  script: string
  /** the take's role (docs/contract.md §3): hook, cta, or a VO beat */
  role: TakeRole
  /** its blocks beside `file` in edited/: captions, and what the shoot's treatments need (null: not filmed) */
  blocks: TakeBlocks | null
  /** text Klip wrote for treatments (a search query, placed text), when they need it */
  text?: TakeText
  /** sent as sound only (Klip's index): no speaker to cut to where b-roll runs out */
  audio_only?: true
}

export interface BrollClip extends ClipBase {
  kind: 'broll'
  /** the beat folder it's filed in ("problem", "product"…), or "general" for product shots */
  section: string
  /** the feature folder inside it (b-roll/<beat>/<feature>/), a feature slug; null = generic, for any VO */
  feature: string | null
  /** the b-roll shot it was filmed for, when it was added in the checklist */
  shot: { id: string, description: string, beat: string, general: boolean } | null
  /**
   * b-roll under the VOs (manifest 20): the VO whose beat it plays under (its code), the beat's
   * section (1, 2…) and the shot's place in the order there; `section` is the beat. Absent on older
   * shoots' b-roll, which pools by `section` and `feature`.
   */
  vo?: string
  part?: number
  position?: number
}

export type ManifestClip = TakeClip | BrollClip

/** A b-roll clip ticked for a shot on the checklist: the shot, and the channel it's for (null: shared). */
export interface BrollTick { shot: string, channel: string | null }

/** A song for text videos, as recipes get it. */
export interface TextTrack { id: string, title: string, path: string, duration: number }

/** A text format shot's section among a channel's b-roll clips: never a beat's (it has a colon). */
export const textSection = (formatCode: string, position: number) => `text:${formatCode}:${position}`

export interface Manifest {
  schema_version: number
  version: number
  /** what Klip works from, hashed (docs/contract.md §7): Klip copies it into its index */
  plan_hash?: string
  generated_at: string
  /** the plan: shoot, people, channels, formats, items and b-roll shots (shootsheet) */
  plan: ReturnType<typeof buildShootsheet>
  clips: ManifestClip[]
  /**
   * Static ads (MANIFEST_SCHEMA_VERSION 13): each still's photos once filmed, relative to the shoot
   * folder: product stills by channel, avatar stills by person.
   */
  /** the stills' photos (Kanvas contract v3): the shoot's product photos, each channel's avatar photos */
  static_assets?: { product: string[], avatar: Record<string, string[]> }
  /**
   * text videos (contract §7b, manifest 19): each channel's stills for each text format shot, by
   * `<format code>:<position>`, relative to the shoot folder (raw: Klip doesn't edit them)
   */
  text_stills?: Record<string, Record<string, string[]>>
  /** text videos: each text format's songs, by format code, with absolute Dropbox paths */
  text_tracks?: Record<string, TextTrack[]>
  /**
   * What the edit check found, when someone marked it ready anyway. Missing takes aren't in
   * `clips` and clips without a length can't go in recipes, so recipes needing them aren't made.
   */
  overridden?: string[]
}

/**
 * The manifest for a shoot whose edits check out, from Klip's index (edited/_klip.json).
 * `brollShots` maps a b-roll clip's raw path to every shot (and channel) it's ticked for on the
 * checklist (its clip records: one file can fill shots on several channels and beats).
 */
export function buildManifest(
  bundle: ShootBundle,
  index: KlipIndex,
  options: { version: number, generatedAt: string, brollShots?: Map<string, BrollTick[]>, overridden?: string[], wordsPerSecond?: number, stills?: Manifest['static_assets'], librarySidecars?: Map<string, LibrarySidecar | null>, textStills?: Manifest['text_stills'], textTracks?: Manifest['text_tracks'] }
): Manifest {
  const clips: ManifestClip[] = []
  const personSlug = (id: string) => bundle.people.find(p => p.id === id)?.slug ?? 'unknown'
  const bySpot = new Map(index.takes.filter(take => take.status === 'edited' && take.files.clip).map(take => [take.spot.toLowerCase(), take]))
  const treatments = (bundle.treatments ?? []).filter(isDrawable)

  for (const { item, beat, spot, role } of expectedSpots(bundle)) {
    const indexed = bySpot.get(spot.toLowerCase())
    if (!indexed) continue
    const script = resolveItemScript(bundle, item)
    // a VO take: one wording of one beat; a hook or CTA's other wording: just its option
    const parsed = beat ? parseTakeKey(beat) : null
    const take = parsed?.beat ? parsed : null
    const option = parsed?.option ?? 1
    const wording = take ? takeWording(script.beats, beat!) ?? null : null
    const sections = take ? beatSections(script.beats?.find(b => b.beat === take.beat) ?? { beat: take.beat, script: '' }).length : 1
    // the blocks the shoot needs of this take: captions always, plus its treatments' blocks
    const blocks: TakeBlocks = { captions: indexed.files.captions }
    const text: TakeText = {}
    for (const ingredient of ingredientsFor(treatments, role)) {
      if (isTextIngredient(ingredient)) {
        const written = indexed.text?.[ingredient]
        if (written) Object.assign(text, { [ingredient]: written })
      } else {
        blocks[ingredient] = indexed.files[ingredient] ?? null
      }
    }
    clips.push({
      kind: item.kind === 'body' ? 'vo' : item.kind,
      role,
      channel: channelFolder(bundle, item.channel_id),
      item_id: item.id,
      person: personSlug(item.person_id),
      code: item.code,
      beat: take?.beat ?? null,
      option: take ? take.option : option > 1 ? option : null,
      ...(take && take.part > 1 ? { part: take.part } : {}),
      ...(take && sections > 1 ? { parts: sections } : {}),
      show: take ? beatShow(item.format, take.beat) : null,
      ...(item.kind === 'body' ? { standalone: isStandalone(item) } : {}),
      format: item.format?.code ?? null,
      feature: item.kind === 'body' ? item.feature_slug ?? null : null,
      hooks: item.kind === 'body' ? linkedCodes(bundle, item, 'hook') : null,
      ctas: item.kind === 'body' ? linkedCodes(bundle, item, 'cta') : null,
      mode: item.cta_mode,
      hook_type: item.kind === 'hook' ? item.hook_type : wording?.hook_type ?? null,
      script: take ? wording?.script ?? '' : option > 1 ? script.alternates[option - 2] ?? '' : script.text ?? '',
      file: indexed.files.clip!,
      raw_file: indexed.raw_file,
      blocks,
      ...(Object.keys(text).length ? { text } : {}),
      ...(indexed.audio_only ? { audio_only: true as const } : {}),
      duration: indexed.duration ?? null
    })
  }

  // beats shown on screen: text, not filmed. Each wording is a clip with no file, its length the
  // time to read it (plus a moment for the typing dots), for every filmed VO that has them.
  const pace = options.wordsPerSecond || DEFAULT_WORDS_PER_SECOND
  const filmedVos = new Set(clips.filter(clip => clip.kind === 'vo').map(clip => (clip as TakeClip).item_id))
  for (const item of bundle.items.filter(item => item.kind === 'body' && filmedVos.has(item.id))) {
    const script = resolveItemScript(bundle, item)
    for (const beat of parseBeats(item.script_snapshot)) {
      if (beatShow(item.format, beat.beat) !== 'screen') continue
      const resolved = script.beats?.find(b => b.beat === beat.beat) ?? beat
      const sections = beatSections(resolved)
      for (const section of sections) for (const wording of beatWordings(section)) {
        clips.push({
          kind: 'vo',
          role: takeRole(item, beat.beat),
          channel: channelFolder(bundle, item.channel_id),
          item_id: item.id,
          person: personSlug(item.person_id),
          code: item.code,
          beat: beat.beat,
          option: wording.option,
          ...(section.part > 1 ? { part: section.part } : {}),
          ...(sections.length > 1 ? { parts: sections.length } : {}),
          show: 'screen',
          standalone: isStandalone(item),
          format: item.format?.code ?? null,
          feature: item.feature_slug ?? null,
          hooks: linkedCodes(bundle, item, 'hook'),
          ctas: linkedCodes(bundle, item, 'cta'),
          mode: null,
          hook_type: wording.hook_type,
          script: wording.script,
          file: '',
          raw_file: null,
          blocks: null,
          duration: estimateSeconds(wording.script, pace) + 1
        })
      }
    }
  }

  // b-roll: every clip Klip edited in each channel's b-roll folders (the folders are kept, only the
  // extension changes). A clip in a feature folder (b-roll/<beat>/<feature>/) is for that feature;
  // one directly in the beat folder is generic. One ticked on the checklist for several shots (on
  // any channels and beats) is one file, listed once under each channel, beat and feature it fills,
  // so recipes there can use it; one dropped in Dropbox by hand is where its folder says.
  const shots = new Map(bundle.broll.filter(shot => shot.id).map(shot => [shot.id!, shot]))
  const ticksByName = new Map([...(options.brollShots ?? [])].map(([path, ticks]) => [withoutExtension(path).toLowerCase(), ticks]))
  const channelSlugOf = (id: string | null) => bundle.channels.find(channel => channel.id === id)?.slug ?? null
  type Shot = (typeof bundle.broll)[number]
  type Place = { channel: string, section: string, feature: string | null, shot: BrollClip['shot'], vo?: string, part?: number, position?: number }
  // where a shot's clips go: a VO's shot under its VO, beat section and place in the order (b-roll
  // under the VOs); an older shoot's under its beat (or general) and feature; a text format's in its
  // own section, never under a VO (contract §7b)
  const placeOf = (shot: Shot): Omit<Place, 'channel'> => ({
    section: shot.text_format_id ? textSection(shot.text_format?.code ?? 'TF', shot.position ?? 1) : shot.format_id || shot.body_template_id ? slugify(shot.beat) || 'misc' : 'general',
    feature: shot.body_template_id || shot.text_format_id ? null : shot.feature?.slug ?? null,
    shot: { id: shot.id!, description: shot.description, beat: shot.beat, general: !shot.format_id && !shot.body_template_id && !shot.text_format_id },
    ...(shot.body_template_id ? { vo: voOfShot(bundle.items, shot)?.code ?? 'V00', part: shot.part ?? 1, position: shot.position ?? shot.shot_number ?? 1 } : {})
  })
  // a VO shot's folder (<channel>/b-roll/<VO>/<beat>[-pN]/<NN>/): the shot with that number there
  const voFolderShot = (code: string, section: string, number: number) => bundle.broll.find(shot => !!shot.body_template_id
    && voOfShot(bundle.items, shot)?.code === code && voShotSection(shot) === section && (shot.shot_number ?? shot.position) === number)
  // each place once: a VO's shot by its own place (one file can fill shots under several VOs), an
  // older shoot's by channel, section and feature
  const pushPlaces = (clip: { file: string, raw_file: string, duration?: number | null }, places: Place[]) => {
    const listed = new Set<string>()
    for (const place of places) {
      const key = place.vo ? `${place.channel}|vo|${place.shot?.id}` : `${place.channel}|${place.section}|${place.feature ?? ''}`
      if (listed.has(key)) continue
      listed.add(key)
      clips.push({
        kind: 'broll',
        channel: place.channel,
        section: place.section,
        feature: place.feature,
        file: clip.file,
        raw_file: clip.raw_file,
        duration: clip.duration ?? null,
        shot: place.shot,
        ...(place.vo ? { vo: place.vo, part: place.part, position: place.position } : {})
      })
    }
  }
  for (const clip of index.broll) {
    if (clip.status !== 'edited' || !clip.file) continue
    const file = clip.file
    // a text format shot's folder: <channel>/b-roll/_text/<format code>/<position>/
    const text = file.match(/^([^/]+)\/b-roll\/_text\/([^/]+)\/(\d+)\/[^/]+$/)
    // a VO shot's folder: <channel>/b-roll/<VO code>/<beat>[-pN]/<NN>/
    const vo = text ? null : file.match(/^([^/]+)\/b-roll\/([A-Z]+\d+)\/([^/]+)\/(\d+)\/[^/]+$/)
    const match = text || vo ? null : file.match(/^([^/]+)\/b-roll\/([^/]+)\/(?:([^/]+)\/)?[^/]+$/)
    if (!match && !text && !vo) continue
    const ticked: Place[] = (ticksByName.get(withoutExtension(clip.raw_file).toLowerCase()) ?? []).flatMap((tick) => {
      const shot = shots.get(tick.shot)
      return shot ? [{ channel: channelSlugOf(tick.channel) ?? file.split('/')[0]!, ...placeOf(shot) }] : []
    })
    if (vo) {
      // dropped in by hand: the shot its folder names
      const shot = voFolderShot(vo[2]!, vo[3]!, Number(vo[4]))
      pushPlaces({ ...clip, file }, ticked.length ? ticked : shot ? [{ channel: vo[1]!, ...placeOf(shot) }] : [])
      continue
    }
    const [, folderChannel, folderSection, folderFeature] = (text
      ? [text[0], text[1], textSection(text[2]!, Number(text[3])), undefined]
      : match) as unknown as [string, string, string, string | undefined]
    pushPlaces({ ...clip, file }, ticked.length ? ticked : [{ channel: folderChannel, section: folderSection, feature: folderFeature ?? null, shot: null }])
  }

  // library b-roll (contract v6): each ticked clip Klip has edited, by full Dropbox path, under the
  // shot's beat and feature on each channel it fills, so recipes there pool it with that beat's clips
  for (const clip of libraryPlan(bundle)) {
    const sidecar = options.librarySidecars?.get(clip.file)
    const shot = shots.get(clip.shot)
    if (!sidecar || sidecar.status !== 'edited' || !sidecar.file || !shot) continue
    const tick = bundle.libraryBroll?.find(entry => entry.shot_id === clip.shot && clip.file.endsWith(`/${entry.clip.edited_path}`))
    for (const channel of clip.channels) {
      clips.push({
        kind: 'broll',
        channel,
        ...placeOf(shot),
        file: clip.file,
        raw_file: clip.raw_file,
        duration: sidecar.duration ?? (tick?.clip.duration === null || tick?.clip.duration === undefined ? null : Number(tick.clip.duration))
      })
    }
  }

  const plan = buildShootsheet(bundle)
  return {
    schema_version: MANIFEST_SCHEMA_VERSION,
    version: options.version,
    plan_hash: planHash(bundle),
    generated_at: options.generatedAt,
    plan,
    clips,
    // the stills' photos, for static recipes (only for a shoot with static formats)
    ...('static' in plan ? { static_assets: options.stills ?? { product: [], avatar: {} } } : {}),
    // text videos: their stills and songs (only for a shoot that makes them)
    ...('text' in plan ? { text_stills: options.textStills ?? {}, text_tracks: options.textTracks ?? {} } : {}),
    ...(options.overridden?.length ? { overridden: options.overridden } : {})
  }
}

/** A b-roll clip's raw path (relative to raw/), from where the checklist uploaded it. */
export function relativeToStage(bundle: ShootBundle, fullPath: string, root: string, stage: 'raw' | 'edited') {
  const prefix = `${root}/${shootFolder(bundle)}/${stage}/`.toLowerCase()
  return fullPath.toLowerCase().startsWith(prefix) ? fullPath.slice(prefix.length) : null
}

/** Where a b-roll clip for a shot goes, relative to raw/: its channel's beat (or general) folder. */
export const brollFolderRelative = (bundle: ShootBundle, shot: Parameters<typeof brollFolder>[1], channelId: string | null) =>
  brollFolder(bundle, shot, channelId, 'raw').slice(`${shootFolder(bundle)}/raw/`.length)

/**
 * Text videos (contract §7b): each channel's stills for each text format shot, by
 * `<format code>:<position>`, as `raw/...` paths relative to the shoot folder. A photo counts where
 * its folder is (`<channel>/b-roll/_text/<format>/<position>/`) and for every shot it was ticked for
 * on the checklist (one photo can fill linked stills). `rawRelative` is relative to raw/.
 */
export function textStillAssets(
  rawRelative: string[],
  ticks: Map<string, BrollTick[]>,
  bundle: Pick<ShootBundle, 'broll' | 'channels'>
): Record<string, Record<string, string[]>> {
  const image = /\.(jpe?g|png|webp)$/i
  const out: Record<string, Record<string, string[]>> = {}
  const add = (channel: string, key: string, path: string) => {
    const list = ((out[channel] ??= {})[key] ??= [])
    if (!list.includes(`raw/${path}`)) list.push(`raw/${path}`)
  }
  const ticksByPath = new Map([...ticks].map(([path, entries]) => [path.toLowerCase(), entries]))
  for (const path of [...rawRelative].sort()) {
    if (!image.test(path)) continue
    const folder = path.match(/^([^/]+)\/b-roll\/_text\/([^/]+)\/(\d+)\/[^/]+$/)
    if (folder) add(folder[1]!, `${folder[2]}:${Number(folder[3])}`, path)
    for (const tick of ticksByPath.get(path.toLowerCase()) ?? []) {
      const shot = bundle.broll.find(entry => entry.id === tick.shot)
      const channel = bundle.channels.find(entry => entry.id === tick.channel)?.slug
      if (shot?.text_format_id && shot.still && channel) add(channel, `${shot.text_format?.code ?? 'TF'}:${shot.position ?? 1}`, path)
    }
  }
  return out
}
