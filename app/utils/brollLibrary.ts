import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { Manifest } from '#shared/utils/manifest'
import { libraryEntries } from '#shared/utils/brollLibrary'
import { shootFolder } from '#shared/utils/shootsheet'
import { dropboxCopyFile, dropboxRoot } from './dropboxUploader'

/**
 * Put a Live shoot's b-roll in the libraries (shared/utils/brollLibrary.ts): copy each edited file
 * and its raw file into the library in Dropbox (nothing is downloaded), then record it. Safe to run
 * again: files already copied are kept, and clips already in the library keep their channels and archiving. Returns
 * how many clips the shoot has in the libraries.
 */
export async function addShootBrollToLibrary(db: ReturnType<typeof useDb>, bundle: LoadedShoot, manifest: Pick<Manifest, 'clips'>, options: { general?: boolean } = {}): Promise<number> {
  const root = (await dropboxRoot()).toLowerCase()
  // back to a path relative to the root, in Dropbox's case
  const relative = (path: string) => path.toLowerCase().startsWith(`${root}/`) ? path.slice(root.length + 1) : path
  const entries = libraryEntries({
    shoot: bundle.shoot,
    brand: bundle.brand,
    product: bundle.product,
    channels: bundle.channels,
    broll: bundle.broll
  }, manifest, shootFolder(bundle), options)
  const rows = []
  for (const entry of entries) {
    const edited = await dropboxCopyFile(entry.from.edited, entry.edited_path)
    // the raw file is a nice-to-have (Klip re-edits from it): the clip goes in without it
    const raw = entry.from.raw && entry.raw_path ? await dropboxCopyFile(entry.from.raw, entry.raw_path).catch(() => null) : null
    rows.push({
      product_id: entry.product_id,
      channel_id: entry.channel_id,
      edited_path: relative(edited.path),
      raw_path: raw ? relative(raw.path) : null,
      description: entry.description,
      sections: entry.sections,
      product_visible: entry.product_visible,
      duration: entry.duration,
      content_hash: edited.contentHash,
      raw_content_hash: raw?.contentHash ?? null,
      source_shoot_id: entry.source_shoot_id,
      source_shot_id: entry.source_shot_id
    })
  }
  if (rows.length) {
    // a clip already there gets its details and hashes refreshed; the channels it's for and its
    // archiving stay as set. A new one is for the channel that filmed it.
    const { data: there, error: thereError } = await db.from('broll_library').select('edited_path').in('edited_path', rows.map(row => row.edited_path))
    if (thereError) throw thereError
    const known = new Set((there ?? []).map(row => row.edited_path))
    const fresh = rows.filter(row => !known.has(row.edited_path)).map(row => ({ ...row, channel_ids: row.channel_id ? [row.channel_id] : [] }))
    const refreshed = rows.filter(row => known.has(row.edited_path))
    if (fresh.length) {
      const { error } = await db.from('broll_library').insert(fresh)
      if (error) throw error
    }
    if (refreshed.length) {
      const { error } = await db.from('broll_library').upsert(refreshed, { onConflict: 'org_id,edited_path' })
      if (error) throw error
    }
  }
  return rows.length
}
