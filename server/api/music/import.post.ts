import { MUSIC_FOLDER, musicFileName, openverseTracks } from '#shared/utils/textVideos'

// Import an Openverse track into the music library: look it up again by its id (so only what
// Openverse says is CC0 or public domain gets in, whatever the browser sent), download it, put it
// in Dropbox under <root>/_music/ and record it with its licence and source page as proof.
const MAX_BYTES = 40 * 1024 * 1024

export default defineEventHandler(async (event) => {
  const { db, admin } = await requireMember(event)
  if (!admin) throw createError({ statusCode: 403, statusMessage: 'Only the team can add music' })
  const { id, title } = await readBody<{ id?: string, title?: string }>(event)
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Which track?' })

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
})
