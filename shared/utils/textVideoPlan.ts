// Text videos on a shoot (docs/contract.md §7b): the writes the app and the AI connector share,
// always with the caller's own Supabase client, so RLS and the database's rules apply. While a shoot
// is a draft it takes text formats from the Library, and for each format the text to show over it:
// picked from the text suggested for the format, or written on the shoot (which suggests it for the
// format too). A text plays only over its own format. A text format's shots become b-roll shots, one
// per format shot in order, filmed per channel.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '../types/database.types'
import type { LoadedShoot } from './loadShoot'
import type { TextLine } from './textVideos'
import { cleanTextLines, nextTextCode, parseTextLines, parseTextShots } from './textVideos'

type Db = SupabaseClient<Database>

function check<T>(result: { data: T, error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

function requireDraft(bundle: LoadedShoot, what: string) {
  if (bundle.shoot.status !== 'draft') throw new Error(`The shoot is planned: put it back to draft to change ${what}.`)
}
const textOf = (bundle: LoadedShoot) => bundle.text ?? { formats: [], texts: [] }

/**
 * Add text formats to a draft shoot: each with its shots as they are now, and a b-roll shot for
 * each (filmed on every channel). Returns how many were added.
 */
export async function addShootTextFormats(db: Db, bundle: LoadedShoot, formatIds: string[]): Promise<number> {
  requireDraft(bundle, 'its text video formats')
  const fresh = [...new Set(formatIds)].filter(id => !textOf(bundle).formats.some(format => format.id === id))
  if (!fresh.length) return 0
  const rows = check(await db.from('text_formats').select('id, code, shots, archived').in('id', fresh)) ?? []
  if (rows.some(row => row.archived)) throw new Error('Archived text video formats can\'t be added to a shoot.')
  if (rows.length < fresh.length) throw new Error('One of those text video formats isn\'t in this organisation.')
  const order = textOf(bundle).formats.length
  const sorted = [...rows].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
  check(await db.from('shoot_text_formats').insert(sorted.map((row, index) => ({
    shoot_id: bundle.shoot.id, text_format_id: row.id, shots: row.shots as Json, sort_order: order + index
  }))))
  let sort = Math.max(0, ...bundle.broll.map(shot => shot.sort_order)) + 1
  check(await db.from('broll_shots').insert(sorted.flatMap(row => parseTextShots(row.shots).map((shot, index) => ({
    shoot_id: bundle.shoot.id,
    channel_id: null,
    beat: 'text',
    description: shot.description,
    text_format_id: row.id,
    position: index + 1,
    still: shot.kind === 'still',
    sort_order: sort++
  })))))
  return fresh.length
}

/** Take a text format off a draft shoot; its shots and its text go with it. */
export async function removeShootTextFormat(db: Db, bundle: LoadedShoot, formatId: string) {
  requireDraft(bundle, 'its text video formats')
  check(await db.from('shoot_text_formats').delete().eq('shoot_id', bundle.shoot.id).eq('text_format_id', formatId))
}

/**
 * Add Library text (T##) to a draft shoot, each under its format, with its lines as they are now.
 * A text's format goes on the shoot too when it isn't yet. Returns how many were added.
 */
export async function addShootTexts(db: Db, bundle: LoadedShoot, textIds: string[]): Promise<number> {
  requireDraft(bundle, 'its text')
  const fresh = [...new Set(textIds)].filter(id => !textOf(bundle).texts.some(text => text.source === 'text' && text.template_id === id))
  if (!fresh.length) return 0
  const rows = check(await db.from('text_templates').select('id, code, lines, archived, text_format_id').in('id', fresh)) ?? []
  if (rows.some(row => row.archived)) throw new Error('Archived text can\'t be added to a shoot.')
  if (rows.length < fresh.length) throw new Error('One of those texts isn\'t in this organisation.')
  const homeless = rows.filter(row => !row.text_format_id)
  if (homeless.length) throw new Error(`${homeless.map(row => row.code).join(', ')} ${homeless.length === 1 ? 'isn\'t' : 'aren\'t'} in a text video format yet: move ${homeless.length === 1 ? 'it' : 'them'} into one in the Library first.`)
  const missing = [...new Set(rows.map(row => row.text_format_id!))].filter(id => !textOf(bundle).formats.some(format => format.id === id))
  if (missing.length) await addShootTextFormats(db, bundle, missing)
  const order = textOf(bundle).texts.length
  check(await db.from('shoot_texts').insert([...rows].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true })).map((row, index) => ({
    shoot_id: bundle.shoot.id, text_template_id: row.id, text_format_id: row.text_format_id, code: row.code, lines: row.lines as Json, sort_order: order + index
  }))))
  return fresh.length
}

