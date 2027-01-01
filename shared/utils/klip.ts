// Kreate's side of the Kreate ↔ Klip contract (docs/contract.md): take roles, what each treatment
// needs Klip to make (its ingredients, by component), the plan hash, and Klip's index of what it
// made (edited/_klip.json). Pure, shared by the app and the server.

import { z } from 'zod'
import type { BundleItem, BundleTreatment, ShootBundle } from './shootsheet'
import { STANDALONE_CTA_BEAT, STANDALONE_HOOK_BEAT, isStandalone, itemBeats, libraryPlan, takeSpot } from './shootsheet'
import { parseTakeKey, slugify } from './slots'
import { sha256Hex } from './sha256'
import { buildStaticPlan, staticPlanHashInput } from './kanvas'

/** The contract version this code implements (docs/contract.md, top line). */
export const KLIP_CONTRACT_VERSION = 11
/**
 * Index versions Kreate reads. Version 3 only added the spots of a hook's or CTA's other wordings
 * (§3): the index itself is unchanged, so a version 2 index still reads (a Klip that old leaves
 * those takes unedited, and Check edits says so). Version 4 (2026-11-27) only changed what Klip
 * makes (cut-outs of VO beats only: greenscreen and picture-in-picture are on the VO), so 2 and 3
 * still read. Version 5 (2026-11-30) adds `audio_only` on a take sent as sound only (optional; the
 * rest is unchanged): Kreate never cuts to the speaker on one, since it has none to show. Version 6
 * (2026-11-30) only adds library b-roll: `complete` also waits for the shoot's library clips, which
 * are in sidecars beside them (`<file>.klip.json`), not in the index. Version 7 (2026-12-01) changes
 * only recipes.json (Face to camera is a treatment): the index is unchanged. Version 8 (2026-12-04)
 * adds text videos, in recipes.json and report.json only: the index is unchanged. Version 9 (2026-12-17)
 * adds beat sections (more takes in the plan, a `part` on recipe beats): the index is unchanged.
 * Version 10 (2026-12-18) moves b-roll under the VOs (deeper b-roll folders, `vo`, `part` and
 * `position` on the plan's VO shots): the index is unchanged. Version 11 (2026-12-26) adds the `words`
 * block (`<spot>.words.json`, never a clip) and hooks' text hooks, drawn in `captions`: the index is unchanged.
 */
export const KLIP_INDEX_VERSIONS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const

// --- takes and their roles (§3) ----------------------------------------------------------

export type TakeRole = 'hook' | 'cta' | 'beat'
export const TAKE_ROLES: TakeRole[] = ['hook', 'cta', 'beat']

/** A take's role, from the plan: a standalone VO's hook and CTA beats count as a hook and a CTA. */
export function takeRole(item: Pick<BundleItem, 'kind' | 'format'>, beat: string | null): TakeRole {
  if (item.kind === 'hook') return 'hook'
  if (item.kind === 'cta') return 'cta'
  const name = beat ? parseTakeKey(beat).beat : ''
  if (isStandalone(item) && name === STANDALONE_HOOK_BEAT) return 'hook'
  if (isStandalone(item) && name === STANDALONE_CTA_BEAT) return 'cta'
  return 'beat'
}

/** Every filmed take in the plan (screen beats have none), with its spot and role. */
export function planTakes(bundle: ShootBundle) {
  return bundle.items.flatMap(item => itemBeats(item).map(beat => ({ item, beat, spot: takeSpot(bundle, item, beat), role: takeRole(item, beat) })))
}

// --- ingredients (§4, §5) ----------------------------------------------------------------

/** A block Klip makes beside a take, other than the clip itself. */
export type Block = 'captions' | 'cutout' | 'captions-retro'
export const BLOCKS: Block[] = ['captions', 'cutout', 'captions-retro']
/** Text Klip writes for a take. */
export type TextIngredient = 'search_query' | 'placed_text'
export type Ingredient = Exclude<Block, 'captions'> | TextIngredient

/** The components the renderer can draw, and what each needs. Anything else can't be drawn. */
export const COMPONENT_INGREDIENTS: Record<string, Ingredient[]> = {
  layout: [],
  search_bar: ['search_query'],
  placed_text: ['placed_text'],
  retro_look: ['captions-retro'],
  greenscreen: ['cutout'],
  picture_in_picture: []
}
export const isTextIngredient = (ingredient: Ingredient): ingredient is TextIngredient =>
  ingredient === 'search_query' || ingredient === 'placed_text'

type TreatmentShape = Pick<BundleTreatment, 'component' | 'placement'> & { parts?: TreatmentShape[] | null }

/** Can the renderer draw it? A combination can when every part can. */
export function isDrawable(treatment: TreatmentShape): boolean {
  if (treatment.component === 'combo') return !!treatment.parts?.length && treatment.parts.every(isDrawable)
  return treatment.component in COMPONENT_INGREDIENTS
}

/** The roles a placement covers: hook, cta, vo (every VO beat), or every take (video). */
export const scopeOf = (placement: string): TakeRole[] =>
  placement === 'hook' ? ['hook'] : placement === 'cta' ? ['cta'] : placement === 'vo' ? ['beat'] : [...TAKE_ROLES]

