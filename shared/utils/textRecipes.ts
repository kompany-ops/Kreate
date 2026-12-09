// Text video recipes and their batch loop (docs/contract.md §7b). A text recipe is one text over one
// text format on one channel: the text's lines (as they show on that channel), the format's shots in
// order (each a clip or still that channel filmed, never the same file twice in a video) and one of
// the format's songs, rotating. A text belongs to its format and plays only over it (Joe,
// 2026-12-09); to test the same words over other footage, the text is copied into another format.
// Text videos are batched apart from talking videos (TB01…), so their scores never mix; a hook used
// as text (only on shoots from before) is scored as that hook.
import type { Manifest, TextTrack } from './manifest'
import { textSection } from './manifest'
import type { PlanText } from './shootsheet'
import type { BundleText, TextLine } from './textVideos'
import { textsFor } from './textVideos'
import type { ElementRecord } from './batchLoop'
import { elementState } from './batchLoop'
import { batchSize, hash } from './recipes'

export interface TextRecipeShot {
  /** a clip: relative to edited/ (a library clip: absolute). A still: relative to the shoot folder (raw/…) */
  path: string
  kind: 'clip' | 'still'
  /** this shot's share of the video; otherwise Klip splits the length evenly */
  seconds?: number
}

export interface TextRecipe {
  kind: 'text'
  id: string
  slug: string
  title: string
  /** the channel whose footage it uses */
  channel: string
  text: { id: string, code: string, lines: TextLine[] }
  format: { code: string, name: string }
  shots: TextRecipeShot[]
  music: { path: string, start?: number }
  /** where the text came from: a hook used as text is scored as that hook (not written to recipes.json) */
  source?: 'text' | 'hook'
  /** the song's title, for people (not written to recipes.json) */
  track?: string
}

/** Roughly how long a text video runs: each line's hold, or reading time (about 3 words a second, at least 1.5 s). */
export function estimateTextSeconds(lines: TextLine[]): number {
  return lines.reduce((total, line) => total + (line.hold ?? Math.max(1.5, line.text.split(/\s+/).filter(Boolean).length / 3 + 0.5)), 0)
}

const shortHash = (text: string) => hash(text).toString(16).padStart(8, '0')

/**
 * Every text recipe a Live manifest (19+) can make. For each channel, each text it shows and each
 * format: up to `broll_variations` versions with different footage (the format's shots filled from
 * that channel's clips and stills, least used first, no file twice in a video), each with one of the
 * format's songs long enough for it, rotating. A combination missing footage or a long-enough song
 * isn't made; `missing` says why.
 */
export function buildTextRecipes(manifest: Pick<Manifest, 'schema_version' | 'plan' | 'clips' | 'text_stills' | 'text_tracks'>): { recipes: TextRecipe[], missing: string[] } {
  const plan = (manifest.plan as { text?: PlanText }).text
  if (manifest.schema_version < 19 || !plan) return { recipes: [], missing: [] }
  const shoot = manifest.plan.shoot.code
  const variations = Math.max(1, Number(manifest.plan.shoot.broll_variations) || 1)
  const channels = (manifest.plan.channels as { slug: string, name?: string }[]).map(channel => channel.slug)
  const recipes: TextRecipe[] = []
  const missing = new Set<string>()

  for (const channel of channels) {
    // footage for each format shot on this channel, and how often each file has been used so far
    const used = new Map<string, number>()
    const footage = (formatCode: string, position: number, kind: 'clip' | 'still') => kind === 'still'
      ? [...(manifest.text_stills?.[channel]?.[`${formatCode}:${position}`] ?? [])]
      : [...new Set(manifest.clips.filter(clip => clip.kind === 'broll' && clip.channel === channel && clip.section === textSection(formatCode, position)).map(clip => clip.file))]
    const songTurn = new Map<string, number>()

    for (const text of plan.texts) {
      const lines = text.lines[channel]
      if (!lines?.length || (text.channel && text.channel !== channel)) continue
      const length = estimateTextSeconds(lines)
      for (const format of plan.formats) {
        // a text plays only over its own format (text from before has none: every format)
        if (text.format && text.format !== format.code) continue
        const songs = (manifest.text_tracks?.[format.code] ?? []).filter(track => track.duration >= length)
        if (!songs.length) {
          missing.add(`${format.code}: no song as long as ${text.code} (about ${Math.round(length)}s)`)
          continue
        }
        const seen = new Set<string>()
        for (let version = 0; version < variations; version++) {
          const inVideo = new Set<string>()
          const shots: TextRecipeShot[] = []
          for (const shot of format.shots) {
            const options = footage(format.code, shot.position, shot.kind).filter(path => !inVideo.has(path))
            if (!options.length) break
            // least used first; a stable hash spreads ties across texts and versions
            options.sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0) || hash(`${text.code}|${version}|${a}`) - hash(`${text.code}|${version}|${b}`))
            const path = options[0]!
            inVideo.add(path)
            shots.push({ path, kind: shot.kind, ...(shot.seconds ? { seconds: shot.seconds } : {}) })
          }
          if (shots.length < format.shots.length) {
            if (!version) missing.add(`${format.code} on ${channel}: shot ${shots.length + 1} has no ${format.shots[shots.length]!.kind === 'still' ? 'photo' : 'clip'}`)
            break
          }
          const signature = shots.map(shot => shot.path).join('|')
          // fewer clips than versions: the same footage again isn't another version
          if (seen.has(signature)) break
          seen.add(signature)
          for (const shot of shots) used.set(shot.path, (used.get(shot.path) ?? 0) + 1)
          const turn = songTurn.get(format.code) ?? 0
          songTurn.set(format.code, turn + 1)
          const song: TextTrack = songs[turn % songs.length]!
          const id = `${shoot}_${channel}_${text.code}_${format.code}_${shortHash(`${signature}|${song.path}`)}`
          recipes.push({
            kind: 'text',
            id,
            slug: id.toLowerCase(),
            title: `${text.code} over ${format.code}`,
            channel,
            text: { id: `${shoot}_${text.code}`, code: text.code, lines },
            format: { code: format.code, name: format.name },
            shots,
            music: { path: song.path },
            source: text.source,
            track: song.title
          })
        }
      }
    }
  }
  return { recipes, missing: [...missing] }
}

