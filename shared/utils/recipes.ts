// Recipes and batches (spec §14), from the shoot's manifest. Pure: the app passes the manifest
// in and writes the files out.
//
// A recipe is Hook → VO → CTA, all filmed for one channel.
// - Modular VO: one person's Library hook, VO (every beat) and Library CTA.
// - Standalone VO: the VO alone. Its first beat is the hook and its last the CTA, filmed as
//   takes like any beat; it's never paired with Library hooks or CTAs.
// Versions of a VO:
// - its first wordings, by one person (the base);
// - wording mixes: up to `wording_variations` other combinations of the beats' alternate
//   wordings, by one person;
// - cast mixes: up to `vo_variations` mixes of a VO cast on several people on the channel, beats
//   from different people (first wordings), with anyone's Library hook and CTA on the channel.
// Each beat is shown as the speaker on camera (face: no b-roll) or their voice over b-roll. A
// b-roll beat is covered by b-roll from that channel, filed under that beat, added clip by clip
// until their combined length covers the beat (never looped or slowed), topped up with general
// product shots only when the beat's own clips run short. Fresh clips first; a clip can come back
// later in the video, but never straight after itself. A VO
// CTA plays over b-roll too: product shots first. The stitcher trims. Each version + hook + CTA
// gets one b-roll selection (b-roll variations are gone, Joe 2026-12-16: they added little variety
// and had people filming one clip several times; a manifest's `broll_variations` is ignored).
// B-roll filed for a product feature (b-roll/<beat>/<feature>/) only goes under VOs about that
// feature; generic b-roll goes under any VO. A VO linked to hooks and/or CTAs only goes with those
// (by code); the link is one-way, so they still go with other VOs.
// Treatments (the Library's, the ones that are on): every recipe also gets one version per
// treatment that applies to it, alongside the untreated one (one treatment per version). A layout
// treatment (face to camera, over b-roll) re-lays the VO's beats (and a standalone VO's own hook
// and CTA) and is skipped where it changes nothing (the speaker shows where b-roll runs out); Library hooks
// and CTAs keep their own mode. Other treatments apply when the recipe has what they need: the
// speaker's video (every take filmed), the shoot's {{offer}}, and the ingredients Klip makes for
// the treatment's component (a cut-out, retro captions, a search query, placed text) on every take
// the treatment covers (docs/contract.md §5). A treated version keeps the untreated version's files:
// the renderer composes the treatment from the takes' blocks. Only treatments the renderer can draw
// get versions.
//
// Paths are relative to the shoot's edited/ folder.

import type { BrollClip, Manifest, TakeClip } from './manifest'
import type { BeatShow } from './shootsheet'
import type { TakeBlocks, TakeRole, TakeText } from './klip'
import { COMPANION_COMPONENTS, backdropRoles, combinationsOf, combinedTreatment, hasIngredient, isDrawable, isLoneCompanion, treatmentIngredients } from './klip'
import { parseBeats, slugify, takeKey, wordingCombinations } from './slots'

/**
 * The most wording mixes a shoot can make: every combination of a VO's beats' wordings other than
 * the first ones, or of a hook's and a CTA's wordings. More than this adds nothing.
 */
export function wordingMixesAvailable(items: { kind: string, script_snapshot: unknown, alternates?: string[] }[]): number {
  const wordings = (kind: string) => Math.max(1, ...items.filter(item => item.kind === kind).map(item => 1 + (item.alternates?.length ?? 0)))
  return Math.max(0, wordings('hook') * wordings('cta') - 1, ...items
    .filter(item => item.kind === 'body')
    .map(item => wordingCombinations(parseBeats(item.script_snapshot)) - 1))
}

/**
 * recipes.json's version.
 * 6 (2026-12-01, contract 7): every recipe has a treatment. The version with no other one carries the
 * built-in Face to camera (`FACE_TO_CAMERA_TREATMENT`, a `layout` face) instead of null; drawn the
 * same, same IDs. Kreate keeps it null inside and writes the object out (`recipesForFile`).
 * 5 (2026-11-30): b-roll never repeats in a video. Each part played over b-roll (`hook`, every beat,
 * `cta`) carries `speaker_from`: the second into the part where its b-roll runs out and the speaker's
 * take shows full frame, no treatment on it, to the end of the part (0: the whole part; null: the
 * b-roll covers it).
 * 4: `hook` and `cta` carry `option`, which wording of a Library hook or CTA it is (1 = the line;
 * 2, 3… its other wordings, a take each: `<code>-<option>`); IDs name it the same way.
 * (4, 2026-11-27, same shape: a greenscreen or picture-in-picture version carries b-roll under every
 * take it covers, `hook.broll`, each beat's `broll` and `cta.broll`, face beats included.)
 * 3: each take (hook, cta, every beat) carries `blocks` (its captions, and what the shoot's
 * treatments need: `cutout`, `captions-retro`) and `klip_text` (a search query, placed text),
 * replacing `hook.caption`, `cta.caption` and `vo_captions`; a treated version keeps the untreated
 * version's files, and its `treatment` drops `sidecar` and `applies_to` (docs/contract.md §7).
 * 2: treated versions, with files swapped for Klip's treated copies.
 * 7 (2026-12-04, contract v8): text videos, `kind: "text"` (shared/utils/textRecipes.ts), beside the
 * structured recipes, which are unchanged (no `kind`).
 * 8 (2026-12-17, contract v9): beat sections. Every `vo.beats` entry carries `part`; a beat extended
 * with more to say is an entry per section, in order, with the same `beat`.
 */
export const RECIPES_SCHEMA_VERSION = 8
/** the recipes.json version before beat sections: a Klip before contract 9 refuses anything newer */
const BEFORE_BEAT_SECTIONS = 7

/**
 * recipes.json's version for these recipes: 8 only when one has a beat's further section, so a Klip
 * before contract 9 (which refuses a newer file) keeps rendering every shoot without them.
 */
export const recipesFileVersion = (recipes: Recipe[]) =>
  recipes.some(recipe => recipe.vo.beats.some(beat => beat.part > 1)) ? RECIPES_SCHEMA_VERSION : BEFORE_BEAT_SECTIONS

/** the manifest schema from which treatments on different sections are combined automatically */
export const AUTO_COMBINATIONS_FROM = 15
/** the manifest schema from which a layout re-lays only the VO's beats, never a standalone VO's own hook and CTA */
export const FOOTAGE_AGNOSTIC_FROM = 16
/** the manifest schema from which b-roll only goes under its own beat: no product shots or other beats' clips topping a beat up */
export const FORMAT_BROLL_ONLY_FROM = 18
/** From this manifest version a beat under the VOs plays every shot it has: see fill's `keepAll` */
export const KEEP_ALL_BROLL_FROM = 21

