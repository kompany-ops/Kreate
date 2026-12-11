// B-roll libraries (Joe, 2026-11-30; docs/spec.md "B-roll libraries"): b-roll outlives the shoot
// that filmed it. When a shoot goes Live, each edited b-roll file in its manifest is copied (in
// Dropbox) into its product's library, or into the general library when no product is visible in
// any shot it was filmed for. One file is one library clip, whatever shots it filled, tagged with
// their beats, features and description. Pure: the app does the copying and saving.

import type { BrollClip, Manifest } from './manifest'

/** The general library: b-roll with no product in it, usable for any product. */
export const GENERAL_BROLL_LIBRARY = '_b-roll'

/** A product's library folder, beside its shoots: `<brand>/<product>/b-roll`. */
export const productBrollLibrary = (brandSlug: string, productSlug: string) => `${brandSlug}/${productSlug}/b-roll`

const baseName = (path: string) => path.split('/').pop() ?? path

/**
 * Footage from before Kreate (Joe, 2026-12-11), in a Dropbox folder: the beats a file's folders name
 * (a folder called "Problem" or "problem-shots" under a known beat), lowercased slugs. None: untagged.
 */
export function beatsFromFolders(path: string, beats: readonly string[], slug: (text: string) => string): string[] {
  const folders = path.split('/').slice(0, -1).map(slug)
  return [...new Set(beats.map(slug).filter(beat => beat && folders.some(folder => folder === beat || folder.split('-').includes(beat))))]
}

/** A description for footage from before Kreate, from its file and folder names, to be retagged later. */
export function descriptionFromPath(path: string): string {
  const parts = path.split('/')
  const name = (parts.pop() ?? '').replace(/\.[^.]+$/, '')
  const words = (text: string) => text.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  const where = parts.slice(-2).map(words).filter(Boolean).join(' / ')
  return [where, words(name)].filter(Boolean).join(': ') || 'Earlier footage'
}

/**
 * Where a shoot's b-roll file goes in a library: `<library>/<stage>/<channel>/<shoot>_<file>`.
 * The raw and edited copies share the `<shoot>_<file>` stem, so Klip sees the clip as edited.
 */
export const libraryClipPath = (library: string, stage: 'raw' | 'edited', channel: string, shootCode: string, file: string) =>
  `${library}/${stage}/${channel}/${shootCode}_${baseName(file)}`

export interface LibraryEntry {
  /** where the shoot has it, relative to the Kreate Dropbox folder */
  from: { edited: string, raw: string | null }
  library: string
  product_id: string | null
  channel_id: string | null
  edited_path: string
  raw_path: string | null
  description: string
  sections: string[]
  feature_ids: string[]
  product_visible: boolean
  duration: number | null
  source_shoot_id: string
  source_shot_id: string | null
}

export interface LibraryShoot {
  shoot: { id: string, code: string }
  brand: { slug: string }
  product: { id: string, slug: string }
  channels: { id: string, slug: string }[]
  broll: { id: string, description: string, product_visible?: boolean }[]
  features: { id: string, slug: string }[]
}

/**
 * The library clips a Live shoot's manifest makes: one per edited b-roll file (a file that filled
 * several shots, sections or features is listed under each in the manifest), in the product's
 * library unless no shot it was filmed for shows the product. Bringing in earlier shoots (Joe,
 * 2026-12-11) puts every clip in the general library (`general`) with no features (`generic`).
 */