/** components that play b-roll under every take they cover (a backdrop or the main picture) */
export const BACKDROP_COMPONENTS = ['greenscreen', 'picture_in_picture']
/**
 * Where a treatment lands. Greenscreen and picture-in-picture are only ever on the VO (Joe,
 * 2026-11-27), whatever an older manifest says (they used to be on the whole video).
 */
export const placementOf = (treatment: Pick<TreatmentShape, 'component' | 'placement'>) =>
  BACKDROP_COMPONENTS.includes(treatment.component) ? 'vo' : treatment.placement
/** Does a treatment (or any part of a combination) play b-roll under the takes it covers? Which roles, when it does. */
export function backdropRoles(treatment: TreatmentShape): TakeRole[] {
  const parts = treatment.parts?.length ? treatment.parts : [treatment]
  return [...new Set(parts.filter(part => BACKDROP_COMPONENTS.includes(part.component)).flatMap(part => scopeOf(placementOf(part))))]
}

/**
 * Does a treatment (or a part of a combination) need b-roll filmed? Greenscreen and
 * picture-in-picture play it under the VO, and the over-b-roll layout lays the VO over it.
 */
export function needsBroll(treatment: { component: string, settings?: unknown, parts?: { component: string, settings?: unknown }[] | null }): boolean {
  const parts = treatment.parts?.length ? treatment.parts : [treatment]
  return parts.some(part => BACKDROP_COMPONENTS.includes(part.component)
    || (part.component === 'layout' && (part.settings as { show?: unknown } | null | undefined)?.show === 'broll'))
}

// --- combining treatments by section -------------------------------------------------------

/**
 * Treatments that only go into a batch alongside another treatment, never on their own (Joe,
 * 2026-12-01): the search bar and unusual text placement.
 */
export const COMPANION_COMPONENTS = ['search_bar', 'placed_text']
/** Is this a companion treatment on its own (a single one, or a combination of only companions)? */
export function isLoneCompanion(treatment: Pick<TreatmentShape, 'component' | 'parts'> | null | undefined): boolean {
  if (!treatment) return false
  const parts = treatment.component === 'combo' ? treatment.parts ?? [] : [treatment]
  return parts.length > 0 && parts.every(part => COMPANION_COMPONENTS.includes(part.component))
}

/** The part of a video a treatment lands on: the hook, the VO, the CTA, or all of it (video). */
export type TreatmentSection = 'hook' | 'vo' | 'cta' | 'video'
/** A layout re-lays the VO's beats, so it's on the VO; anything else on the whole video covers every section. */
export function sectionOf(treatment: Pick<TreatmentShape, 'component' | 'placement'> & { kind: string }): TreatmentSection {
  const placement = placementOf(treatment)
  if (placement === 'hook' || placement === 'vo' || placement === 'cta') return placement
  return treatment.kind === 'layout' ? 'vo' : 'video'
}
const SECTION_ORDER: TreatmentSection[] = ['hook', 'vo', 'cta']
/**
 * Every combination of single treatments on different sections (2026-11-27: replaces curated
 * combinations): at most one on the hook, one on the VO and one on the CTA, two or more in all,
 * in that order. A treatment on the whole video combines with nothing.
 */
export function combinationsOf<T extends Pick<TreatmentShape, 'component' | 'placement'> & { kind: string }>(singles: T[]): T[][] {
  const bySection = SECTION_ORDER.map(section => singles.filter(treatment => treatment.component !== 'combo' && sectionOf(treatment) === section))
  let combos: T[][] = [[]]
  for (const options of bySection) combos = combos.flatMap(combo => [combo, ...options.map(option => [...combo, option])])
  return combos.filter(combo => combo.length > 1)
}
/** A combination built from its parts: needs everything its parts need, and is a layout if one part is. */
export function combinedTreatment<T extends { name: string, kind: string, needs: string[] }>(parts: T[]) {
  const kind = parts.some(part => part.kind === 'layout') ? 'layout' : parts.some(part => part.kind === 'footage') ? 'footage' : 'overlay'
  return {
    name: parts.map(part => part.name).join(' + '),
    kind,
    placement: 'video',
    needs: [...new Set(parts.flatMap(part => part.needs))],
    component: 'combo',
    settings: {},
    parts,
    auto: true as const
  }
}
/** What a treatment needs, and on which takes: each part's ingredients over that part's scope. */
export function treatmentIngredients(treatment: TreatmentShape): { ingredient: Ingredient, roles: TakeRole[] }[] {
  const parts = treatment.component === 'combo' ? treatment.parts ?? [] : [treatment]
  return parts.flatMap(part => (COMPONENT_INGREDIENTS[part.component] ?? []).map(ingredient => ({ ingredient, roles: scopeOf(placementOf(part)) })))
}

