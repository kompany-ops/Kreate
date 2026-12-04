import { openverseTracks, OPENVERSE_LICENCES } from '#shared/utils/textVideos'

// Find music for text videos in Openverse (api.openverse.org), the open media search: only CC0 or
// public domain tracks, which can go in paid ads with no attribution. Anonymous access allows
// 100 searches a minute and 1,000 a day across Kreate, which is plenty for the team.
export default defineEventHandler(async (event) => {
  const { admin } = await requireMember(event)
  if (!admin) throw createError({ statusCode: 403, statusMessage: 'Only the team can add music' })
  const query = getQuery(event)
  const q = String(query.q ?? '').trim().slice(0, 200)
  const page = Math.min(Math.max(Number(query.page) || 1, 1), 12)
  if (!q) return { tracks: [], page, pages: 0 }

  type Response = { result_count: number, page_count: number, results: unknown[] }
  const body = await $fetch<Response>('https://api.openverse.org/v1/audio/', {
    query: { q, license: OPENVERSE_LICENCES.join(','), page_size: 20, page, mature: false }
  }).catch((error: { statusCode?: number }) => {
    throw createError({
      statusCode: 502,
      statusMessage: error.statusCode === 429 ? 'Openverse is busy: try again in a minute.' : 'Openverse didn\'t answer. Try again.'
    })
  })
  return { tracks: openverseTracks(body), page, pages: Math.min(body.page_count ?? 0, 12) }
})