export function libraryEntries(shoot: LibraryShoot, manifest: Pick<Manifest, 'clips'>, shootFolder: string, options: { general?: boolean, generic?: boolean } = {}): LibraryEntry[] {
  const byFile = new Map<string, BrollClip[]>()
  for (const clip of manifest.clips) {
    if (clip.kind !== 'broll') continue
    byFile.set(clip.file, [...(byFile.get(clip.file) ?? []), clip])
  }
  // two files with one name on a channel (in different beat folders) would land on one library
  // path: those take their folder's name too, e.g. S008_result_IMG_1446.mp4
  // (decided by the edited file, and the raw file gets the same prefix, so the two keep one stem)
  const named = new Map<string, number>()
  const nameKey = (channel: string, file: string) => `${channel}/${baseName(file)}`
  for (const [file, places] of byFile) named.set(nameKey(places[0]!.channel, file), (named.get(nameKey(places[0]!.channel, file)) ?? 0) + 1)
  const prefixOf = (channel: string, file: string) => (named.get(nameKey(channel, file)) ?? 0) > 1
    ? `${baseName(file.slice(0, file.lastIndexOf('/')))}_`
    : ''
  const entries: LibraryEntry[] = []
  for (const [file, places] of byFile) {
    const first = places[0]!
    const shots = places.map(place => place.shot && shoot.broll.find(shot => shot.id === place.shot!.id)).filter(shot => !!shot)
    // a file nobody ticked for a shot (dropped in by hand) shows the product, as any b-roll does
    const visible = !shots.length || shots.some(shot => shot.product_visible !== false)
    const inProduct = visible && !options.general
    const library = inProduct ? productBrollLibrary(shoot.brand.slug, shoot.product.slug) : GENERAL_BROLL_LIBRARY
    const featureSlugs = [...new Set(places.map(place => place.feature).filter((slug): slug is string => !!slug))]
    entries.push({
      from: { edited: `${shootFolder}/edited/${file}`, raw: first.raw_file ? `${shootFolder}/raw/${first.raw_file}` : null },
      library,
      product_id: inProduct ? shoot.product.id : null,
      channel_id: shoot.channels.find(channel => channel.slug === first.channel)?.id ?? null,
      edited_path: libraryClipPath(library, 'edited', first.channel, shoot.shoot.code, prefixOf(first.channel, file) + baseName(file)),
      raw_path: first.raw_file ? libraryClipPath(library, 'raw', first.channel, shoot.shoot.code, prefixOf(first.channel, file) + baseName(first.raw_file)) : null,
      description: shots[0]?.description ?? first.shot?.description ?? '',
      sections: [...new Set(places.map(place => place.section))],
      feature_ids: options.generic || !inProduct ? [] : featureSlugs.map(slug => shoot.features.find(feature => feature.slug === slug)?.id).filter((id): id is string => !!id),
      product_visible: visible,
      duration: first.duration,
      source_shoot_id: shoot.shoot.id,
      source_shot_id: shots[0]?.id ?? first.shot?.id ?? null
    })
  }
  return entries
}

// --- planning from the libraries (step 2) --------------------------------------------------------

/** A library clip, as planning needs it. */
export interface LibraryClipLike {
  id: string
  product_id: string | null
  channel_id: string | null
  any_channel: boolean
  description: string
  sections: string[]
  feature_ids: string[]
  archived: boolean
}

/** A b-roll shot, as planning needs it. */
export interface LibraryShotLike {
  id: string
  description: string
  beat: string
  format_id: string | null
  feature_id: string | null
}

const STOP_WORDS = new Set(['the', 'and', 'with', 'your', 'you', 'for', 'into', 'onto', 'over', 'from', 'its', 'it', 'a', 'an', 'of', 'on', 'in', 'to', 'up', 'out', 'at', 'as', 'is', 'are', 'their', 'them', 'they', 'this', 'that', 'shot', 'close', 'clip'])
const words = (text: string) => new Set(text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(word => word.length > 2 && !STOP_WORDS.has(word)).map(word => word.replace(/(ing|ed|es|s)$/, '')))

/** How alike two shot descriptions are, 0 to 1: the words they share (Jaccard). */
export function descriptionLikeness(a: string, b: string): number {
  const [left, right] = [words(a), words(b)]
  if (!left.size || !right.size) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared++
  return shared / (left.size + right.size - shared)
}

/** The folder name a shot's clips sit under: its beat (slug), or "general" for product shots. */
export const shotSection = (shot: Pick<LibraryShotLike, 'format_id' | 'beat'>, slug: (text: string) => string) =>
  shot.format_id ? slug(shot.beat) || 'misc' : 'general'

/**
 * Can a library clip go in this shot on this shoot? It's this product's or general, not archived,
 * on a channel of the shoot (or marked for any channel), and about the right feature: a shot for a
 * feature takes that feature's clips or generic ones; a generic shot goes under every VO, so only
 * generic clips.
 */
