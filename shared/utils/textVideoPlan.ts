// Text videos on a shoot (docs/contract.md §7b): the writes the app and the AI connector share,
// always with the caller's own Supabase client, so RLS and the database's rules apply. A shoot takes
// text formats and text from the Library (or Library hooks used as text) while it's a draft. A text
// format's shots become b-roll shots, one per format shot in order, filmed per channel.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '../types/database.types'
import type { LoadedShoot } from './loadShoot'
import type { TextLine } from './textVideos'
import { cleanTextLines, hookAsLines, nextTextCode, parseTextLines, parseTextShots } from './textVideos'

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

/** Take a text format off a draft shoot; its shots go with it. */
export async function removeShootTextFormat(db: Db, bundle: LoadedShoot, formatId: string) {
  requireDraft(bundle, 'its text video formats')
  check(await db.from('shoot_text_formats').delete().eq('shoot_id', bundle.shoot.id).eq('text_format_id', formatId))
}

/** Add Library text (T##) to a draft shoot, with its lines as they are now. Returns how many were added. */
export async function addShootTexts(db: Db, bundle: LoadedShoot, textIds: string[]): Promise<number> {
  requireDraft(bundle, 'its text')
  const fresh = [...new Set(textIds)].filter(id => !textOf(bundle).texts.some(text => text.source === 'text' && text.template_id === id))
  if (!fresh.length) return 0
  const rows = check(await db.from('text_templates').select('id, code, lines, archived').in('id', fresh)) ?? []
  if (rows.some(row => row.archived)) throw new Error('Archived text can\'t be added to a shoot.')
  if (rows.length < fresh.length) throw new Error('One of those texts isn\'t in this organisation.')
  const order = textOf(bundle).texts.length
  check(await db.from('shoot_texts').insert([...rows].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true })).map((row, index) => ({
    shoot_id: bundle.shoot.id, text_template_id: row.id, code: row.code, lines: row.lines as Json, sort_order: order + index
  }))))
  return fresh.length
}

/** The shoot's hooks that can be used as text: one per Library hook, with its code on the shoot (H01…). */
export function shootHooks(bundle: Pick<LoadedShoot, 'items'>): { template_id: string, code: string, script: string }[] {
  const seen = new Map<string, { template_id: string, code: string, script: string }>()
  for (const item of bundle.items) {
    if (item.kind !== 'hook' || item.status === 'skipped' || seen.has(item.template_id)) continue
    seen.set(item.template_id, { template_id: item.template_id, code: item.code, script: typeof item.script_snapshot === 'string' ? item.script_snapshot : '' })
  }
  return [...seen.values()].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
}

/**
 * Use the shoot's own hooks as text on a draft shoot: each hook's script as one line, with the hook's
 * code (H01…), so a line tested as a talking hook and as text is scored as the same hook. Returns how
 * many were added.
 */
export async function addShootHookTexts(db: Db, bundle: LoadedShoot, hookIds: string[]): Promise<number> {
  requireDraft(bundle, 'its text')
  const hooks = shootHooks(bundle)
  const fresh = [...new Set(hookIds)].filter(id => !textOf(bundle).texts.some(text => text.source === 'hook' && text.template_id === id))
  if (!fresh.length) return 0
  const picked = fresh.map((id) => {
    const hook = hooks.find(entry => entry.template_id === id)
    if (!hook) throw new Error('Only the shoot\'s own hooks can be used as text: add the hook to the shoot first.')
    const lines = hookAsLines(hook.script)
    if (!lines.length) throw new Error(`${hook.code} has no script to show.`)
    return { hook, lines }
  })
  const order = textOf(bundle).texts.length
  check(await db.from('shoot_texts').insert(picked.map(({ hook, lines }, index) => ({
    shoot_id: bundle.shoot.id, hook_template_id: hook.template_id, code: hook.code, lines: lines as unknown as Json, sort_order: order + index
  }))))
  return fresh.length
}

/**
 * Write new text on a draft shoot: it goes into the Library (the next T## code) and onto the shoot,
 * as a hook written on a shoot does. Returns its Library id.
 */
export async function writeShootText(db: Db, bundle: LoadedShoot, lines: Partial<TextLine>[], options: { tags?: string[] } = {}): Promise<string> {
  requireDraft(bundle, 'its text')
  const cleaned = cleanTextLines(lines)
  const codes = (check(await db.from('text_templates').select('code')) ?? []).map(row => row.code)
  const row = check(await db.from('text_templates').insert({
    code: nextTextCode('T', codes),
    lines: cleaned as unknown as Json,
    tags: options.tags ?? []
  }).select('id').single())!
  await addShootTexts(db, bundle, [row.id])
  return row.id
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

/** Text's lines as one string, for a list. */
export const linesPreview = (lines: unknown) => parseTextLines(lines).map(line => line.text).join(' / ')