/** A text recipe as recipes.json has it (contract §7b): without Kreate's own notes. */
export function textRecipeForFile(recipe: TextRecipe) {
  const { source: _source, track: _track, ...file } = recipe
  return file
}

// --- the text batch loop -----------------------------------------------------------------------

/** Text video elements, most important first. Text from a hook is scored as that hook. */
export const TEXT_ELEMENT_KINDS = ['hook', 'text', 'text_format', 'track'] as const
export type TextElementKind = typeof TEXT_ELEMENT_KINDS[number]
export const TEXT_ELEMENT_LABELS: Record<TextElementKind, string> = {
  hook: 'Hooks (as text)', text: 'Text', text_format: 'Formats', track: 'Songs'
}
const WEIGHT: Record<TextElementKind, number> = { hook: 2, text: 2, text_format: 2, track: 1 }

export function textRecipeElements(recipe: TextRecipe): { kind: TextElementKind, key: string }[] {
  return [
    { kind: recipe.source === 'hook' ? 'hook' : 'text', key: recipe.text.code },
    { kind: 'text_format', key: recipe.format.code },
    { kind: 'track', key: recipe.music.path.slice(recipe.music.path.lastIndexOf('/') + 1) }
  ]
}

export function textBatchElements(recipes: TextRecipe[]) {
  const seen = new Map<string, { kind: TextElementKind, key: string }>()
  for (const recipe of recipes) for (const element of textRecipeElements(recipe)) seen.set(`${element.kind}:${element.key}`, element)
  return [...seen.values()].sort((a, b) =>
    TEXT_ELEMENT_KINDS.indexOf(a.kind) - TEXT_ELEMENT_KINDS.indexOf(b.kind) || a.key.localeCompare(b.key, 'en', { numeric: true }))
}

/**
 * Choose a text batch (Best in Show): each channel gets its share (in proportion to its recipes),
 * then the least-used text, format, text + format pair and song first, then `favour`, ties on a
 * stable hash. One text over several formats (only on shoots from before) is spread, not avoided.
 */
export function chooseTextBatch(recipes: TextRecipe[], options: { size: number, favour?: (recipe: TextRecipe) => number, after?: TextRecipe[] }): TextRecipe[] {
  const used = new Map<string, number>()
  const count = (key: string) => used.get(key) ?? 0
  const take = (recipe: TextRecipe) => {
    for (const key of [`text:${recipe.text.code}`, `format:${recipe.format.code}`, `pair:${recipe.text.code}|${recipe.format.code}`, `song:${recipe.music.path}`]) used.set(key, count(key) + 1)
  }
  for (const recipe of options.after ?? []) take(recipe)
  const taken = new Set((options.after ?? []).map(recipe => recipe.id))

  // each channel's share of the batch, by its share of the recipes (largest remainder)
  const byChannel = new Map<string, number>()
  for (const recipe of recipes) byChannel.set(recipe.channel, (byChannel.get(recipe.channel) ?? 0) + 1)
  const size = Math.min(options.size, recipes.filter(recipe => !taken.has(recipe.id)).length)
  const exact = [...byChannel].map(([channel, n]) => ({ channel, share: (n / recipes.length) * size }))
  const quota = new Map(exact.map(entry => [entry.channel, Math.floor(entry.share)]))
  let left = size - [...quota.values()].reduce((sum, n) => sum + n, 0)
  for (const entry of [...exact].sort((a, b) => (b.share % 1) - (a.share % 1) || a.channel.localeCompare(b.channel))) {
    if (left <= 0) break
    quota.set(entry.channel, quota.get(entry.channel)! + 1)
    left--
  }

  const score = (recipe: TextRecipe) => [
    count(`pair:${recipe.text.code}|${recipe.format.code}`),
    count(`text:${recipe.text.code}`) + count(`format:${recipe.format.code}`),
    count(`song:${recipe.music.path}`),
    options.favour?.(recipe) ?? 0,
    hash(recipe.id)
  ]
  const better = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!
    return false
  }
  const chosen: TextRecipe[] = []
  for (;;) {
    let best: TextRecipe | null = null
    let bestScore: number[] = []
    for (const recipe of recipes) {
      if (taken.has(recipe.id) || (quota.get(recipe.channel) ?? 0) <= 0) continue
      const s = score(recipe)
      if (!best || better(s, bestScore)) {
        best = recipe
        bestScore = s
      }
    }
    if (!best) break
    chosen.push(best)
    taken.add(best.id)
    quota.set(best.channel, quota.get(best.channel)! - 1)
    take(best)
  }
  return chosen
}