export interface RecipeBeat {
  beat: string
  /**
   * which section of the beat (1 = the beat itself): a beat extended with more to say is several
   * takes, each its own entry here, in order, with the same `beat` (contract v9)
   */
  part: number
  /** which wording of the beat's section (1 = the first) */
  option: number
  /** who recorded this beat (a mixed VO's beats come from different people) */
  person: string
  /** the speaker on camera (face), their voice over b-roll (broll), a voice-note bubble (voice_note) or a message on screen (screen) */
  show: BeatShow
  /** the VO recording for this beat: its clip ('' for a beat shown on screen: it isn't filmed) */
  vo: string
  /** the beat's other blocks in edited/: captions, and what the shoot's treatments need (null: not filmed) */
  blocks: TakeBlocks | null
  /** text Klip wrote for treatments (null: none) */
  klip_text: TakeText | null
  /** a beat shown on screen: its message */
  text: string | null
  duration: number
  /** b-roll under it, in order: their combined length covers the beat (none for a face beat) */
  broll: string[]
  /** where the b-roll runs out: the speaker's take, full frame, from this second to the end (null: covered) */
  speaker_from: number | null
}

export interface Recipe {
  /** shoot, channel, people, hook, VO (and wordings), CTA and a hash of the b-roll picks; also the render's file name */
  id: string
  channel: string
  /** the person throughout; for a mixed VO, everyone in it (joined with +) */
  person: string
  /** a mixed VO: its beats come from more than one person */
  mixed: boolean
  /** a standalone VO: its hook and CTA are its own first and last beats */
  standalone: boolean
  /**
   * The opening. A standalone VO's is its hook beat (`take` says which wording), shown face or over
   * b-roll; a Library hook is always on camera.
   */
  hook: { code: string, option: number, person: string, item_id: string, take: string | null, file: string, blocks: TakeBlocks | null, klip_text: TakeText | null, duration: number, hook_type: string | null, show: BeatShow, broll: string[], speaker_from: number | null, text: string | null }
  /** item_id: the VO's item (a mixed VO's items joined with +); item_ids: each one. A standalone VO's beats are its middle ones. */
  vo: { code: string, item_id: string, item_ids: string[], format: string | null, beats: RecipeBeat[] }
  /** The close. A standalone VO's is its CTA beat (mode sync when shown face, vo over b-roll, or screen / voice_note). */
  cta: { code: string, option: number, person: string, item_id: string, take: string | null, mode: string | null, file: string, blocks: TakeBlocks | null, klip_text: TakeText | null, duration: number, broll: string[], speaker_from: number | null, text: string | null }
  /** the treatment this version carries (null = Face to camera, written out as FACE_TO_CAMERA_TREATMENT): the renderer composes it from the takes' blocks */
  treatment: RecipeTreatment | null
}

/** A treatment as a recipe carries it: from the plan's `treatments`. */
/**
 * Every video is treated (Joe, 2026-12-01): the version with no other treatment is the built-in
 * Face to camera treatment (the speaker full frame, VO beats on camera). Its recipes keep the IDs
 * they always had; Kreate names, balances and scores it like any treatment.
 */
export const FACE_TO_CAMERA = { name: 'Face to camera', slug: 'face-to-camera' } as const
/** A recipe's treatment slug and name, Face to camera when it carries no other. */
export const treatmentSlug = (recipe: Pick<Recipe, 'treatment'>) => recipe.treatment?.slug ?? FACE_TO_CAMERA.slug
export const treatmentName = (recipe: Pick<Recipe, 'treatment'>) => recipe.treatment?.name ?? FACE_TO_CAMERA.name

/** Face to camera as recipes.json carries it from version 6 (docs/contract.md §7). */
export const FACE_TO_CAMERA_TREATMENT: RecipeTreatment = {
  name: FACE_TO_CAMERA.name,
  slug: FACE_TO_CAMERA.slug,
  kind: 'layout',
  component: 'layout',
  placement: 'vo',
  settings: { show: 'face' },
  needs: []
}
/** Recipes as recipes.json carries them: Face to camera in place of no treatment. */
export const recipesForFile = (recipes: Recipe[]): Recipe[] =>
  recipes.map(recipe => recipe.treatment ? recipe : { ...recipe, treatment: FACE_TO_CAMERA_TREATMENT })

export interface RecipeTreatment {
  slug: string
  name: string
  kind: string
  placement: string
  needs: string[]
  component: string
  settings: unknown
  /** a combination: its parts, each drawn on its own section of the video */
  parts?: RecipeTreatment[]
  /** a combination Kreate made from treatments on different sections (not one set up by hand): its parts are scored, not it */
  auto?: boolean
}

/**
 * Does every filmed take a treatment covers have what it needs? Each part's ingredients over that
 * part's scope (docs/contract.md §5). Treatments that need nothing always do.
 */
function hasIngredients(treatment: RecipeTreatment, takes: { take: TakeClip, role: TakeRole }[]): boolean {
  return treatmentIngredients(treatment).every(need => takes
    .filter(({ take, role }) => take.file && need.roles.includes(role))
    .every(({ take }) => hasIngredient(take, need.ingredient)))
}

const isVideoFile = (file: string) => /\.(mp4|mov|m4v)$/i.test(file)
/** a layout treatment's layout (a combination's, from its layout part): every beat face to camera, or every beat over b-roll */
const layoutOf = (treatment: RecipeTreatment): 'face' | 'broll' | null => {
  if (treatment.parts?.length) return treatment.parts.map(layoutOf).find(layout => layout) ?? null
  const show = (treatment.settings as { show?: unknown } | null)?.show
  return treatment.kind === 'layout' && (show === 'face' || show === 'broll') ? show : null
}
/** a combination's parts other than its layout (a single treatment is its own one part) */
const nonLayoutParts = (treatment: RecipeTreatment) => treatment.parts?.length ? treatment.parts.filter(part => !layoutOf(part)) : (layoutOf(treatment) ? [] : [treatment])

/** Deterministic string hash, so picks and IDs are the same every time for the same inputs. */
export function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}
const shortHash = (text: string) => hash(text).toString(16).padStart(8, '0')

/** The b-roll one video has played so far, by footage (footageKey): it's never played twice in a video. */
export interface BrollState {
  uses: Map<string, number>
}

/**
 * The footage a b-roll file is, whatever it's called (Joe, 2026-12-16, after S009 played one clip
 * several times: the same video was added to several clip slots, and Dropbox kept each upload as
 * "IMG_5067 (1)", "IMG_5067 (2)"…, a few bytes apart as iOS re-exports it). The camera's name for it,
 * without Dropbox's " (n)", a library clip's shoot or upload prefix (S008_, UP251207_, OLD251211_) or
 * a beat-folder prefix, lowercased: two files with one key are one piece of footage.
 */
export function footageKey(file: string): string {
  let stem = (file.split('/').pop() ?? file).replace(/\.[^.]+$/, '').replace(/ \(\d+\)$/, '')
  stem = stem.replace(/^(?:S\d{3,}|UP\d{6}|OLD\d{6})_/i, '')
  // a camera's own name (IMG_5067, PXL_20251207_…, VID_…) wherever it sits in the stem
  const camera = stem.match(/(?:IMG|VID|MVI|DSC|PXL|GOPR|DJI)_?[0-9][0-9_]*/i)
  return (camera ? camera[0] : stem).replace(/_+$/, '').toLowerCase()
}

