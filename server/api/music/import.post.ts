// Import an Openverse track into the music library (server/utils/music.ts).
export default defineEventHandler(async (event) => {
  const { db, admin } = await requireMember(event)
  if (!admin) throw createError({ statusCode: 403, statusMessage: 'Only the team can add music' })
  const { id, title } = await readBody<{ id?: string, title?: string }>(event)
  if (!id) throw createError({ statusCode: 400, statusMessage: 'Which track?' })
  return importOpenverseTrack(event, db, id, title)
})
