// Slot templating (spec §5). Pure: shared by the editor previews, the shoot builder and the exports.

/** Filled from the product. Each org adds its own channel slots (filled per channel) and custom ones (per shoot). */
export const BUILT_IN_SLOTS = ['brand', 'product'] as const

const SLOT_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

export type SlotContext = Record<string, string | null | undefined>

export type Segment
  = | { type: 'text', text: string }
    | { type: 'slot', name: string, raw: string, value: string | null }

/** Another way to say a beat: recorded as its own take, and combined into extra versions (wording mixes). */
export interface BeatAlternate {
  script: string
  /** a standalone format's hook beat: this wording's hook type */
  hook_type?: string | null
}

/**
 * A further section of a beat (Joe, 2026-12-17): more to say than one take holds, so the beat goes
 * on in another take, played straight after. Each section has its own wordings.
 */
export interface BeatPart {
  script: string
  /** other wordings of this section, each filmed as its own take */
  alternates?: BeatAlternate[]
}

export interface Beat {
  beat: string
  /** the first wording (of the first section) */
  script: string
  /** a standalone format's hook beat: the first wording's hook type */
  hook_type?: string | null
  /** other wordings of the beat (of its first section), each filmed as its own take */
  alternates?: BeatAlternate[]
  /** the beat's further sections, in order (section 2, 3…): each its own take, played after the one before */
  parts?: BeatPart[]
}

/** One section of a beat: section 1 is the beat itself, then each of its parts. */
export interface BeatSection {
  beat: string
  /** 1 = the beat itself, then 2, 3… */
  part: number
  script: string
  hook_type?: string | null
  alternates?: BeatAlternate[]
}

/** A beat's sections, in order: the beat itself, then its parts. */
export function beatSections(beat: Beat): BeatSection[] {
  return [
    { beat: beat.beat, part: 1, script: beat.script, ...(beat.hook_type ? { hook_type: beat.hook_type } : {}), ...(beat.alternates?.length ? { alternates: beat.alternates } : {}) },
    ...(beat.parts ?? []).map((part, index) => ({ beat: beat.beat, part: index + 2, script: part.script, ...(part.alternates?.length ? { alternates: part.alternates } : {}) }))
  ]
}

/** One section of a beat by number (1 = the beat itself); undefined when it has no such section. */
export const beatSection = (beat: Beat, part = 1): BeatSection | undefined => beatSections(beat)[part - 1]

/** Every section of every beat, in order. */
export const allSections = (beats: Beat[]): BeatSection[] => beats.flatMap(beatSections)

/** How many versions a VO's wordings make: every section's wordings multiplied together. */
export const wordingCombinations = (beats: Beat[]): number =>
  allSections(beats).reduce((product, section) => product * Math.max(1, beatWordings(section).length), 1)

/** One wording of a beat: option 1 is `script`, then each alternate in order. */
export interface BeatWording {
  option: number
  script: string
  hook_type: string | null
}

/** Every wording of a beat (or of one of its sections), in order (option 1 first). */
export function beatWordings(beat: Pick<Beat, 'script' | 'hook_type' | 'alternates'>): BeatWording[] {
  return [
    { option: 1, script: beat.script, hook_type: beat.hook_type ?? null },
    ...(beat.alternates ?? []).map((alternate, index) => ({ option: index + 2, script: alternate.script, hook_type: alternate.hook_type ?? null }))
  ]
}

/**
 * A take of a VO: one wording of one section of one beat. The first wording of the first section is
 * just the beat's name (so takes, files and recipe IDs from before alternates don't change); a later
 * section adds `#<part>`, an alternate `~<option>`: `problem`, `problem~2`, `problem#2`, `problem#2~2`.
 */