/** a shortfall shorter than this is covered by the last clip holding its last frame, not a cut to the speaker */
export const SPEAKER_MIN_SECONDS = 0.5
/**
 * From manifest 18 (Joe, 2026-12-02, after split-second speaker flashes before the CTA in S006):
 * the speaker never shows for less than this at the end of a part. Its last b-roll clips are
 * dropped (and stay free for later in the video) until it does; Klip's renderer applies the same
 * rule as a safety net.
 */
export const SPEAKER_STRETCH_SECONDS = 1.5
/** ...and if that leaves less b-roll than this, the speaker plays the whole part. */
export const BROLL_MIN_SECONDS = 0.8
/** the shortest Klip holds a b-roll clip (its shot_min; shootsheet's BROLL_SHOT_MIN_SECONDS) */
const KLIP_SHOT_MIN_SECONDS = 0.8

/** What plays under a part: its clips, and where the speaker takes over when they run out (null: they cover it). */
export interface BrollCover {
  files: string[]
  speakerFrom: number | null
}

/**
 * Fill `duration` seconds from `own` (the beat's clips), then `extra` (product shots), then `rest`
 * (the channel's other b-roll), clip by clip, in a fixed order for this recipe, from clips the video
 * hasn't played yet: a clip never plays twice in one video (Joe, 2026-11-30). When they run out the
 * speaker's take shows, full frame, for the rest of the part (`speakerFrom`, the second it starts);
 * when they'd cover less than half of it, the whole part is the speaker and its clips stay unused.
 * A take sent as sound only (`speaker` false) has no speaker to cut to: it plays what clips there are.
 * With `stretch` (manifest 18) a part never holds its last frame: any shortfall is the speaker, for
 * at least SPEAKER_STRETCH_SECONDS, or the speaker throughout.
 * With `keepAll` (manifest 21, b-roll under the VOs) a beat never loses its shots to the speaker: it
 * plays every one that fits at Klip's shortest hold, however little of the beat they cover, and when
 * they fall just short the speaker still gets SPEAKER_STRETCH_SECONDS by cutting them down, not by
 * dropping the last ones (Joe, 2027-01-01: a missing shot had cost V03 and V05 on S016 all theirs).
 */
function fill(duration: number, own: BrollClip[], extra: BrollClip[], state: BrollState, seed: string, rest: BrollClip[] = [], speaker = true, stretch = false, ordered = false, keepAll = false): BrollCover {
  const order = (clips: BrollClip[]) => [...clips].sort((a, b) => hash(`${seed}|${a.file}`) - hash(`${seed}|${b.file}`))
  const usable = (clip: BrollClip) => (clip.duration ?? 0) > 0 && !state.uses.has(footageKey(clip.file))
  // b-roll under the VOs: the beat's shots in the order they play, one clip each (the first of its
  // clips on the channel the video hasn't played), so the story is told as written
  let first = order(own)
  if (ordered) {
    const byPlace = new Map<number, BrollClip[]>()
    for (const clip of own) byPlace.set(clip.position ?? 0, [...(byPlace.get(clip.position ?? 0) ?? []), clip])
    first = [...byPlace.keys()].sort((a, b) => a - b).flatMap(place => order(byPlace.get(place)!).find(usable) ?? [])
  }
  // one piece of footage once, however many files it's in (footageKey)
  const seen = new Set<string>()
  const pool = [...first, ...order(extra), ...order(rest)].filter((clip) => {
    const key = footageKey(clip.file)
    if (!usable(clip) || seen.has(key)) return false
    seen.add(key)
    return true
  })
  const picks: BrollClip[] = []
  let covered = 0
  // in order, every shot plays, cut down to fit (Klip holds each 0.8 to 1.6 s, lengthening them to
  // their whole length when short): as many as fit at the shortest; the rest are dropped
  const most = Math.max(1, Math.floor(duration / KLIP_SHOT_MIN_SECONDS + 1e-9))
  for (const clip of pool) {
    if (ordered ? picks.length >= most : covered >= duration) break
    picks.push(clip)
    covered += clip.duration!
  }
  if (keepAll && ordered && speaker && picks.length) {
    const take = (kept: BrollClip[], speakerFrom: number | null) => {
      for (const clip of kept) state.uses.set(footageKey(clip.file), 1)
      return { files: kept.map(clip => clip.file), speakerFrom }
    }
    if (covered >= duration) return take(picks, null)
    // the speaker plays from where the clips end, and never for a split second: when they end
    // within SPEAKER_STRETCH_SECONDS of the beat's end, it starts that long before, and Klip cuts the
    // clips down to fit (as many as fit at its shortest hold keep their place)
    const speakerFrom = duration - covered >= SPEAKER_STRETCH_SECONDS ? covered : duration - SPEAKER_STRETCH_SECONDS
    const fit = Math.floor(speakerFrom / KLIP_SHOT_MIN_SECONDS + 1e-9)
    // a beat too short for both: b-roll to its end is impossible (no held frame), so the speaker
    if (fit < 1) return { files: [], speakerFrom: 0 }
    return take(picks.slice(0, fit), Math.round(speakerFrom * 1000) / 1000)
  }
  if (speaker && covered < duration / 2) return { files: [], speakerFrom: 0 }
  // from manifest 18 a part never holds its last frame (Joe, 2026-12-02): any shortfall goes to the
  // speaker, and never for a split second: the last clips are dropped until it has a proper stretch,
  // and it's the speaker throughout when that leaves hardly any b-roll
  if (speaker && stretch && covered < duration) {
    while (picks.length && duration - covered < SPEAKER_STRETCH_SECONDS) covered -= picks.pop()!.duration!
    if (covered < BROLL_MIN_SECONDS) return { files: [], speakerFrom: 0 }
    for (const clip of picks) state.uses.set(footageKey(clip.file), 1)
    return { files: picks.map(clip => clip.file), speakerFrom: Math.round(covered * 1000) / 1000 }
  }
  for (const clip of picks) state.uses.set(footageKey(clip.file), 1)
  // before manifest 18 a shortfall under SPEAKER_MIN_SECONDS held the last clip's last frame
  const short = speaker ? duration - covered : 0
  return { files: picks.map(clip => clip.file), speakerFrom: short >= SPEAKER_MIN_SECONDS ? Math.round(covered * 1000) / 1000 : null }
}

/** The most combinations worked out for one VO, before picking the shoot's number of them. */
const MAX_COMBO_CANDIDATES = 5000

/**
 * Up to `count` combinations of a choice per slot (`sizes[i]` choices for slot i), never the
 * all-first one (that's the base version), picked in a fixed order for the seed. Each is a list
 * of choice indexes.
 */
