import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '#shared/types/database.types'
import { MUSIC_FOLDER, musicFileName, openverseTracks, OPENVERSE_LICENCES } from '#shared/utils/textVideos'

// Music for text videos from Openverse (api.openverse.org), the open media search: only CC0 or
// public domain tracks, which can go in paid ads with no attribution. Shared by the Library's
// routes (server/api/music) and the AI connector. Anonymous access allows 100 searches a minute and
// 1,000 a day across Kreate, which is plenty for the team.

const MAX_BYTES = 40 * 1024 * 1024
const MAX_PAGES = 12

/** One page of CC0 / public domain tracks for a search. */
export async function searchOpenverseMusic(q: string, page = 1) {
  const query = q.trim().slice(0, 200)
  const at = Math.min(Math.max(Math.floor(page) || 1, 1), MAX_PAGES)
  if (!query) return { tracks: [], page: at, pages: 0 }
  type Response = { result_count: number, page_count: number, results: unknown[] }
  const body = await $fetch<Response>('https://api.openverse.org/v1/audio/', {
    query: { q: query, license: OPENVERSE_LICENCES.join(','), page_size: 20, page: at, mature: false }
  }).catch((error: { statusCode?: number }) => {
    throw createError({
      statusCode: 502,
      statusMessage: error.statusCode === 429 ? 'Openverse is busy: try again in a minute.' : 'Openverse didn\'t answer. Try again.'
    })
  })
  return { tracks: openverseTracks(body), page: at, pages: Math.min(body.page_count ?? 0, MAX_PAGES) }
}

/**
 * Import an Openverse track into the music library: look it up again by its id (so only what
 * Openverse says is CC0 or public domain gets in, whatever the caller sent), download it, put it in
 * Dropbox under <root>/_music/ and record it with its licence and source page as proof.
 */
export async function importOpenverseTrack(event: H3Event, db: SupabaseClient<Database>, id: string, title?: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Which track? Pass its Openverse id.' })
  const detail = await $fetch<unknown>(`https://api.openverse.org/v1/audio/${id}/`).catch(() => {
    throw createError({ statusCode: 502, statusMessage: 'Openverse didn\'t find that track. Try again.' })
  })
  const [track] = openverseTracks({ results: [detail] })
  if (!track) throw createError({ statusCode: 422, statusMessage: 'That track isn\'t CC0 or public domain (or is too short), so it can\'t go in ads.' })

  const existing = await db.from('music_tracks').select('id, title').eq('source_url', track.source_url).eq('archived', false).maybeSingle()
  if (existing.data) throw createError({ statusCode: 409, statusMessage: `It's already in the library as ${existing.data.title}.` })

  const response = await fetch(track.url)
  const size = Number(response.headers.get('content-length') ?? 0)
  if (!response.ok || size > MAX_BYTES) throw createError({ statusCode: 502, statusMessage: size > MAX_BYTES ? 'That track is too big to import.' : 'The track couldn\'t be downloaded. Try another.' })
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > MAX_BYTES) throw createError({ statusCode: 502, statusMessage: 'That track is too big to import.' })

  const { accessToken, root } = await dropboxAccess(event, db)
  const extension = track.filetype ?? track.url.split('?')[0]!.split('.').pop() ?? 'mp3'
  const name = (title?.trim() || track.title).slice(0, 120)
  const landed = await dropboxUploadBytes(accessToken, `${root}/${MUSIC_FOLDER}/${musicFileName(name, track.id, extension)}`, bytes)
  const path = landed.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? landed.slice(root.length + 1) : landed

  const { data, error } = await db.from('music_tracks').insert({
    title: name,
    artist: track.artist,
    path,
    duration: track.duration,
    source: 'openverse',
    source_url: track.source_url,
    licence: track.licence,
    licence_url: track.licence_url
  }).select('*').single()
  if (error) throw createError({ statusCode: 400, statusMessage: error.message })
  return data
}
