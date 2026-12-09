import type { H3Event } from 'h3'
import * as z from 'zod/v4'
import type { Json } from '#shared/types/database.types'
import type { Row } from '#shared/types/models'
import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { TextLine, TextShot } from '#shared/utils/textVideos'
import type { ShootToolKit } from './connectorShootTools'
import type { ConnectorDb } from './connectorTools'

// The AI connector's text video tools (docs/contract.md §7b, docs/spec.md "Text videos"): the
// Library's text video formats (TF##), each holding its shots in order, the text suggested for it
// (T##, which plays only over that format) and the songs that suit it, and the music library (CC0 or
// public domain tracks from Openverse). They write what the
// Library writes, as the person, so the database's rules apply (the team writes the Library). What
// the AI adds is tagged "ai-draft" until a person saves it in Kreate. Putting text and formats on a
// shoot is update_shoot's; a shoot's text batches are get_batches' with medium "text".

export interface TextToolKit extends Omit<ShootToolKit, 'paths'> {
  paths: { shoot: (code: string) => string }
  event: H3Event
}

const check = <T>(result: { data: T, error: { message: string } | null }): T => {
  if (result.error) throw new Error(result.error.message)
  return result.data
}
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const withDraftTag = (tags: string[] | undefined) => [...new Set([...(tags ?? []).map(tag => tag.trim().toLowerCase()).filter(Boolean), AI_DRAFT_TAG])]
const teamOnly = (role: string, what: string) => {
  if (!isTeamRole(role)) throw new Error(`Only the team can change ${what}.`)
}
/** createError's message, or a thrown Error's */
const reason = (caught: unknown) => (caught as { statusMessage?: string })?.statusMessage || (caught instanceof Error ? caught.message : 'Something went wrong in Kreate.')

const lineInput = z.object({
  text: z.string().min(1).max(300).describe('What shows on screen, with {{brand}}, {{product}}, channel and custom slots as in scripts'),
  role: z.enum(TEXT_ROLES).optional().describe('hook (the opening line), body or cta (the last line, what to do)'),
  emphasis: z.array(z.string().min(1).max(60)).max(6).optional().describe('Whole words or phrases in this line to emphasise'),
  hold: z.number().min(0.5).max(60).optional().describe('Seconds on screen (otherwise Klip times it from reading speed)')
})
const shotInput = z.object({
  description: z.string().min(1).max(500).describe('What to film or photograph, e.g. "Slow pan across the pack on a bathroom shelf"'),
  kind: z.enum(TEXT_SHOT_KINDS).describe('clip (a video clip) or still (a photo, shown without movement)'),
  seconds: z.number().min(0.5).max(60).optional().describe('This shot\'s share of the video (otherwise it\'s split evenly)')
})
type LineArg = z.infer<typeof lineInput>
type ShotArg = z.infer<typeof shotInput>