export function pickCombos(sizes: number[], count: number, seed: string): number[][] {
  if (count <= 0 || !sizes.length || sizes.every(size => size <= 1)) return []
  const combos: number[][] = []
  const total = sizes.reduce((product, size) => product * Math.max(1, size), 1)
  for (let n = 1; n < total && combos.length < MAX_COMBO_CANDIDATES; n++) {
    const combo: number[] = []
    let rest = n
    for (const size of sizes) {
      combo.push(rest % Math.max(1, size))
      rest = Math.floor(rest / Math.max(1, size))
    }
    combos.push(combo)
  }
  return combos
    .sort((a, b) => hash(`${seed}|${a.join('.')}`) - hash(`${seed}|${b.join('.')}`))
    .slice(0, count)
}

/**
 * Up to `count` mixes of a VO's beats across its performers: for each beat, whose recording to
 * use. Never all one person (that's a solo recipe). Picked in a fixed order for the VO.
 */
export function beatMixes(performers: string[], beats: number, count: number, seed: string): string[][] {
  if (count <= 0 || performers.length < 2 || beats < 2) return []
  const mixes: string[][] = []
  const total = performers.length ** beats
  for (let n = 0; n < total && mixes.length < MAX_COMBO_CANDIDATES; n++) {
    const mix: string[] = []
    let rest = n
    for (let b = 0; b < beats; b++) {
      mix.push(performers[rest % performers.length]!)
      rest = Math.floor(rest / performers.length)
    }
    if (new Set(mix).size > 1) mixes.push(mix)
  }
  return mixes
    .sort((a, b) => hash(`${seed}|${a.join('.')}`) - hash(`${seed}|${b.join('.')}`))
    .slice(0, count)
}

const HOOK_BEAT = 'hook'
const CTA_BEAT = 'cta'

