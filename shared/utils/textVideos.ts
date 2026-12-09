// Text videos (docs/contract.md §7b): lines of on-screen text over an ordered list of shots, with
// music. No talent, no voiceover. Everything about one lives in its format (Joe, 2026-12-09): a text
// format (text_formats) holds its shots, the text suggested for it (text_templates.text_format_id)
// and the songs that suit it (text_format_tracks). A text plays only over its own format.
// Pure helpers shared by the Library, the shoot planner, recipes and the AI connector.

export const TEXT_ROLES = ['hook', 'body', 'cta'] as const
export type TextRole = typeof TEXT_ROLES[number]

export interface TextLine {
  text: string
  role?: TextRole
  /** whole words or phrases in this line, emphasised wherever they appear */
  emphasis?: string[]
  /** seconds on screen; otherwise Klip times it from reading speed */
  hold?: number
}

export const TEXT_SHOT_KINDS = ['clip', 'still'] as const
export type TextShotKind = typeof TEXT_SHOT_KINDS[number]

export interface TextShot {
  description: string
  kind: TextShotKind
  /** this shot's share of the video; otherwise the length is split evenly */
  seconds?: number
}

export const MAX_TEXT_LINES = 20
export const MAX_TEXT_SHOTS = 20

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const positive = (value: unknown, max: number) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max

/** A stored lines value as lines, dropping anything malformed (never throws). */
export function parseTextLines(value: unknown): TextLine[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): TextLine[] => {
    if (!isObject(entry) || typeof entry.text !== 'string' || !entry.text.trim()) return []
    const line: TextLine = { text: entry.text }
    if (TEXT_ROLES.includes(entry.role as TextRole)) line.role = entry.role as TextRole
    if (Array.isArray(entry.emphasis)) {
      const words = entry.emphasis.filter((word): word is string => typeof word === 'string' && !!word.trim())
      if (words.length) line.emphasis = words
    }
    if (positive(entry.hold, 60)) line.hold = entry.hold as number
    return [line]
  })
}

/**
 * Lines as they're saved: trimmed, blank lines dropped, emphasis kept only where it appears in its
 * line. Throws a message for the person when there's nothing left or too much.
 */
export function cleanTextLines(lines: readonly Partial<TextLine>[]): TextLine[] {
  const cleaned = lines.flatMap((entry): TextLine[] => {
    const text = (entry.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) return []
    const line: TextLine = { text }
    if (entry.role && TEXT_ROLES.includes(entry.role)) line.role = entry.role
    const emphasis = [...new Set((entry.emphasis ?? []).map(word => word.trim()).filter(word => word && emphasisMatches(text, word)))]
    if (emphasis.length) line.emphasis = emphasis
    if (entry.hold !== undefined && entry.hold !== null && String(entry.hold) !== '') {
      if (!positive(Number(entry.hold), 60)) throw new Error('A line\'s hold is seconds between 0 and 60.')
      line.hold = Number(entry.hold)
    }
    return [line]
  })
  if (!cleaned.length) throw new Error('Write at least one line.')
  if (cleaned.length > MAX_TEXT_LINES) throw new Error(`At most ${MAX_TEXT_LINES} lines.`)
  return cleaned
}

/** Whether a word or phrase appears in a line as whole words, ignoring case (as Klip matches it). */
export function emphasisMatches(line: string, phrase: string): boolean {
  const escaped = phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  if (!escaped) return false
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu').test(line)
}

/** A text's lines as one string, for lists and search. */
export const textPreview = (lines: readonly TextLine[]) => lines.map(line => line.text).join(' / ')

/** A stored shots value as shots, dropping anything malformed (never throws). */
export function parseTextShots(value: unknown): TextShot[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): TextShot[] => {
    if (!isObject(entry) || typeof entry.description !== 'string' || !entry.description.trim()) return []
    const shot: TextShot = { description: entry.description, kind: entry.kind === 'still' ? 'still' : 'clip' }
    if (positive(entry.seconds, 60)) shot.seconds = entry.seconds as number
    return [shot]
  })
}

/** Shots as they're saved: trimmed, blank ones dropped. Throws a message for the person. */
export function cleanTextShots(shots: readonly Partial<TextShot>[]): TextShot[] {
  const cleaned = shots.flatMap((entry): TextShot[] => {
    const description = (entry.description ?? '').trim()
    if (!description) return []
    const shot: TextShot = { description, kind: entry.kind === 'still' ? 'still' : 'clip' }
    if (entry.seconds !== undefined && entry.seconds !== null && String(entry.seconds) !== '') {
      if (!positive(Number(entry.seconds), 60)) throw new Error('A shot\'s seconds are between 0 and 60.')
      shot.seconds = Number(entry.seconds)
    }
    return [shot]
  })
  if (!cleaned.length) throw new Error('Describe at least one shot.')
  if (cleaned.length > MAX_TEXT_SHOTS) throw new Error(`At most ${MAX_TEXT_SHOTS} shots.`)
  return cleaned
}

/** The next free code with a prefix: T01, T02… or TF01, TF02… */
export function nextTextCode(prefix: 'T' | 'TF', codes: readonly string[]): string {
  const pattern = new RegExp(`^${prefix}(\\d+)$`)
  const highest = Math.max(0, ...codes.map(code => Number(code.match(pattern)?.[1] ?? 0)))
  return `${prefix}${String(highest + 1).padStart(2, '0')}`
}