export function registerTextTools(kit: TextToolKit) {
  const { server, guarded, text, failure, link, paths, organisationArg, event } = kit
  const formatLink = (id: string) => link(`/library?group=text&tab=text-formats&open=${id}`)
  const formatsLink = link('/library?group=text&tab=text-formats')

  async function textByCode(db: ConnectorDb, code: string) {
    const row = check(await db.from('text_templates').select('*').eq('code', code.trim().toUpperCase()).maybeSingle())
    if (!row) throw new Error(`There's no text ${code.toUpperCase()}. get_text_videos lists them.`)
    return row
  }
  async function formatByCode(db: ConnectorDb, code: string) {
    const row = check(await db.from('text_formats').select('*').eq('code', code.trim().toUpperCase()).maybeSingle())
    if (!row) throw new Error(`There's no text video format ${code.toUpperCase()}. get_text_videos lists them.`)
    return row
  }
  /** a format's songs, in order */
  async function songsOf(db: ConnectorDb, formatIds: string[]) {
    if (!formatIds.length) return new Map<string, { id: string, title: string }[]>()
    const rows = check(await db.from('text_format_tracks').select('text_format_id, track_id, sort_order').in('text_format_id', formatIds).order('sort_order')) ?? []
    const ids = [...new Set(rows.map(row => row.track_id))]
    const tracks = new Map((ids.length ? check(await db.from('music_tracks').select('id, title, archived').in('id', ids)) ?? [] : []).map(track => [track.id, track]))
    const songs = new Map<string, { id: string, title: string }[]>()
    for (const row of rows) {
      const track = tracks.get(row.track_id)
      if (!track || track.archived) continue
      songs.set(row.text_format_id, [...(songs.get(row.text_format_id) ?? []), { id: track.id, title: track.title }])
    }
    return songs
  }
  /** song titles or ids → music library ids, in the order given */
  async function trackIds(db: ConnectorDb, songs: string[]) {
    const tracks = check(await db.from('music_tracks').select('id, title').eq('archived', false)) ?? []
    return songs.map((song) => {
      const track = tracks.find(entry => entry.id === song.trim()) ?? tracks.find(entry => same(entry.title, song))
      if (!track) throw new Error(`There's no song "${song}" in the music library. get_text_videos lists it; search_music and import_music add more.`)
      return track.id
    })
  }
  async function setSongs(db: ConnectorDb, formatId: string, ids: string[]) {
    const wanted = [...new Set(ids)]
    check(await db.from('text_format_tracks').delete().eq('text_format_id', formatId))
    if (wanted.length) check(await db.from('text_format_tracks').insert(wanted.map((track, index) => ({ text_format_id: formatId, track_id: track, sort_order: index }))))
  }

  const describeText = (row: Row<'text_templates'>, formatCode?: string | null) => ({
    code: row.code,
    ...(formatCode !== undefined ? { format: formatCode ?? 'none yet: give it one with update_text format' } : {}),
    lines: parseTextLines(row.lines),
    tags: row.tags.filter(tag => tag !== AI_DRAFT_TAG),
    ai_draft: row.tags.includes(AI_DRAFT_TAG) || undefined,
    notes: row.notes ?? undefined,
    archived: row.archived || undefined,
    link: row.text_format_id ? formatLink(row.text_format_id) : formatsLink
  })
  const describeFormat = (row: Row<'text_formats'>, songs: { title: string }[], texts: Row<'text_templates'>[] = []) => ({
    code: row.code,
    name: row.name,
    description: row.description,
    shots: parseTextShots(row.shots).map((shot, index) => ({ position: index + 1, ...shot })),
    texts: texts.map(entry => describeText(entry)),
    songs: songs.map(song => song.title),
    tags: row.tags.filter(tag => tag !== AI_DRAFT_TAG),
    ai_draft: row.tags.includes(AI_DRAFT_TAG) || undefined,
    archived: row.archived || undefined,
    link: formatLink(row.id)
  })
  const cleanLines = (lines: LineArg[]): TextLine[] => cleanTextLines(lines)
  const cleanShots = (shots: ShotArg[]): TextShot[] => cleanTextShots(shots)

  // --- reading -------------------------------------------------------------------------------------
  server.registerTool('get_text_videos', {
    title: 'Get text videos',
    description: 'The Library\'s text videos: its text video formats (TF##), each with its shots in order (clips or stills), the text suggested for it (T##: lines shown on screen, with roles, emphasis and holds) and the songs that suit it, and the music library (CC0 or public domain tracks). Text videos have no talent and no voiceover: a text plays only over its own format, on each channel\'s own footage, with one of the format\'s songs.',
    inputSchema: z.object({
      archived: z.boolean().optional().describe('true: include archived text and formats'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: true }
  }, guarded(async ({ archived }: { archived?: boolean, organisation?: string }, org, db) => {
    let texts = db.from('text_templates').select('*').order('code')
    let formats = db.from('text_formats').select('*').order('code')
    if (!archived) {
      texts = texts.eq('archived', false)
      formats = formats.eq('archived', false)
    }
    const [textRows, formatRows, tracks] = await Promise.all([
      texts,
      formats,
      db.from('music_tracks').select('id, title, artist, duration, licence, source').eq('archived', false).order('title')
    ])
    const formatList = check(formatRows) ?? []
    const textList = check(textRows) ?? []
    const songs = await songsOf(db, formatList.map(row => row.id))
    const unfiled = textList.filter(row => !row.text_format_id)
    return text({
      organisation: org.name,
      text_video_formats: formatList.map(row => describeFormat(row, songs.get(row.id) ?? [], textList.filter(entry => entry.text_format_id === row.id))),
      ...(unfiled.length ? { text_without_a_format: unfiled.map(row => describeText(row, null)) } : {}),
      music: (check(tracks) ?? []).map(track => ({ title: track.title, artist: track.artist, length: trackLength(Number(track.duration)), licence: track.licence, source: track.source })),
      link: formatsLink,
      note: 'On a draft shoot, update_shoot add_text_formats puts formats on and add_texts picks their text (a text\'s format goes on with it). add_text with `shoot` writes new text for a format straight onto a shoot.'
    })
  }))

  // --- text ----------------------------------------------------------------------------------------
  server.registerTool('add_text', {
    title: 'Add text',
    description: `Write text for a text video format (the team only): lines shown on screen in order over the format's shots, usually a hook line, a few body lines and a CTA line. It's suggested for that format in the Library with the next code (T01…), tagged "${AI_DRAFT_TAG}" for a person to review, and plays only over that format; with \`shoot\`, it goes onto that draft shoot too (and the format with it). Write for the format's footage. Follow the voice, script rules and claims as for scripts. Keep each line short enough to read in a couple of seconds. Check get_text_videos first so you don't write a near-duplicate. The same words over another format is a separate text: add it there too.`,
    inputSchema: z.object({
      format: z.string().min(2).max(10).describe('The text video format it\'s for, e.g. TF02'),
      lines: z.array(lineInput).min(1).max(MAX_TEXT_LINES),
      shoot: z.string().min(2).max(10).optional().describe('A draft shoot code to put it on too, e.g. S008'),
      tags: z.array(z.string().min(1).max(40)).max(12).optional(),
      notes: z.string().max(2000).nullable().optional(),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async (input: { format: string, lines: LineArg[], shoot?: string, tags?: string[], notes?: string | null, organisation?: string }, org, db) => {
    teamOnly(org.role, 'the Library')
    const lines = cleanLines(input.lines)
    const format = await formatByCode(db, input.format)
    if (format.archived) return failure(`${format.code} is archived: restore it first (update_text_format).`)
    let id: string
    let shootCode: string | undefined
    if (input.shoot) {
      let bundle = await loadShoot(db, input.shoot)
      if (!bundle.text?.formats.some(entry => entry.id === format.id)) {
        await addShootTextFormats(db, bundle, [format.id])
        bundle = await loadShoot(db, input.shoot)
      }
      id = await writeShootText(db, bundle, format.id, lines, { tags: withDraftTag(input.tags) })
      shootCode = bundle.shoot.code
      if (input.notes) check(await db.from('text_templates').update({ notes: input.notes }).eq('id', id))
    } else {
      const codes = (check(await db.from('text_templates').select('code')) ?? []).map(row => row.code)
      id = check(await db.from('text_templates').insert({
        code: nextTextCode('T', codes),
        text_format_id: format.id,
        lines: lines as unknown as Json,
        tags: withDraftTag(input.tags),
        notes: input.notes?.trim() || null
      }).select('id').single())!.id
    }
    await db.rpc('post_ai_drafts_event', { p_kind: 'texts', p_count: 1 })
    const row = check(await db.from('text_templates').select('*').eq('id', id).single())!
    return text({
      added: 'text',
      organisation: org.name,
      ...describeText(row, format.code),
      ...(shootCode ? { on_shoot: shootCode, shoot_link: link(`${paths.shoot(shootCode)}?tab=text`) } : {}),
      review: `It's in Kreate's Library under Text videos → Formats → ${format.code}, tagged "${AI_DRAFT_TAG}".`
    })
  }))

  server.registerTool('update_text', {
    title: 'Update text',
    description: 'Change Library text (the team only): its lines (replacing them all), tags or notes, give text from before a format (only text with none: text_without_a_format in get_text_videos), or archive or restore it. Only what you pass changes. Shoots already planned keep the text as it was planned. Confirm with the person before archiving.',
    inputSchema: z.object({
      text: z.string().min(2).max(10).describe('The text\'s code, e.g. T03'),
      format: z.string().min(2).max(10).optional().describe('The text video format for text that has none yet, e.g. TF02'),
      lines: z.array(lineInput).min(1).max(MAX_TEXT_LINES).optional(),
      tags: z.array(z.string().min(1).max(40)).max(12).optional(),
      notes: z.string().max(2000).nullable().optional(),
      archived: z.boolean().optional().describe('true archives it (no new shoots can use it), false restores it'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: true }
  }, guarded(async (input: { text: string, format?: string, lines?: LineArg[], tags?: string[], notes?: string | null, archived?: boolean, organisation?: string }, org, db) => {
    teamOnly(org.role, 'the Library')
    const current = await textByCode(db, input.text)
    const fields: Partial<Row<'text_templates'>> = {}
    if (input.format) {
      const format = await formatByCode(db, input.format)
      if (current.text_format_id && current.text_format_id !== format.id) return failure(`${current.code} already belongs to another format. For the same words over ${format.code}, add them there with add_text.`)
      fields.text_format_id = format.id
    }
    if (input.lines) fields.lines = cleanLines(input.lines) as unknown as Json
    if (input.tags !== undefined) fields.tags = current.tags.includes(AI_DRAFT_TAG) ? withDraftTag(input.tags) : input.tags
    if (input.notes !== undefined) fields.notes = input.notes?.trim() || null
    if (input.archived !== undefined) fields.archived = input.archived
    if (!Object.keys(fields).length) return failure('Nothing to change: pass what should change.')
    check(await db.from('text_templates').update(fields).eq('id', current.id))
    const row = check(await db.from('text_templates').select('*').eq('id', current.id).single())!
    const formatCode = row.text_format_id ? check(await db.from('text_formats').select('code').eq('id', row.text_format_id).single())?.code ?? null : null
    return text({ updated: 'text', organisation: org.name, changed: Object.keys(fields), ...describeText(row, formatCode) })
  }))

  // --- text video formats --------------------------------------------------------------------------
  const formatArgs = {
    name: z.string().min(1).max(120).optional(),
    description: z.string().max(2000).nullable().optional().describe('What the video looks like: the feel of its footage'),
    shots: z.array(shotInput).min(1).max(MAX_TEXT_SHOTS).optional().describe('The shots behind the text, in order, replacing the current ones. Each is filmed on every channel.'),
    songs: z.array(z.string().min(1).max(200)).max(30).optional().describe('Songs from the music library that suit it, by title or id, replacing the current set. Each video gets one, in turn.'),
    tags: z.array(z.string().min(1).max(40)).max(12).optional()
  }
  type FormatArgs = { name?: string, description?: string | null, shots?: ShotArg[], songs?: string[], tags?: string[] }

  server.registerTool('add_text_format', {
    title: 'Add text video format',
    description: `Add a text video format to the Library (the team only), tagged "${AI_DRAFT_TAG}" for a person to review: its name, what it looks like, its shots in order (clips or stills; stills never move), the text suggested for it (each plays only over this format; add_text adds more later) and the songs that suit it (from the music library; a shoot can't be planned with a format that has none). Check get_text_videos first: if it's close to one already there, suggest changing that one instead.`,
    inputSchema: z.object({
      ...formatArgs,
      texts: z.array(z.object({ lines: z.array(lineInput).min(1).max(MAX_TEXT_LINES) })).max(10).optional().describe('Text to suggest for it, each its lines in order (each gets the next T## code)'),
      name: formatArgs.name.unwrap(),
      shots: formatArgs.shots.unwrap(),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async (input: FormatArgs & { name: string, shots: ShotArg[], texts?: { lines: LineArg[] }[], organisation?: string }, org, db) => {
    teamOnly(org.role, 'the Library')
    const named = check(await db.from('text_formats').select('code, name').ilike('name', input.name.trim()).maybeSingle())
    if (named) return failure(`There's already a text video format called ${named.name} (${named.code}). Change it with update_text_format, or give this one another name.`)
    const shots = cleanShots(input.shots)
    const texts = (input.texts ?? []).map(entry => cleanLines(entry.lines))
    const songs = input.songs?.length ? await trackIds(db, input.songs) : []
    const codes = (check(await db.from('text_formats').select('code')) ?? []).map(row => row.code)
    const row = check(await db.from('text_formats').insert({
      code: nextTextCode('TF', codes),
      name: input.name.trim(),
      description: input.description?.trim() || null,
      shots: shots as unknown as Json,
      tags: withDraftTag(input.tags)
    }).select('*').single())!
    if (songs.length) await setSongs(db, row.id, songs)
    const textCodes = (check(await db.from('text_templates').select('code')) ?? []).map(entry => entry.code)
    for (const lines of texts) {
      const code = nextTextCode('T', textCodes)
      textCodes.push(code)
      check(await db.from('text_templates').insert({ code, text_format_id: row.id, lines: lines as unknown as Json, tags: [AI_DRAFT_TAG] }))
    }
    await db.rpc('post_ai_drafts_event', { p_kind: 'text video formats', p_count: 1 })
    if (texts.length) await db.rpc('post_ai_drafts_event', { p_kind: 'texts', p_count: texts.length })
    const listed = await songsOf(db, [row.id])
    const suggested = check(await db.from('text_templates').select('*').eq('text_format_id', row.id).order('code')) ?? []
    return text({
      added: 'text video format',
      organisation: org.name,
      ...describeFormat(row, listed.get(row.id) ?? [], suggested),
      ...(songs.length ? {} : { note: 'It has no songs yet: add some (update_text_format songs) before a shoot with it can be planned.' }),
      review: `It's in Kreate's Library under Text videos → Formats, tagged "${AI_DRAFT_TAG}".`
    })
  }))

  server.registerTool('update_text_format', {
    title: 'Update text video format',
    description: 'Change a text video format (the team only): its name, description, shots (replacing them all), songs (replacing the set) or tags, or archive or restore it. Only what you pass changes. Shoots already using it keep its shots as they were added; its songs apply to every shoot from when it next goes Live. Confirm with the person before archiving.',
    inputSchema: z.object({
      format: z.string().min(2).max(10).describe('The format\'s code, e.g. TF02'),
      ...formatArgs,
      archived: z.boolean().optional().describe('true archives it (no new shoots can use it), false restores it'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: true }
  }, guarded(async (input: FormatArgs & { format: string, archived?: boolean, organisation?: string }, org, db) => {
    teamOnly(org.role, 'the Library')
    const current = await formatByCode(db, input.format)
    const fields: Partial<Row<'text_formats'>> = {}
    if (input.name?.trim()) {
      const named = check(await db.from('text_formats').select('code, name').neq('id', current.id).ilike('name', input.name.trim()).maybeSingle())
      if (named) return failure(`${named.code} is already called ${named.name}.`)
      fields.name = input.name.trim()
    }
    if (input.description !== undefined) fields.description = input.description?.trim() || null
    if (input.shots) fields.shots = cleanShots(input.shots) as unknown as Json
    if (input.tags !== undefined) fields.tags = current.tags.includes(AI_DRAFT_TAG) ? withDraftTag(input.tags) : input.tags
    if (input.archived !== undefined) fields.archived = input.archived
    const songs = input.songs ? await trackIds(db, input.songs) : null
    if (!Object.keys(fields).length && !songs) return failure('Nothing to change: pass what should change.')
    if (Object.keys(fields).length) check(await db.from('text_formats').update(fields).eq('id', current.id))
    if (songs) await setSongs(db, current.id, songs)
    const row = check(await db.from('text_formats').select('*').eq('id', current.id).single())!
    const listed = await songsOf(db, [row.id])
    const suggested = check(await db.from('text_templates').select('*').eq('text_format_id', row.id).eq('archived', false).order('code')) ?? []
    return text({ updated: 'text video format', organisation: org.name, changed: [...Object.keys(fields), ...(songs ? ['songs'] : [])], ...describeFormat(row, listed.get(row.id) ?? [], suggested) })
  }))

  // --- music ---------------------------------------------------------------------------------------
  server.registerTool('search_music', {
    title: 'Search music',
    description: 'Search Openverse, the open media library, for music for text videos (the team only). Only CC0 or public domain tracks of 10 seconds or more come back: they can go in paid ads with no credit. Search by mood, genre or instrument (e.g. "upbeat acoustic", "lofi piano"). Import the ones that fit with import_music.',
    inputSchema: z.object({
      query: z.string().min(1).max(200),
      page: z.number().int().min(1).max(12).optional(),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: true, openWorldHint: true }
  }, guarded(async ({ query, page }: { query: string, page?: number, organisation?: string }, org) => {
    teamOnly(org.role, 'the music library')
    try {
      const found = await searchOpenverseMusic(query, page ?? 1)
      return text({
        query,
        page: found.page,
        pages: found.pages,
        tracks: found.tracks.map(track => ({ id: track.id, title: track.title, artist: track.artist, length: trackLength(track.duration), licence: track.licence, source: track.provider, listen: track.source_url })),
        note: found.tracks.length ? 'Give the person the listen links to hear them; import_music adds the ones they like.' : 'Nothing CC0 or public domain matched: try other words.'
      })
    } catch (caught) {
      return failure(reason(caught))
    }
  }))

  server.registerTool('import_music', {
    title: 'Import music',
    description: 'Add Openverse tracks to the music library (the team only), by the ids search_music gave: Kreate checks each is CC0 or public domain, downloads it into Dropbox (_music) and records its licence. Dropbox must be connected. Then give formats songs with update_text_format. Confirm with the person which tracks first.',
    inputSchema: z.object({
      tracks: z.array(z.object({
        id: z.string().uuid().describe('The track\'s Openverse id (search_music)'),
        title: z.string().min(1).max(120).optional().describe('A title for the library (otherwise Openverse\'s)')
      })).min(1).max(10),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
  }, guarded(async ({ tracks }: { tracks: { id: string, title?: string }[], organisation?: string }, org, db) => {
    teamOnly(org.role, 'the music library')
    const added: { title: string, length: string, licence: string }[] = []
    const problems: string[] = []
    for (const track of tracks) {
      try {
        const row = await importOpenverseTrack(event, db, track.id, track.title)
        added.push({ title: row.title, length: trackLength(Number(row.duration)), licence: row.licence })
      } catch (caught) {
        problems.push(`${track.title ?? track.id}: ${reason(caught)}`)
      }
    }
    if (!added.length) return failure(problems.join('\n'))
    return text({ added, ...(problems.length ? { problems } : {}), organisation: org.name, link: formatsLink })
  }))
}

async function loadShoot(db: ConnectorDb, code: string): Promise<LoadedShoot> {
  const bundle = await loadShootBundle(db, code.trim().toUpperCase())
  if (!bundle) throw new Error(`There's no shoot ${code}. Use a code from list_shoots.`)
  return bundle
}

/** A shoot's text videos as get_shoot shows them. */
export function shootTextSummary(bundle: LoadedShoot, link: string) {
  const text = bundle.text
  if (!text?.formats.length && !text?.texts.length) {
    return { formats: [], note: 'No text videos yet: update_shoot add_text_formats puts formats on and add_texts picks their text (get_text_videos lists them).' }
  }
  const channel = (id: string | null) => id ? bundle.channels.find(entry => entry.id === id)?.name ?? null : undefined
  const describe = (entry: (typeof text.texts)[number]) => ({
    code: entry.code,
    // a hook used as text (only on shoots from before) is scored as that hook
    ...(entry.source === 'hook' ? { source: 'the shoot\'s hook' } : {}),
    lines: entry.lines,
    for_channel: channel(entry.cast_channel_id)
  })
  const everyFormat = text.texts.filter(entry => !entry.format_id)
  return {
    formats: text.formats.map(format => ({
      code: format.code,
      name: format.name,
      shots: format.shots.map((shot, index) => ({ position: index + 1, ...shot })),
      texts: text.texts.filter(entry => entry.format_id === format.id).map(describe),
      songs: format.tracks.map(track => track.title),
      ...(format.tracks.length < format.all_tracks.length ? { songs_left_out: format.all_tracks.filter(track => !format.tracks.some(used => used.id === track.id)).map(track => track.title) } : {})
    })),
    ...(everyFormat.length ? { texts_over_every_format: everyFormat.map(describe) } : {}),
    note: 'Each format\'s text plays only over it, on each channel\'s own footage; a format\'s shots are on the b-roll list.' + (everyFormat.length ? ' texts_over_every_format were added before text belonged to a format.' : ''),
    link
  }
}