/** Every valid recipe in a manifest (see the rules above). */
export function buildRecipes(manifest: Manifest): Recipe[] {
  const shoot = manifest.plan.shoot.code
  // one b-roll selection (b-roll variations are gone); older manifests have none of these: no mixing, first wordings only
  const brollVariations = 1
  const voVariations = Math.max(0, Number(manifest.plan.shoot.vo_variations) || 0)
  const wordingVariations = Math.max(0, Number(manifest.plan.shoot.wording_variations) || 0)
  const takes = manifest.clips.filter((clip): clip is TakeClip => clip.kind !== 'broll')
  const broll = manifest.clips.filter((clip): clip is BrollClip => clip.kind === 'broll')
  const recipes: Recipe[] = []
  // the treatments that are on (older manifests have none). From manifest schema 15 Kreate combines
  // them by section (one on the hook, one on the VO, one on the CTA); older manifests have their
  // curated combinations, kept as they were so a Live shoot's recipes don't change
  const planned = ((manifest.plan.treatments ?? []) as RecipeTreatment[]).filter(isDrawable)
  const treatments: RecipeTreatment[] = (manifest.schema_version ?? 0) >= AUTO_COMBINATIONS_FROM
    ? (() => {
        const singles = planned.filter(treatment => treatment.component !== 'combo')
        return [...singles, ...combinationsOf(singles).map((parts) => {
          const combined = combinedTreatment(parts)
          return { ...combined, slug: slugify(combined.name) }
        })]
      })()
    : planned
  // layouts (and combinations with a layout part) re-lay the beats; the rest are drawn on top
  const layouts = treatments.filter(treatment => layoutOf(treatment))
  // a companion on its own (the search bar, unusual text placement) plays over the Face to camera
  // version, so it's that combination (Joe, 2026-12-01): drawn the same, scored through both parts,
  // and its slug, so its recipe IDs, as they were
  const others = treatments.filter(treatment => !layoutOf(treatment)).map(treatment =>
    (manifest.schema_version ?? 0) >= AUTO_COMBINATIONS_FROM && treatment.component !== 'combo' && COMPANION_COMPONENTS.includes(treatment.component)
      ? { ...combinedTreatment([treatment, FACE_TO_CAMERA_TREATMENT]), slug: treatment.slug } as RecipeTreatment
      : treatment)
  const offer = (manifest.plan.shoot.slot_values as Record<string, unknown> | null | undefined)?.offer
  const hasOffer = typeof offer === 'string' && offer.trim() !== ''

  for (const channel of [...new Set(takes.map(take => take.channel))]) {
    const onChannel = takes.filter(take => take.channel === channel)
    // Library hooks and CTAs by their first wording; their other wordings (H01-2…) come in as wording mixes
    const firstWording = (take: TakeClip) => (take.option ?? 1) === 1
    const hooksOn = onChannel.filter(take => take.kind === 'hook' && take.duration && firstWording(take))
    const ctasOn = onChannel.filter(take => take.kind === 'cta' && take.duration && firstWording(take))
    /** a hook or CTA take's every wording with a length, the first first */
    const wordingsOf = (take: TakeClip) => [take, ...onChannel
      .filter(other => other.kind === take.kind && other.item_id === take.item_id && !firstWording(other) && other.duration)
      .sort((a, b) => (a.option ?? 1) - (b.option ?? 1))]
    /** the version's hook and CTA: the first wordings, then up to the shoot's wording mixes of their other wordings */
    const hookCtaPairs = (hooks: TakeClip[], ctas: TakeClip[], mixWordings: boolean, seed: string) => hooks.flatMap(hook => ctas.flatMap((cta) => {
      const pairs: [TakeClip, TakeClip][] = [[hook, cta]]
      if (!mixWordings) return pairs
      const [hookWordings, ctaWordings] = [wordingsOf(hook), wordingsOf(cta)]
      for (const [h, c] of pickCombos([hookWordings.length, ctaWordings.length], wordingVariations, `${seed}|${hook.code}|${cta.code}`)) {
        pairs.push([hookWordings[h!]!, ctaWordings[c!]!])
      }
      return pairs
    }))
    /** how a hook or CTA is named in a recipe ID: its code, and which wording when not the first */
    const named = (take: TakeClip) => (take.option ?? 1) > 1 ? `${take.code}-${take.option}` : take.code
    const channelBrollAll = broll.filter(clip => clip.channel === channel)
    // b-roll under the VOs (manifest 20): the shoot's b-roll clips know their VO, beat section and order
    const underVos = broll.some(clip => !!clip.vo)

    // each person's takes of each VO (by code): each section of each beat (the beat's name, then
    // `<beat>#2`… for a beat extended with more to say) -> its wordings, in order
    const sectionKey = (take: TakeClip) => takeKey(take.beat ?? '', 1, take.part ?? 1)
    const performances = new Map<string, Map<string, Map<string, TakeClip[]>>>()
    for (const take of onChannel.filter(take => take.kind === 'vo')) {
      const byPerson = performances.get(take.code) ?? new Map<string, Map<string, TakeClip[]>>()
      const byBeat = byPerson.get(take.person) ?? new Map<string, TakeClip[]>()
      const key = sectionKey(take)
      byBeat.set(key, [...(byBeat.get(key) ?? []), take].sort((a, b) => (a.option ?? 1) - (b.option ?? 1)))
      byPerson.set(take.person, byBeat)
      performances.set(take.code, byPerson)
    }
    /**
     * a person's VO with every section of every beat of its format recorded, with a length, in the
     * format's order (each beat's sections in turn)
     */
    const beatOrder = (byBeat: Map<string, TakeClip[]>): string[] | null => {
      const first = [...byBeat.values()][0]?.[0]
      if (!first) return null
      const formatBeats = manifest.plan.formats?.find(format => format.code === first.format)?.beats
        ?? [...new Set([...byBeat.values()].map(list => list[0]!.beat ?? ''))]
      const order = formatBeats.flatMap((name) => {
        const sections = Math.max(1, ...[...byBeat.values()].flat().filter(take => take.beat === name).map(take => take.parts ?? 1))
        return Array.from({ length: sections }, (_, index) => takeKey(name, 1, index + 1))
      })
      if (order.some(key => !byBeat.get(key)?.some(take => (take.option ?? 1) === 1 && take.duration))) return null
      return order
    }

    /**
     * Every recipe for one version of a VO: `beats` is the take chosen for each beat, in order.
     * A modular VO goes with the Library hooks and CTAs given; a standalone one with its own.
     */
    const combine = (beats: TakeClip[], hooks: TakeClip[], ctas: TakeClip[], people: string, mixed: boolean, wordingKey: string) => {
      const first = beats[0]!
      const standalone = !!first.standalone
      // b-roll under the VOs (manifest 20, Joe 2026-12-18): this VO's own shots, each beat's in the
      // order written, and nothing else (no hook or CTA b-roll, nothing from other VOs or beats).
      // Older shoots: generic b-roll, plus b-roll for the feature this VO is about
      const channelBroll = underVos
        ? channelBrollAll.filter(clip => clip.vo === first.code)
        : channelBrollAll.filter(clip => !clip.feature || clip.feature === (first.feature ?? null))
      // before manifest 18 a beat whose own clips run short is topped up with general product shots,
      // then the channel's other b-roll (other beats' clips); from 18 b-roll only goes under its own
      // beat, so a beat that runs out shows the speaker (Joe, 2026-12-02)
      const ownBeatOnly = underVos || (manifest.schema_version ?? 0) >= FORMAT_BROLL_ONLY_FROM
      // from manifest 21 a beat under the VOs keeps all its shots (fill); older Live shoots keep their recipes
      const keepAll = underVos && (manifest.schema_version ?? 0) >= KEEP_ALL_BROLL_FROM
      const productShots = ownBeatOnly ? [] : channelBroll.filter(clip => clip.section === 'general')
      const topUp = ownBeatOnly ? [] : channelBroll
      /** a beat's own clips: under the VOs, that section's shots (in fill's order); else the beat folder's */
      const beatClips = (take: TakeClip) => underVos
        ? channelBroll.filter(clip => clip.section === slugify(take.beat ?? '') && (clip.part ?? 1) === (take.part ?? 1))
        : channelBroll.filter(clip => clip.section === slugify(take.beat ?? ''))
      /** what a VO CTA plays over: nothing under the VOs (the speaker), else product shots then the VO's other b-roll */
      const ctaClips: [BrollClip[], BrollClip[]] = underVos ? [[], []] : [productShots, channelBroll.filter(clip => clip.section !== 'general')]
      const itemIds = [...new Set(beats.map(beat => beat.item_id))]
      const takeKeyOf = (take: TakeClip) => (take.option ?? 1) > 1 ? `${take.beat}~${take.option}` : take.beat
      // a standalone VO's own hook and CTA are its first and last beats; the rest is the VO
      const ownHook = standalone ? beats.find(beat => beat.beat === HOOK_BEAT) ?? null : null
      const ownCta = standalone ? beats.find(beat => beat.beat === CTA_BEAT) ?? null : null
      const body = standalone ? beats.filter(beat => beat !== ownHook && beat !== ownCta) : beats
      if (standalone && (!ownHook || !ownCta)) return
      const hookChoices = standalone ? [ownHook!] : hooks.filter(hook => !first.hooks || first.hooks.includes(hook.code))
      const ctaChoices = standalone ? [ownCta!] : ctas.filter(cta => !first.ctas || first.ctas.includes(cta.code))
      // how each take is shown as filmed (older manifests: face or b-roll)
      const shownAs = (take: TakeClip): BeatShow => take.show ?? 'broll'
      // the takes a layout treatment re-lays: the VO's face and b-roll beats (messages on screen and
      // voice notes stay as they are). Older manifests: a standalone VO's own hook and CTA too; from
      // FOOTAGE_AGNOSTIC_FROM they always play their own take
      const laidOut = (standalone && (manifest.schema_version ?? 0) < FOOTAGE_AGNOSTIC_FROM ? [ownHook!, ...body, ownCta!] : body)
        .filter(take => shownAs(take) === 'face' || shownAs(take) === 'broll')
      const speakerVideo = laidOut.length > 0 && laidOut.every(take => isVideoFile(take.file))
      /** does a treatment (other than a layout; a combination: every part) apply to this version? */
      const meets = (treatment: RecipeTreatment) => treatment.needs.every(need =>
        need === 'text' || (need === 'speaker_video' && speakerVideo) || (need === 'offer' && hasOffer))
      // the takes a treatment can cover, each with its role: the hook, the VO's beats, the CTA
      const roleOf = (take: TakeClip, fallback: TakeRole): TakeRole => take.role ?? fallback
      const covered = (hook: TakeClip, cta: TakeClip) => [
        { take: hook, role: roleOf(hook, 'hook') },
        ...body.map(beat => ({ take: beat, role: roleOf(beat, 'beat') })),
        { take: cta, role: roleOf(cta, 'cta') }
      ]
      const applies = (treatment: RecipeTreatment, hook: TakeClip, cta: TakeClip) =>
        nonLayoutParts(treatment).every(meets) && hasIngredients(treatment, covered(hook, cta))

      // the untreated version, then one per layout treatment that changes something
      for (const layoutTreatment of [null, ...layouts]) {
        const layout = layoutTreatment ? layoutOf(layoutTreatment) : null
        const showOf = (take: TakeClip): BeatShow => layout && laidOut.includes(take) ? layout : shownAs(take)
        if (layoutTreatment) {
          if (laidOut.every(take => shownAs(take) === layout)) continue
          if (!layoutTreatment.needs.every(need => need !== 'speaker_video' || speakerVideo)) continue
          // a combination's other parts have to apply too
          if (!nonLayoutParts(layoutTreatment).every(meets)) continue
        }
        // a modular VO's first wordings also go with its hooks' and CTAs' other wordings (wording mixes)
        for (const [hook, cta] of hookCtaPairs(hookChoices, ctaChoices, !standalone && !mixed && wordingKey === '', `${shoot}|${channel}|${first.code}|${people}`)) {
          // a combination's ingredients, on these takes
          if (layoutTreatment && !hasIngredients(layoutTreatment, covered(hook, cta))) continue
          const base = standalone
            ? mixed
              ? `${shoot}_${channel}_mix_${first.code}-${beats.map(beat => beat.person).join('.')}`
              : `${shoot}_${channel}_${people}_${first.code}${wordingKey}`
            : mixed
              ? `${shoot}_${channel}_mix_${hook.person}-${hook.code}_${first.code}-${beats.map(beat => beat.person).join('.')}_${cta.person}-${cta.code}`
              : `${shoot}_${channel}_${people}_${named(hook)}_${first.code}${wordingKey}_${named(cta)}`
          const seen = new Set<string>()
          for (let variation = 0; variation < brollVariations; variation++) {
            // the first selection keeps the seed recipes always had, so their IDs don't change
            const seed = variation ? `${base}|v${variation}` : base
            const played: BrollState = { uses: new Map() }
            const cover = (take: TakeClip, own: BrollClip[], extra: BrollClip[], key: string) => fill(take.duration!, own, extra, played, `${seed}|${key}`, topUp, !take.audio_only, ownBeatOnly, underVos, keepAll)
            const none: BrollCover = { files: [], speakerFrom: null }
            const sectionOf = (name: string) => channelBroll.filter(clip => clip.section === slugify(name))

            // a standalone hook shown over b-roll is covered like a beat (under the VOs it has no shots: the speaker)
            const hookCover = standalone && showOf(hook) === 'broll' ? cover(hook, underVos ? [] : sectionOf(HOOK_BEAT), productShots, HOOK_BEAT) : none
            const hookBroll = hookCover.files
            const filled: RecipeBeat[] = []
            for (const beat of body) {
              // general product shots top a beat up only when its own clips run short
              // a beat's further sections draw on its b-roll too (never a clip already in the video)
              const beatCover = showOf(beat) === 'broll' ? cover(beat, beatClips(beat), productShots, sectionKey(beat)) : none
              filled.push({
                beat: beat.beat ?? '', part: beat.part ?? 1, option: beat.option ?? 1, person: beat.person, show: showOf(beat), vo: beat.file,
                blocks: beat.blocks ?? null, klip_text: beat.text ?? null,
                text: showOf(beat) === 'screen' ? beat.script : null, duration: beat.duration!, broll: beatCover.files, speaker_from: beatCover.speakerFrom
              })
            }
            // a VO CTA (or a standalone CTA shown over b-roll) plays over b-roll, product shots first
            const ctaShow = showOf(cta)
            const ctaMode = standalone ? (ctaShow === 'face' ? 'sync' : ctaShow === 'broll' ? 'vo' : ctaShow) : cta.mode
            const ctaCover = ctaMode === 'vo' ? cover(cta, ...ctaClips, 'cta') : none
            const ctaBroll = ctaCover.files
            const picks = [...hookBroll, '|', ...filled.flatMap(beat => beat.broll), '|', ...ctaBroll].join(',')
            // the first selection's picks keep the shape they always had, so its ID doesn't change
            const idPicks = hookBroll.length ? picks : [...filled.flatMap(beat => beat.broll), '|', ...ctaBroll].join(',')
            // too little b-roll for another different selection
            if (seen.has(picks)) continue
            seen.add(picks)
            const recipe: Recipe = {
              // a treated version ends in the treatment's name; untreated IDs are as they always were
              id: `${base}_${shortHash(idPicks)}${layoutTreatment ? `_${layoutTreatment.slug}` : ''}`,
              channel,
              person: people,
              mixed,
              standalone,
              hook: {
                code: hook.code, option: hook.option ?? 1, person: hook.person, item_id: hook.item_id, take: standalone ? takeKeyOf(hook) : null,
                file: hook.file, blocks: hook.blocks ?? null, klip_text: hook.text ?? null, duration: hook.duration!, hook_type: hook.hook_type,
                show: standalone ? showOf(hook) : 'face', broll: hookBroll, speaker_from: hookCover.speakerFrom,
                text: standalone && showOf(hook) === 'screen' ? hook.script : null
              },
              vo: { code: first.code, item_id: itemIds.join('+'), item_ids: itemIds, format: first.format, beats: filled },
              cta: {
                code: cta.code, option: cta.option ?? 1, person: cta.person, item_id: cta.item_id, take: standalone ? takeKeyOf(cta) : null,
                mode: ctaMode, file: cta.file, blocks: cta.blocks ?? null, klip_text: cta.text ?? null, duration: cta.duration!, broll: ctaBroll, speaker_from: ctaCover.speakerFrom,
                text: standalone && ctaShow === 'screen' ? cta.script : null
              },
              treatment: layoutTreatment
            }
            recipes.push(recipe)
            // the other treatments: a version of the untreated recipe for each that applies, with
            // the same takes (the renderer composes the treatment from the takes' blocks). One that
            // plays b-roll under every take it covers (greenscreen's backdrop, picture-in-picture)
            // gets b-roll for each of them, picked over the whole video so no clip plays twice; where
            // it runs out the speaker shows full frame, untreated. Left out when no take gets any.
            if (!layoutTreatment) {
              for (const treatment of others.filter(treatment => applies(treatment, hook, cta))) {
                const roles = backdropRoles(treatment)
                if (!roles.length) {
                  recipes.push({ ...recipe, id: `${recipe.id}_${treatment.slug}`, treatment })
                  continue
                }
                const under: BrollState = { uses: new Map() }
                const back = (take: TakeClip, role: TakeRole, own: BrollClip[], extra: BrollClip[], key: string): BrollCover => {
                  if (!roles.includes(roleOf(take, role)) || !take.duration || showOf(take) === 'screen' || showOf(take) === 'voice_note') return none
                  return fill(take.duration, own, extra, under, `${seed}|${treatment.slug}|${key}`, topUp, !take.audio_only, ownBeatOnly, underVos, keepAll)
                }
                const hookBack = back(hook, 'hook', underVos ? [] : sectionOf(HOOK_BEAT), productShots, HOOK_BEAT)
                const beatBacks = body.map(beat => back(beat, 'beat', beatClips(beat), productShots, sectionKey(beat)))
                const ctaBack = back(cta, 'cta', ...ctaClips, 'cta')
                // nothing to put the speaker over: the version would be the untreated one
                if (![hookBack, ...beatBacks, ctaBack].some(entry => entry.files.length)) continue
                recipes.push({
                  ...recipe,
                  id: `${recipe.id}_${treatment.slug}`,
                  treatment,
                  hook: { ...recipe.hook, broll: hookBack.files, speaker_from: hookBack.speakerFrom },
                  vo: { ...recipe.vo, beats: recipe.vo.beats.map((beat, index) => ({ ...beat, broll: beatBacks[index]!.files, speaker_from: beatBacks[index]!.speakerFrom })) },
                  cta: { ...recipe.cta, broll: ctaBack.files, speaker_from: ctaBack.speakerFrom }
                })
              }
            }
          }
        }
      }
    }

    for (const [code, byPerson] of performances) {
      const ready = [...byPerson]
        .map(([person, byBeat]) => ({ person, byBeat, order: beatOrder(byBeat) }))
        .filter((entry): entry is { person: string, byBeat: Map<string, TakeClip[]>, order: string[] } => !!entry.order)
        .sort((a, b) => a.person.localeCompare(b.person))

      for (const { person, byBeat, order } of ready) {
        // each beat's recorded wordings (with a length), first wording first
        const wordings = order.map(name => byBeat.get(name)!.filter(take => take.duration))
        const hooks = hooksOn.filter(take => take.person === person)
        const ctas = ctasOn.filter(take => take.person === person)
        // the base version: every beat's first wording
        combine(wordings.map(list => list[0]!), hooks, ctas, person, false, '')
        // wording mixes: other combinations of the alternates
        for (const combo of pickCombos(wordings.map(list => list.length), wordingVariations, `${shoot}|${channel}|${code}|${person}`)) {
          const beats = combo.map((choice, index) => wordings[index]![choice]!)
          combine(beats, hooks, ctas, person, false, `.${beats.map(beat => beat.option ?? 1).join('.')}`)
        }
      }

      // cast mixes: first wordings from the people cast on it, with anyone's hook and CTA on this
      // channel. Only filmed beats are mixed: a message on screen reads the same whoever wrote it.
      const order = ready[0]?.order ?? []
      const filmed = order.filter(name => ready[0]!.byBeat.get(name)![0]!.show !== 'screen')
      const mixes = beatMixes(ready.map(entry => entry.person), filmed.length, voVariations, `${shoot}|${channel}|${code}`)
      for (const mix of mixes) {
        const beats = order.map((name) => {
          const at = filmed.indexOf(name)
          const person = at >= 0 ? mix[at]! : ready[0]!.person
          return ready.find(entry => entry.person === person)!.byBeat.get(name)![0]!
        })
        combine(beats, hooksOn, ctasOn, [...new Set(mix)].sort().join('+'), true, '')
      }
    }
  }
  return recipes.sort(byChannel)
}

