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
 * library unless no shot it was filmed for shows the product.
 */
export function libraryEntries(shoot: LibraryShoot, manifest: Pick<Manifest, 'clips'>, shootFolder: string): LibraryEntry[] {
  const byFile = new Map<string, BrollClip[]>()
  for (const clip of manifest.clips) {
    if (clip.kind !== 'broll') continue
    byFile.set(clip.file, [...(byFile.get(clip.file) ?? []), clip])
  }
  const entries: LibraryEntry[] = []
  for (const [file, places] of byFile) {
    const first = places[0]!
    const shots = places.map(place => place.shot && shoot.broll.find(shot => shot.id === place.shot!.id)).filter(shot => !!shot)
    // a file nobody ticked for a shot (dropped in by hand) shows the product, as any b-roll does
    const visible = !shots.length || shots.some(shot => shot.product_visible !== false)
    const library = visible ? productBrollLibrary(shoot.brand.slug, shoot.product.slug) : GENERAL_BROLL_LIBRARY
    const featureSlugs = [...new Set(places.map(place => place.feature).filter((slug): slug is string => !!slug))]
    entries.push({
      from: { edited: `${shootFolder}/edited/${file}`, raw: first.raw_file ? `${shootFolder}/raw/${first.raw_file}` : null },
      library,
      product_id: visible ? shoot.product.id : null,
      channel_id: shoot.channels.find(channel => channel.slug === first.channel)?.id ?? null,
      edited_path: libraryClipPath(library, 'edited', first.channel, shoot.shoot.code, file),
      raw_path: first.raw_file ? libraryClipPath(library, 'raw', first.channel, shoot.shoot.code, first.raw_file) : null,
      description: shots[0]?.description ?? first.shot?.description ?? '',
      sections: [...new Set(places.map(place => place.section))],
      feature_ids: featureSlugs.map(slug => shoot.features.find(feature => feature.slug === slug)?.id).filter((id): id is string => !!id),
      product_visible: visible,
      duration: first.duration,
      source_shoot_id: shoot.shoot.id,
      source_shot_id: shots[0]?.id ?? first.shot?.id ?? null
    })
  }
  return entries
}