/** Everything a shoot's treatments need of one take, by its role. */
export function ingredientsFor(treatments: TreatmentShape[], role: TakeRole): Ingredient[] {
  return [...new Set(treatments.flatMap(treatment => treatmentIngredients(treatment)
    .filter(need => need.roles.includes(role))
    .map(need => need.ingredient)))]
}

// --- the plan hash (§7) ------------------------------------------------------------------

/**
 * A hash of what Klip works from: every filmed take (spot and role) and the treatments it makes
 * ingredients for. It doesn't change as a shoot is filmed (b-roll shots added, shots ticked off),
 * only when the takes or the treatments do, which means Klip has to run again.
 */
export function planHash(bundle: ShootBundle): string {
  const takes = planTakes(bundle).map(take => `${take.spot}|${take.role}`).sort()
  const treatments = (bundle.treatments ?? []).filter(isDrawable).map(treatment => ({
    slug: slugify(treatment.name),
    component: treatment.component,
    placement: treatment.placement,
    settings: treatment.settings ?? {},
    parts: (treatment.parts ?? []).map(part => ({ component: part.component, placement: part.placement, settings: part.settings ?? {} }))
  })).sort((a, b) => a.slug.localeCompare(b.slug))
  // static ads (Kanvas): only when the shoot has them, so other shoots' hashes don't change
  const statics = staticPlanHashInput(buildStaticPlan(bundle))
  // library b-roll (contract v6): only when the shoot ticked any, so other shoots' hashes don't change
  const library = [...new Set(libraryPlan(bundle).map(clip => clip.file))].sort()
  return `sha256:${sha256Hex(JSON.stringify({ takes, treatments, ...(statics ? { statics } : {}), ...(library.length ? { library } : {}) }))}`
}

// --- Klip's index: edited/_klip.json (§6) ------------------------------------------------

const nullableNumber = z.number().nonnegative().nullable()

const KlipTakeSchema = z.object({
  spot: z.string(),
  raw_file: z.string(),
  role: z.enum(['hook', 'cta', 'beat']),
  status: z.enum(['edited', 'failed']),
  files: z.object({
    clip: z.string().nullable(),
    captions: z.string().nullable(),
    cutout: z.string().nullable().optional(),
    'captions-retro': z.string().nullable().optional()
  }),
  duration: nullableNumber,
  frames: nullableNumber,
  fps: nullableNumber,
  text: z.object({
    search_query: z.string().optional(),
    placed_text: z.object({ text: z.string(), x: z.number(), y: z.number() }).optional()
  }).optional(),
  review: z.object({ needed: z.boolean(), reasons: z.array(z.string()), notes: z.array(z.string()) }),
  /** sent as sound only: its clip is captions over a plain backdrop, not the speaker (version 5) */
  audio_only: z.literal(true).optional()
})

const KlipBrollSchema = z.object({
  file: z.string().nullable(),
  raw_file: z.string(),
  status: z.enum(['edited', 'failed']),
  duration: nullableNumber,
  frames: nullableNumber,
  fps: nullableNumber
})

export const KlipIndexSchema = z.object({
  schema_version: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9), z.literal(10), z.literal(11)]),
  klip_version: z.string(),
  plan_hash: z.string(),
  shoot: z.string(),
  updated_at: z.string(),
  complete: z.boolean(),
  takes: z.array(KlipTakeSchema),
  broll: z.array(KlipBrollSchema),
  unknown: z.array(z.object({ raw_file: z.string(), reason: z.enum(['duplicate', 'no spot']) }))
})

export type KlipIndex = z.infer<typeof KlipIndexSchema>
export type KlipTake = z.infer<typeof KlipTakeSchema>
export type KlipBroll = z.infer<typeof KlipBrollSchema>

/**
 * Read edited/_klip.json. A schema version this code doesn't know is refused with a clear message,
 * never guessed at (§9).
 */
export function parseKlipIndex(json: unknown): { index: KlipIndex, error?: undefined } | { index?: undefined, error: string } {
  const version = (json as { schema_version?: unknown } | null)?.schema_version
  if (!(KLIP_INDEX_VERSIONS as readonly unknown[]).includes(version)) {
    return { error: `Klip's index (edited/_klip.json) is contract version ${String(version ?? 'unknown')}; Kreate reads version ${KLIP_CONTRACT_VERSION}. Update Klip or Kreate so they match.` }
  }
  const parsed = KlipIndexSchema.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { error: `Klip's index (edited/_klip.json) isn't valid: ${issue ? `${issue.path.join('.') || 'the file'} ${issue.message}` : 'unreadable'}` }
  }
  return { index: parsed.data }
}

/** A take's blocks other than its clip, as the manifest and recipes carry them. */
export type TakeBlocks = Partial<Record<Block, string | null>> & { captions: string | null }
/** A take's text ingredients, as Klip wrote them. */
export type TakeText = NonNullable<KlipTake['text']>

/** Does an indexed take have this ingredient? */
export function hasIngredient(take: { blocks?: TakeBlocks | null, text?: TakeText | null }, ingredient: Ingredient): boolean {
  if (isTextIngredient(ingredient)) return !!take.text?.[ingredient]
  return !!take.blocks?.[ingredient]
}