/** Recipes grouped by channel, then by ID: everything a shoot produces is split by channel first. */
export const byChannel = (a: Recipe, b: Recipe) => a.channel.localeCompare(b.channel) || a.id.localeCompare(b.id)

// --- batches (Best in Show) ---------------------------------------------------------------

export interface BatchOptions {
  size: number
  /** recipe ids already batched: never batched again */
  exclude?: Set<string>
  /** lower is picked first, before the spread */
  prefer?: (recipe: Recipe) => number
  /** lower is picked first among recipes the spread can't tell apart (the batch loop: recipes with winning elements) */
  favour?: (recipe: Recipe) => number
  /** recipes already picked for this batch: counted in the spread */
  after?: Recipe[]
  /** what each channel's share of the batch is taken from (default: the recipes passed in) */
  shareOf?: Recipe[]
}

/** How many recipes a batch takes: the shoot's share of the valid ones (at least one if there are any). */
export const batchSize = (valid: number, rate: number) => valid ? Math.max(1, Math.round(valid * rate)) : 0

/**
 * The recipes a batch can choose from: never batched, and not a companion treatment on its own (the
 * search bar or unusual text placement only go in with another treatment, Joe 2026-12-01).
 */
export function availableRecipes(recipes: Recipe[], options: Pick<BatchOptions, 'exclude'>) {
  return recipes.filter(recipe => !options.exclude?.has(recipe.id) && !isLoneCompanion(recipe.treatment))
}

