// Find music for text videos in Openverse: only CC0 or public domain tracks (server/utils/music.ts).
export default defineEventHandler(async (event) => {
  const { admin } = await requireMember(event)
  if (!admin) throw createError({ statusCode: 403, statusMessage: 'Only the team can add music' })
  const query = getQuery(event)
  return searchOpenverseMusic(String(query.q ?? ''), Number(query.page) || 1)
})