export const takeKey = (beat: string, option = 1, part = 1) => `${beat}${part > 1 ? `#${part}` : ''}${option > 1 ? `~${option}` : ''}`
export function parseTakeKey(key: string): { beat: string, option: number, part: number } {
  const match = key.match(/^(.*?)(?:#(\d+))?(?:~(\d+))?$/)!
  return { beat: match[1]!, option: match[3] ? Number(match[3]) : 1, part: match[2] ? Number(match[2]) : 1 }
}

/** The wording a VO take records: its beat's section's wording, by take key (undefined: no such take). */
export function takeWording(beats: Beat[] | null | undefined, key: string): BeatWording | undefined {
  const take = parseTakeKey(key)
  const beat = (beats ?? []).find(entry => entry.beat === take.beat)
  const section = beat ? beatSection(beat, take.part) : undefined
  return section ? beatWordings(section)[take.option - 1] : undefined
}

/** Slot names used in a script: lowercased, unique, in order of first appearance. */
export function extractSlots(text: string): string[] {
  const names: string[] = []
  for (const match of text.matchAll(SLOT_PATTERN)) {
    const name = match[1]!.toLowerCase()
    if (!names.includes(name)) names.push(name)
  }
  return names
}

/**
 * Values available to a script. `brand` and `product` come from the product, channel slots from
 * the channel, everything else from the shoot's slot_values. Built-ins win, then channel slots.
 */
export function buildSlotContext(source: {
  brand?: string | null
  product?: string | null
  /** the channel's value for each channel slot (null: not filled in) */
  channelValues?: Record<string, string | null | undefined>
  slotValues?: unknown
}): SlotContext {
  const context: SlotContext = {}
  if (source.slotValues && typeof source.slotValues === 'object' && !Array.isArray(source.slotValues)) {
    for (const [key, value] of Object.entries(source.slotValues)) {
      if (typeof value === 'string' || typeof value === 'number') context[key.toLowerCase()] = String(value)
    }
  }
  for (const [key, value] of Object.entries(source.channelValues ?? {})) context[key.toLowerCase()] = value
  context.brand = source.brand
  context.product = source.product
  return context
}

function lookup(context: SlotContext, name: string): string | null {
  const value = context[name]
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** Split a script into plain text and slots, with each slot's value (null when unfilled). */
export function renderSegments(text: string, context: SlotContext = {}): Segment[] {
  const segments: Segment[] = []
  let cursor = 0
  for (const match of text.matchAll(SLOT_PATTERN)) {
    if (match.index > cursor) segments.push({ type: 'text', text: text.slice(cursor, match.index) })
    const name = match[1]!.toLowerCase()
    segments.push({ type: 'slot', name, raw: match[0], value: lookup(context, name) })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) segments.push({ type: 'text', text: text.slice(cursor) })
  return segments
}

/** Fill a script. Unfilled slots are left in place as `{{name}}` and reported. */
export function renderScript(text: string, context: SlotContext = {}): { text: string, unfilled: string[] } {
  const unfilled: string[] = []
  const rendered = renderSegments(text, context).map((segment) => {
    if (segment.type === 'text') return segment.text
    if (segment.value !== null) return segment.value
    if (!unfilled.includes(segment.name)) unfilled.push(segment.name)
    return `{{${segment.name}}}`
  })
  return { text: rendered.join(''), unfilled }
}

export function renderBeats(beats: Beat[], context: SlotContext = {}): { beats: Beat[], unfilled: string[] } {
  const unfilled: string[] = []
  const render = (text: string) => {
    const result = renderScript(text, context)
    for (const name of result.unfilled) if (!unfilled.includes(name)) unfilled.push(name)
    return result.text
  }
  const renderAlternates = (alternates: BeatAlternate[] | undefined) =>
    alternates?.length ? { alternates: alternates.map(alternate => ({ ...alternate, script: render(alternate.script) })) } : {}
  const rendered = beats.map(beat => ({
    ...beat,
    script: render(beat.script),
    ...renderAlternates(beat.alternates),
    ...(beat.parts?.length ? { parts: beat.parts.map(part => ({ ...part, script: render(part.script), ...renderAlternates(part.alternates) })) } : {})
  }))
  return { beats: rendered, unfilled }
}

function parseAlternates(value: unknown): BeatAlternate[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((alternate): alternate is Record<string, unknown> => !!alternate && typeof alternate === 'object')
    .map(alternate => ({
      script: String(alternate.script ?? ''),
      ...(typeof alternate.hook_type === 'string' && alternate.hook_type ? { hook_type: alternate.hook_type } : {})
    }))
}

/** Read a `beats` jsonb value defensively. */
export function parseBeats(value: unknown): Beat[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    .map((entry) => {
      const beat: Beat = { beat: String(entry.beat ?? ''), script: String(entry.script ?? '') }
      if (typeof entry.hook_type === 'string' && entry.hook_type) beat.hook_type = entry.hook_type
      const alternates = parseAlternates(entry.alternates)
      if (alternates.length) beat.alternates = alternates
      const parts = Array.isArray(entry.parts)
        ? entry.parts
            .filter((part): part is Record<string, unknown> => !!part && typeof part === 'object')
            .map((part) => {
              const partAlternates = parseAlternates(part.alternates)
              return { script: String(part.script ?? ''), ...(partAlternates.length ? { alternates: partAlternates } : {}) }
            })
        : []
      if (parts.length) beat.parts = parts
      return beat
    })
}

/** One beat per format beat, in the format's order, keeping anything already written for it. */
export function alignBeats(formatBeats: string[], beats: Beat[]): Beat[] {
  return formatBeats.map(name => ({ ...(beats.find(b => b.beat === name) ?? { script: '' }), beat: name }))
}

/** Beat names must match the format's beats exactly, in order. */
export function beatsMatchFormat(formatBeats: string[], beats: Beat[]): boolean {
  return beats.length === formatBeats.length && beats.every((beat, index) => beat.beat === formatBeats[index])
}

/** `[problem] … [product] … [result] …` */
export function joinBeats(beats: Beat[]): string {
  return beats.map(beat => `[${beat.beat}] ${beatSections(beat).map(section => section.script).join(' ')}`).join(' ')
}

/** A VO's whole script, first wordings, every section in order: what its length is worked out from. */
export const firstWordingsScript = (beats: Beat[]): string => allSections(beats).map(section => section.script).join(' ')

/** The channel slots a script uses: a line that uses one is filmed once per channel. */
export function channelSlotsIn(text: string, channelSlots: readonly string[]): string[] {
  return extractSlots(text).filter(name => channelSlots.includes(name))
}

/** The channel slots any wording of a VO uses. */
export function channelSlotsInBeats(beats: Beat[], channelSlots: readonly string[]): string[] {
  return [...new Set(allSections(beats).flatMap(section => beatWordings(section).flatMap(wording => channelSlotsIn(wording.script, channelSlots))))]
}

/** Typical speaking pace: about 150 words a minute. Configurable in Settings → Defaults. */
export const DEFAULT_WORDS_PER_SECOND = 2.5

/** Words in a script. A `{{slot}}` counts as one word. */
export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

/** Seconds to read a script aloud at a pace, rounded up. */
export function estimateSeconds(text: string, wordsPerSecond = DEFAULT_WORDS_PER_SECOND): number {
  const words = countWords(text)
  return words && wordsPerSecond > 0 ? Math.ceil(words / wordsPerSecond) : 0
}

/** lowercase kebab-case, safe for folder names */
export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}