/**
 * Choose a batch, one recipe at a time, up to its size. First, treatments spread evenly within each
 * channel: each pick is a version whose treatment its channel has had least (Face to camera, the version with no other, counts as one;
 * a channel's treatments only come round again once each is in). Then hook + VO pairs not in the
 * batch yet go first, so every pair is in before any comes back (as another CTA, treatment or b-roll
 * version); a pair can come back once they're all in (2026-11-27: no longer one per pair). Within
 * that: the recipe `prefer` ranks first, then the least-used hook + VO pair, then the most different video:
 * the one sharing the fewest parts (hook, VO, CTA, treatment, person, format, hook type, and each
 * b-roll clip) with its closest match already in the batch, then whose b-roll clips are in the
 * fewest videos of the batch so far, then fewest shared across the batch; then whose
 * person (mixed VOs count as one more "person"), then format, then hook type has
 * been used least so far (so every person, mixed VOs and every format appear before any repeats);
 * CTAs and b-roll only break ties. Ties after that break on a stable hash.
 *
 * All of that happens within each channel's share of the batch (`channelQuotas`).
 */
/** A hook + VO pair: a standalone VO's hook wordings count as different hooks. */
export const pairKey = (recipe: Recipe) => `${recipe.hook.item_id}|${recipe.hook.take ?? ''}|${recipe.vo.item_id}`

/** Every b-roll clip a recipe plays, in order (hook, VO beats, CTA); a clip can be in it more than once. */
export const recipeBroll = (recipe: Recipe) => [...recipe.hook.broll, ...recipe.vo.beats.flatMap(beat => beat.broll), ...recipe.cta.broll]

/**
 * How a batch's b-roll is shared: `speaker`, the videos whose b-roll runs out somewhere, so the
 * speaker shows full frame there instead (a clip never plays twice in a video); `shared`, the clips in
 * more than one video, and `most`, the most videos one clip is in. `videos` play b-roll, `clips` is how
 * many different clips they use.
 */
export function brollRepeats(recipes: Recipe[]) {
  const inVideos = new Map<string, number>()
  let speaker = 0
  let videos = 0
  for (const recipe of recipes) {
    if ([recipe.hook, ...recipe.vo.beats, recipe.cta].some(part => part.speaker_from !== null)) speaker++
    const files = recipeBroll(recipe)
    if (!files.length) continue
    videos++
    for (const file of new Set(files)) inVideos.set(file, (inVideos.get(file) ?? 0) + 1)
  }
  const counts = [...inVideos.values()]
  return { videos, clips: counts.length, speaker, shared: counts.filter(n => n > 1).length, most: Math.max(0, ...counts) }
}

/** What a video is made of, to tell how alike two are. */
function recipeParts(recipe: Recipe) {
  return {
    parts: new Set([
      `hook:${recipe.hook.item_id}|${recipe.hook.take ?? ''}`,
      `vo:${recipe.vo.item_id}`,
      `cta:${recipe.cta.item_id}`,
      `treatment:${treatmentSlug(recipe)}`,
      `person:${recipe.mixed ? '(mixed)' : recipe.person}`,
      `format:${recipe.vo.format}`,
      `hook_type:${recipe.hook.hook_type ?? ''}`
    ]),
    broll: new Set(recipeBroll(recipe))
  }
}
type Parts = ReturnType<typeof recipeParts>
/** How alike two videos are: the parts they share, and one more for each b-roll clip they both show. */
function likeness(a: Parts, b: Parts) {
  let shared = 0
  for (const part of a.parts) if (b.parts.has(part)) shared++
  for (const file of a.broll) if (b.broll.has(file)) shared++
  return shared
}