/**
 * Write new text for one of a draft shoot's formats: it's suggested for that format in the Library
 * (the next T## code) and goes onto the shoot. Returns its Library id.
 */
export async function writeShootText(db: Db, bundle: LoadedShoot, formatId: string, lines: Partial<TextLine>[], options: { tags?: string[] } = {}): Promise<string> {
  requireDraft(bundle, 'its text')
  if (!textOf(bundle).formats.some(format => format.id === formatId)) throw new Error('Add the text video format to the shoot first.')
  const cleaned = cleanTextLines(lines)
  const codes = (check(await db.from('text_templates').select('code')) ?? []).map(row => row.code)
  const row = check(await db.from('text_templates').insert({
    code: nextTextCode('T', codes),
    lines: cleaned as unknown as Json,
    text_format_id: formatId,
    tags: options.tags ?? []
  }).select('id').single())!
  await addShootTexts(db, bundle, [row.id])
  return row.id
}

/** Change a text's wording on this draft shoot only (the Library's suggestion stays as it is). */
export async function setShootTextLines(db: Db, bundle: LoadedShoot, shootTextId: string, lines: Partial<TextLine>[]) {
  requireDraft(bundle, 'its text')
  check(await db.from('shoot_texts').update({ lines: cleanTextLines(lines) as unknown as Json }).eq('id', shootTextId).eq('shoot_id', bundle.shoot.id))
}

/** Put text from before (over every format) under one of the shoot's formats. */
export async function setShootTextFormat(db: Db, bundle: LoadedShoot, shootTextId: string, formatId: string) {
  requireDraft(bundle, 'its text')
  check(await db.from('shoot_texts').update({ text_format_id: formatId }).eq('id', shootTextId).eq('shoot_id', bundle.shoot.id))
}

/** Take text off a draft shoot (the Library keeps it). */
export async function removeShootText(db: Db, bundle: LoadedShoot, shootTextId: string) {
  requireDraft(bundle, 'its text')
  check(await db.from('shoot_texts').delete().eq('id', shootTextId).eq('shoot_id', bundle.shoot.id))
}

/** Change which channel's videos a shoot's text is for (null: every channel). */
export async function setShootTextChannel(db: Db, bundle: LoadedShoot, shootTextId: string, channelId: string | null) {
  requireDraft(bundle, 'its text')
  check(await db.from('shoot_texts').update({ cast_channel_id: channelId }).eq('id', shootTextId).eq('shoot_id', bundle.shoot.id))
}

/** Leave some of a format's songs out of this draft shoot (the rest rotate through its videos). */
export async function setShootTextFormatSongs(db: Db, bundle: LoadedShoot, formatId: string, skippedTrackIds: string[]) {
  requireDraft(bundle, 'its songs')
  check(await db.from('shoot_text_formats').update({ skipped_track_ids: [...new Set(skippedTrackIds)] }).eq('shoot_id', bundle.shoot.id).eq('text_format_id', formatId))
}

/** Text's lines as one string, for a list. */
export const linesPreview = (lines: unknown) => parseTextLines(lines).map(line => line.text).join(' / ')