export function libraryFits(clip: LibraryClipLike, shot: LibraryShotLike, shoot: { productId: string, channelIds: string[] }): boolean {
  if (clip.archived) return false
  if (clip.product_id && clip.product_id !== shoot.productId) return false
  if (!clip.any_channel && !(clip.channel_id && shoot.channelIds.includes(clip.channel_id))) return false
  return shot.feature_id ? !clip.feature_ids.length || clip.feature_ids.includes(shot.feature_id) : !clip.feature_ids.length
}

export interface LibraryMatch<C> {
  clip: C
  /** filmed for this beat (or as a product shot, for a product shot) */
  sameSection: boolean
  /** 0 to 1, how alike the descriptions are */
  likeness: number
  /** worth suggesting: the same beat, or a description much like the shot's */
  good: boolean
}

/**
 * The library clips that fit a shot (libraryFits), best first: filmed for the same beat, then the
 * most alike description, then this product's before general ones.
 */
export function libraryMatches<C extends LibraryClipLike>(
  clips: C[],
  shot: LibraryShotLike,
  shoot: { productId: string, channelIds: string[] },
  slug: (text: string) => string
): LibraryMatch<C>[] {
  const section = shotSection(shot, slug)
  return clips
    .filter(clip => libraryFits(clip, shot, shoot))
    .map((clip) => {
      const likeness = descriptionLikeness(clip.description, shot.description)
      const sameSection = clip.sections.includes(section)
      return { clip, sameSection, likeness, good: sameSection || likeness >= 0.34 }
    })
    .sort((a, b) => Number(b.sameSection) - Number(a.sameSection) || b.likeness - a.likeness
      || Number(!!b.clip.product_id) - Number(!!a.clip.product_id))
}

/**
 * The channels a ticked library clip fills a shot on: the channel that filmed it, or every channel
 * the shot is filmed for when it's marked for any channel. Only the shot's own channels count.
 */
export const libraryChannels = (clip: Pick<LibraryClipLike, 'channel_id' | 'any_channel'>, shotChannels: (string | null)[]) =>
  clip.any_channel ? shotChannels : shotChannels.filter(channel => channel === clip.channel_id || channel === null)

/** A library clip a shoot ticked for one of its b-roll shots. */
export interface LibraryTick {
  id: string
  shot_id: string
  /** where it came from (a shoot, or uploaded) and Klip's edit: View opens its raw file until it has one */
  clip: LibraryClipLike & { edited_path: string, raw_path: string | null, duration: number | null, source_shoot_id?: string | null, edit_version?: string | null }
}

/**
 * The channels where a shot (with the shots linked to it, `groupIds`) has the clips it needs from
 * the library already: `needed` ticked clips there (the shoot's b-roll variations). Those channels
 * don't film it.
 */
export function libraryCoveredChannels(groupIds: string[], channels: (string | null)[], ticks: LibraryTick[], needed: number): Set<string | null> {
  const count = new Map<string | null, number>()
  for (const tick of ticks) {
    if (!groupIds.includes(tick.shot_id)) continue
    for (const channel of libraryChannels(tick.clip, channels)) count.set(channel, (count.get(channel) ?? 0) + 1)
  }
  return new Set(channels.filter(channel => (count.get(channel) ?? 0) >= Math.max(1, needed)))
}

/** Where a shot plays: its structured format's videos, or its text video format's. */
export interface LibraryPlace { format_id: string | null, text_format_id?: string | null, feature_id: string | null }

/**
 * Can a library clip go on this place too, given the shots it's on already (Joe, 2026-12-11: as long
 * as it never plays twice in one video)? Shots of different formats are never in one video, so
 * anything goes there. Within one structured format a VO is about one feature, so two shots for
 * different features never meet, but generic b-roll goes under every VO. A text video format's
 * shots all play in each of its videos.
 */
export function libraryClipFits(onShots: LibraryPlace[], place: LibraryPlace): boolean {
  return onShots.every((shot) => {
    if (shot.text_format_id || place.text_format_id) return shot.text_format_id !== place.text_format_id
    return shot.format_id !== place.format_id
      || (!!shot.feature_id && !!place.feature_id && shot.feature_id !== place.feature_id)
  })
}