/**
 * How many of a batch's videos each channel gets: in proportion to its share of `weighted`'s recipes,
 * rounded so they add up to the size. A channel with fewer recipes left than its share gives the rest
 * to the others.
 */
export function channelQuotas(candidates: Recipe[], size: number, weighted: Recipe[] = candidates) {
  const tally = (recipes: Recipe[]) => {
    const counts = new Map<string, number>()
    for (const recipe of recipes) counts.set(recipe.channel, (counts.get(recipe.channel) ?? 0) + 1)
    return counts
  }
  const left = tally(candidates)
  const weight = tally(weighted)
  const quotas = new Map([...left.keys()].sort((a, b) => a.localeCompare(b)).map(channel => [channel, 0]))
  for (let given = 0; given < size; given++) {
    const open = [...quotas.keys()].filter(channel => quotas.get(channel)! < left.get(channel)!)
    if (!open.length) break
    const total = open.reduce((sum, channel) => sum + (weight.get(channel) ?? 0), 0)
    // the channel furthest behind its share of what's been given out
    const behind = (channel: string) => (weight.get(channel) ?? 0) * (given + 1) / (total || 1) - quotas.get(channel)!
    const next = open.reduce((best, channel) => behind(channel) > behind(best) ? channel : best)
    quotas.set(next, quotas.get(next)! + 1)
  }
  return quotas
}

export function chooseBatch(recipes: Recipe[], options: BatchOptions): Recipe[] {
  const candidates = availableRecipes(recipes, options)
  const used = new Map<string, number>()
  const count = (key: string) => used.get(key) ?? 0
  const bump = (key: string) => used.set(key, count(key) + 1)
  const chosen: Recipe[] = []
  // each candidate's likeness to its closest match in the batch so far, and to the batch in all
  const parts = new Map(candidates.map(recipe => [recipe.id, recipeParts(recipe)]))
  const closest = new Map<string, number>()
  const overall = new Map<string, number>()

  // how often a recipe's most-used b-roll clip is in the batch already: among videos as alike as
  // each other, the one with fresher clips goes first, so clips spread across the batch
  const brollReuse = (recipe: Recipe) => {
    let most = 0
    for (const file of parts.get(recipe.id)!.broll) most = Math.max(most, count(`broll:${file}`))
    return most
  }

  const channelTreatment = (recipe: Recipe) => `treatment:${recipe.channel}|${treatmentSlug(recipe)}`
  const score = (recipe: Recipe): number[] => [
    // treatments spread evenly within each channel, before anything else (Face to camera
    // counts as one), so every batch has an even mix of them (Joe, 2026-12-01)
    count(channelTreatment(recipe)),
    options.prefer?.(recipe) ?? 0,
    // then the VO, weighted above everything else (Joe, 2026-12-17, after S012's B01 had one VO six
    // times and another none): no VO comes back until every VO has had its turn
    count(`vo:${recipe.vo.item_id}`),
    count(`pair:${pairKey(recipe)}`),
    closest.get(recipe.id) ?? 0,
    brollReuse(recipe),
    overall.get(recipe.id) ?? 0,
    count(`person:${recipe.mixed ? '(mixed)' : recipe.person}`),
    count(`format:${recipe.vo.format}`),
    count(`hook_type:${recipe.hook.hook_type}`),
    options.favour?.(recipe) ?? 0,
    count(`hook:${recipe.hook.item_id}`),
    count(`cta:${recipe.cta.item_id}`),
    [...parts.get(recipe.id)!.broll].reduce((sum, file) => sum + count(`broll:${file}`), 0),
    hash(recipe.id)
  ]
  const better = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!
    return false
  }

  const take = (best: Recipe) => {
    const picked = parts.get(best.id) ?? recipeParts(best)
    for (const recipe of candidates) {
      const alike = likeness(parts.get(recipe.id)!, picked)
      closest.set(recipe.id, Math.max(closest.get(recipe.id) ?? 0, alike))
      overall.set(recipe.id, (overall.get(recipe.id) ?? 0) + alike)
    }
    bump(`pair:${pairKey(best)}`)
    bump(`person:${best.mixed ? '(mixed)' : best.person}`)
    bump(`format:${best.vo.format}`)
    bump(`hook_type:${best.hook.hook_type}`)
    bump(channelTreatment(best))
    bump(`hook:${best.hook.item_id}`)
    bump(`vo:${best.vo.item_id}`)
    bump(`cta:${best.cta.item_id}`)
    for (const file of picked.broll) bump(`broll:${file}`)
  }
  const taken = new Set((options.after ?? []).map(recipe => recipe.id))
  for (const recipe of options.after ?? []) take(recipe)
  const quotas = channelQuotas(candidates.filter(recipe => !taken.has(recipe.id)), options.size, options.shareOf)

  while (chosen.length < options.size) {
    let best: Recipe | null = null
    let bestScore: number[] = []
    for (const recipe of candidates) {
      if (taken.has(recipe.id) || !quotas.get(recipe.channel)) continue
      const s = score(recipe)
      if (!best || better(s, bestScore)) {
        best = recipe
        bestScore = s
      }
    }
    if (!best) break
    chosen.push(best)
    taken.add(best.id)
    quotas.set(best.channel, quotas.get(best.channel)! - 1)
    take(best)
  }
  return chosen
}

/**
 * A batch as it's written out: grouped by channel (in channel order), keeping the order the
 * recipes were picked in within each channel. Which recipes are in it doesn't change.
 */
export function batchOrder(chosen: Recipe[]): Recipe[] {
  const channels = [...new Set(chosen.map(recipe => recipe.channel))].sort((a, b) => a.localeCompare(b))
  return channels.flatMap(channel => chosen.filter(recipe => recipe.channel === channel))
}

/** The folder a batch's renders for one channel go in, relative to the shoot folder (each is <recipe id>.mp4). */
export const renderFolder = (batch: string, channel: string) => `renders/${batch}/${channel}`

/** B01, B02…: the next batch code after the existing ones. */
export function nextBatchCode(existing: string[]) {
  const n = Math.max(0, ...existing.map(code => Number(code.replace(/^B/, '')) || 0)) + 1
  return `B${String(n).padStart(2, '0')}`
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** One row per recipe in a batch, for people, in the order given (batchOrder). */
export function batchCsv(recipes: Recipe[]) {
  const rows: unknown[][] = [['recipe', 'channel', 'person', 'hook', 'vo', 'cta', 'format', 'hook_type', 'treatment']]
  for (const recipe of recipes) {
    rows.push([recipe.id, recipe.channel, recipe.person, recipe.hook.code, recipe.vo.code, recipe.cta.code, recipe.vo.format ?? '', recipe.hook.hook_type ?? '', treatmentName(recipe)])
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