/**
 * The next text batch, as video's: recipes with a dropped element are left out, the rest spread Best
 * in Show, and where the spread can't choose, the one with the most (weighted) winning elements goes
 * first. Nothing is batched twice.
 */
export function pickTextBatch(recipes: TextRecipe[], options: { size: number, exclude?: Set<string>, records?: Map<string, ElementRecord> }) {
  const records = options.records ?? new Map<string, ElementRecord>()
  const stateOf = (element: { kind: string, key: string }) => elementState(records.get(`${element.kind}:${element.key}`))
  const open = recipes.filter(recipe => !options.exclude?.has(recipe.id))
  const available = open.filter(recipe => !textRecipeElements(recipe).some(element => stateOf(element) === 'dropped'))
  const won = (recipe: TextRecipe) =>
    textRecipeElements(recipe).filter(element => stateOf(element) === 'winner').reduce((sum, element) => sum + WEIGHT[element.kind], 0)
  return { recipes: chooseTextBatch(available, { size: options.size, favour: recipe => -won(recipe) }), dropped: open.length - available.length }
}

/** TB01, TB02…: the next text batch code. */
export function nextTextBatchCode(existing: string[]) {
  const n = Math.max(0, ...existing.map(code => Number(code.match(/^TB(\d+)$/)?.[1] ?? 0))) + 1
  return `TB${String(n).padStart(2, '0')}`
}

/** A text batch as it's written: grouped by channel, in pick order within each. */
export function textBatchOrder(chosen: TextRecipe[]) {
  const channels = [...new Set(chosen.map(recipe => recipe.channel))].sort((a, b) => a.localeCompare(b))
  return channels.flatMap(channel => chosen.filter(recipe => recipe.channel === channel))
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
/** One row per text recipe in a batch, for people. */
export function textBatchCsv(recipes: TextRecipe[]) {
  const rows: unknown[][] = [['recipe', 'channel', 'text', 'format', 'song', 'lines', 'shots']]
  for (const recipe of recipes) {
    rows.push([recipe.id, recipe.channel, recipe.text.code, recipe.format.code, recipe.track ?? recipe.music.path, recipe.text.lines.map(line => line.text).join(' / '), recipe.shots.map(shot => shot.path).join(' ')])
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\n')
}

/** The Klip version that renders text recipes (contract v8): older builds would fail on them. */
export const TEXT_KLIP_VERSION = 8

/**
 * The planner's estimate of a shoot's text videos (spec §9 Calculator): per channel, each format
 * with songs times its text for that channel, in up to the shoot's b-roll variations. The most it can make: once
 * filmed, a format with fewer clips than variations makes fewer versions, and a song shorter than a
 * text leaves it out.
 */
export function estimateTextVideos(bundle: {
  shoot: { broll_variations?: number | null, submission_rate?: number | string | null }
  channels: { id: string, name: string }[]
  text?: BundleText
}): { recipes: number, perChannel: { name: string, recipes: number }[], batch: number } | null {
  const text = bundle.text
  if (!text?.formats.some(format => textsFor(text, format.id).length)) return null
  const variations = Math.max(1, Number(bundle.shoot.broll_variations) || 1)
  const formats = text.formats.filter(format => format.tracks.length)
  const perChannel = bundle.channels.map(channel => ({
    name: channel.name,
    recipes: formats.reduce((sum, format) => sum + textsFor(text, format.id).filter(entry => !entry.cast_channel_id || entry.cast_channel_id === channel.id).length, 0) * variations
  }))
  const recipes = perChannel.reduce((sum, channel) => sum + channel.recipes, 0)
  return { recipes, perChannel, batch: batchSize(recipes, Number(bundle.shoot.submission_rate) || 0) }
}