// --- music ------------------------------------------------------------------------------------

/** Where tracks live in Dropbox, relative to the UGC root. */
export const MUSIC_FOLDER = '_music'

export const MUSIC_LICENCES = {
  cc0: { label: 'CC0 (public domain)', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  pdm: { label: 'Public domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
  licensed: { label: 'Licensed', url: null }
} as const
export type MusicLicence = keyof typeof MUSIC_LICENCES

/** Only these Openverse licences allow paid ads with no attribution. */
export const OPENVERSE_LICENCES = ['cc0', 'pdm'] as const
/** Shorter than this, a track can't carry a text video. */
export const MIN_TRACK_SECONDS = 10

export interface OpenverseTrack {
  id: string
  title: string
  artist: string | null
  /** the audio file */
  url: string
  /** the page it came from (the licence proof) */
  source_url: string
  licence: 'cc0' | 'pdm'
  licence_url: string
  duration: number
  filetype: string | null
  provider: string | null
}

/**
 * Openverse's audio search results (api.openverse.org/v1/audio/) as tracks Kreate can import: only
 * CC0 or public domain, with a file and a page, at least MIN_TRACK_SECONDS long. Openverse gives
 * durations in milliseconds.
 */
export function openverseTracks(body: unknown): OpenverseTrack[] {
  const results = isObject(body) && Array.isArray(body.results) ? body.results : []
  return results.flatMap((entry): OpenverseTrack[] => {
    if (!isObject(entry) || entry.mature === true) return []
    const licence = String(entry.license ?? '').toLowerCase()
    if (!(OPENVERSE_LICENCES as readonly string[]).includes(licence)) return []
    const url = typeof entry.url === 'string' ? entry.url : ''
    const page = typeof entry.foreign_landing_url === 'string' ? entry.foreign_landing_url : ''
    const duration = typeof entry.duration === 'number' ? entry.duration / 1000 : 0
    if (!/^https:\/\//.test(url) || !/^https?:\/\//.test(page) || duration < MIN_TRACK_SECONDS) return []
    return [{
      id: String(entry.id ?? url),
      title: (typeof entry.title === 'string' && entry.title.trim()) || 'Untitled',
      artist: typeof entry.creator === 'string' && entry.creator.trim() ? entry.creator.trim() : null,
      url,
      source_url: page,
      licence: licence as 'cc0' | 'pdm',
      licence_url: typeof entry.license_url === 'string' && entry.license_url ? entry.license_url : MUSIC_LICENCES[licence as 'cc0' | 'pdm'].url,
      duration: Math.round(duration * 10) / 10,
      filetype: typeof entry.filetype === 'string' ? entry.filetype : null,
      provider: typeof entry.provider === 'string' ? entry.provider : null
    }]
  })
}

/** A file name for a track in the music folder: its title, slugged, plus a short id and the extension. */
export function musicFileName(title: string, id: string, extension: string): string {
  const slug = title.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'track'
  const short = id.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase()
  return `${slug}${short ? `-${short}` : ''}.${extension.replace(/^\./, '').toLowerCase() || 'mp3'}`
}

/** "1:05" from seconds. */
export function trackLength(seconds: number): string {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

// --- on a shoot -------------------------------------------------------------------------------

export interface BundleTrack { id: string, title: string, path: string, duration: number }

/** A text format on a shoot: its shots as they were when added, and the format's songs now. */
export interface BundleTextFormat {
  id: string
  code: string
  name: string
  description: string | null
  shots: TextShot[]
  /** the songs this shoot uses: the format's, less the ones it leaves out */
  tracks: BundleTrack[]
  /** every song the format has, used or not */
  all_tracks: BundleTrack[]
}

/**
 * Text on a shoot: a Library text (T##) under one of the shoot's formats. Text from before formats
 * held their text has no format and plays over every format on the shoot; some of it is a Library
 * hook used as text (H##, scored as that hook), which can't be added any more.
 */
export interface BundleShootText {
  id: string
  code: string
  source: 'text' | 'hook'
  /** the Library text's or hook's id */
  template_id: string
  /** the shoot's text format it plays over; null: text from before, over every format */
  format_id: string | null
  lines: TextLine[]
  /** only for this channel's videos; null = every channel */
  cast_channel_id: string | null
}

export interface BundleText {
  formats: BundleTextFormat[]
  texts: BundleShootText[]
}

/** The shoot's text that plays over a format: its own, and any from before (over every format). */
export const textsFor = (text: BundleText, formatId: string) => text.texts.filter(entry => !entry.format_id || entry.format_id === formatId)

/** What stops a draft with text videos being planned: a format with no text, or no songs. */
export function textBlockers(text: BundleText | undefined): string[] {
  if (!text?.formats.length) return []
  const list: string[] = []
  const wordless = text.formats.filter(format => !textsFor(text, format.id).length)
  if (wordless.length) list.push(`Pick or write text for ${wordless.map(format => format.code).join(', ')} (Text videos → Formats)`)
  const silent = text.formats.filter(format => !format.tracks.length)
  if (silent.length) list.push(`Give ${silent.map(format => format.code).join(', ')} at least one song (Text videos → Formats)`)
  return list
}

/** Whether a shoot makes text videos. */
export const hasTextVideos = (text: BundleText | undefined) => !!text?.formats.some(format => textsFor(text, format.id).length)
