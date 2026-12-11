import { describe, expect, it } from 'vitest'
import type { Manifest } from '../shared/utils/manifest'
import { textSection, textStillAssets } from '../shared/utils/manifest'
import type { PlanText, ShootBundle } from '../shared/utils/shootsheet'
import { textPlan } from '../shared/utils/shootsheet'
import { buildTextRecipes, chooseTextBatch, estimateTextSeconds, estimateTextVideos, nextTextBatchCode, pickTextBatch, screenLines, textBatchCsv, textRecipeElements, textRecipeForFile } from '../shared/utils/textRecipes'
import { elementRecords } from '../shared/utils/batchLoop'

const text: PlanText = {
  formats: [
    { code: 'TF01', name: 'Pan', shots: [{ description: 'pan', kind: 'clip', position: 1 }, { description: 'hero', kind: 'still', position: 2, seconds: 2 }] },
    { code: 'TF02', name: 'One shot', shots: [{ description: 'close', kind: 'clip', position: 1 }] }
  ],
  texts: [
    { code: 'T01', source: 'text', channel: null, lines: { mak: [{ text: 'Stop scrolling', role: 'hook' }, { text: 'Try this' }], jo: [{ text: 'Stop scrolling', role: 'hook' }, { text: 'Try this' }] } },
    { code: 'H01', source: 'hook', channel: 'mak', lines: { mak: [{ text: 'My dog loves it', role: 'hook' }] } }
  ]
}
const clip = (channel: string, section: string, file: string, duration = 3) => ({ kind: 'broll' as const, channel, section, feature: null, file, raw_file: null, duration, shot: null })
const song = (title: string, duration: number) => ({ id: title, title, path: `/UGC/_music/${title}.mp3`, duration })
function manifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    schema_version: 19,
    version: 1,
    generated_at: '2026-12-04T00:00:00Z',
    plan: { shoot: { code: 'S020', broll_variations: 2 }, channels: [{ slug: 'mak' }, { slug: 'jo' }], text } as unknown as Manifest['plan'],
    clips: [
      clip('mak', textSection('TF01', 1), 'mak/b-roll/_text/TF01/1/a.mp4'),
      clip('mak', textSection('TF01', 1), 'mak/b-roll/_text/TF01/1/b.mp4'),
      clip('mak', textSection('TF02', 1), 'mak/b-roll/_text/TF02/1/c.mp4', 10),
      clip('jo', textSection('TF01', 1), 'jo/b-roll/_text/TF01/1/d.mp4'),
      // a structured beat's b-roll never goes in a text video
      clip('mak', 'problem', 'mak/b-roll/problem/x.mp4')
    ],
    text_stills: { mak: { 'TF01:2': ['raw/mak/b-roll/_text/TF01/2/p.jpg'] } },
    text_tracks: { TF01: [song('calm', 30), song('upbeat', 40)], TF02: [song('short', 2), song('long', 60)] },
    ...overrides
  }
}

describe('buildTextRecipes', () => {
  it('makes each text over each format on each channel, with that channel\'s footage and lines', () => {
    const { recipes, missing } = buildTextRecipes(manifest())
    const mak = recipes.filter(recipe => recipe.channel === 'mak')
    // T01 and H01 over TF01 (two clips: two versions) and TF02 (one clip: one version)
    expect(mak.map(recipe => `${recipe.text.code}/${recipe.format.code}`)).toEqual(['T01/TF01', 'T01/TF01', 'T01/TF02', 'H01/TF01', 'H01/TF01', 'H01/TF02'])
    const first = mak[0]!
    expect(first).toMatchObject({ kind: 'text', channel: 'mak', title: 'T01 over TF01', text: { code: 'T01', lines: [{ text: 'Stop scrolling', role: 'hook' }, { text: 'Try this' }] } })
    expect(first.shots).toEqual([
      { path: expect.stringMatching(/^mak\/b-roll\/_text\/TF01\/1\/[ab]\.mp4$/), kind: 'clip' },
      { path: 'raw/mak/b-roll/_text/TF01/2/p.jpg', kind: 'still', seconds: 2 }
    ])
    expect(first.id).toMatch(/^S020_mak_T01_TF01_[0-9a-f]{8}$/)
    // versions use different clips
    expect(new Set(mak.filter(recipe => recipe.text.code === 'T01' && recipe.format.code === 'TF01').map(recipe => recipe.shots[0]!.path)).size).toBe(2)
    // jo has no still for TF01 shot 2, and no TF02 clip: none made there, and it says why
    expect(recipes.filter(recipe => recipe.channel === 'jo')).toEqual([])
    expect(missing).toEqual(expect.arrayContaining(['TF01 on jo: shot 2 has no photo', 'TF02 on jo: shot 1 has no clip']))
  })
  it('rotates through a format\'s songs, skipping ones shorter than the video', () => {
    const { recipes } = buildTextRecipes(manifest())
    const tf01 = recipes.filter(recipe => recipe.format.code === 'TF01').map(recipe => recipe.track)
    expect(tf01).toEqual(['calm', 'upbeat', 'calm', 'upbeat'])
    expect(recipes.filter(recipe => recipe.format.code === 'TF02').every(recipe => recipe.track === 'long')).toBe(true)
  })
  it('never uses the same file twice in a video', () => {
    const shared = manifest({
      plan: { ...manifest().plan, text: { ...text, formats: [{ code: 'TF03', name: 'Twice', shots: [{ description: 'a', kind: 'clip', position: 1 }, { description: 'b', kind: 'clip', position: 2 }] }] } } as unknown as Manifest['plan'],
      clips: [clip('mak', textSection('TF03', 1), 'same.mp4'), clip('mak', textSection('TF03', 2), 'same.mp4')],
      text_tracks: { TF03: [song('calm', 30)] }
    })
    const { recipes, missing } = buildTextRecipes(shared)
    expect(recipes).toEqual([])
    expect(missing).toContain('TF03 on mak: shot 2 has no clip')
  })
  it('makes none before manifest 19 or without text videos', () => {
    expect(buildTextRecipes(manifest({ schema_version: 18 })).recipes).toEqual([])
    expect(buildTextRecipes(manifest({ plan: { shoot: { code: 'S020' }, channels: [] } as unknown as Manifest['plan'] })).recipes).toEqual([])
  })
  it('writes recipes.json without Kreate\'s own notes', () => {
    const recipe = buildTextRecipes(manifest()).recipes[0]!
    expect(textRecipeForFile(recipe)).not.toHaveProperty('source')
    expect(textRecipeForFile(recipe)).not.toHaveProperty('track')
    expect(textRecipeForFile(recipe).music).toEqual({ path: '/UGC/_music/calm.mp3' })
  })
  it('times a video as Klip does: holds, reading time, CTAs, long lines split, frames at 60 fps', () => {
    expect(estimateTextSeconds([{ text: 'one two three', hold: 4 }, { text: 'a' }])).toBe(5.6)
    // 0.6 + 6 × 0.32 + 0.6 for a CTA = 3.12 s: 187 frames
    expect(estimateTextSeconds([{ text: 'one two three four five six', role: 'cta' }])).toBe(187 / 60)
    // a hold of 0 is reading time; 1.005 s rounds to 60 frames
    expect(estimateTextSeconds([{ text: 'a', hold: 0 }, { text: 'b', hold: 1.005 }])).toBeCloseTo(2.6, 5)
    // 59 characters: two screen lines, each timed on its own
    const long = 'this line is much too long to fit on one screen line at all'
    expect(screenLines({ text: long }).map(line => line.text)).toEqual(['this line is much too long to', 'fit on one screen line at all'])
    expect(estimateTextSeconds([{ text: long }])).toBe(340 / 60)
    // a hold is shared out between the pieces
    expect(screenLines({ text: long, hold: 6 }).reduce((sum, line) => sum + line.hold!, 0)).toBeCloseTo(6, 5)
  })
  it('needs a song half a second longer than the video', () => {
    // T01 runs 3.2 s: 3.5 s is too short, 3.8 s will do
    const { recipes, missing } = buildTextRecipes(manifest({ text_tracks: { TF01: [song('calm', 3.5), song('upbeat', 3.8)], TF02: [song('short', 3.6)] } }))
    expect(recipes.filter(recipe => recipe.format.code === 'TF01' && recipe.text.code === 'T01').map(recipe => recipe.track)).toEqual(['upbeat', 'upbeat'])
    expect(missing).toContain('TF02: no song as long as T01 (about 4s)')
  })
  it('makes clips without a still cover the video, swapping a short one for a longer one', () => {
    const build = (clips: ReturnType<typeof clip>[]) => buildTextRecipes(manifest({
      plan: { ...manifest().plan, text: {
        formats: [{ code: 'TF03', name: 'Two', shots: [{ description: 'a', kind: 'clip', position: 1 }, { description: 'b', kind: 'clip', position: 2 }] }],
        texts: [{ code: 'T01', source: 'text', channel: null, lines: { mak: [{ text: 'Stop scrolling', role: 'hook' }, { text: 'Try this' }] } }]
      } } as unknown as Manifest['plan'],
      clips,
      text_tracks: { TF03: [song('calm', 30)] }
    }))
    // 1 s and 1 s don't cover 3.2 s
    const short = build([clip('mak', textSection('TF03', 1), 'a.mp4', 1), clip('mak', textSection('TF03', 2), 'b.mp4', 1)])
    expect(short.recipes).toEqual([])
    expect(short.missing).toContain('TF03 on mak: the clips are too short for T01 (about 4s)')
    // a longer clip for shot 2 is swapped in
    const swapped = build([clip('mak', textSection('TF03', 1), 'a.mp4', 1), clip('mak', textSection('TF03', 2), 'b.mp4', 1), clip('mak', textSection('TF03', 2), 'c.mp4', 5)])
    expect(swapped.recipes.map(recipe => recipe.shots.map(shot => shot.path))).toEqual([['a.mp4', 'c.mp4']])
  })
})

describe('text batches', () => {
  const { recipes } = buildTextRecipes(manifest())
  it('scores a hook used as text as that hook', () => {
    const hook = recipes.find(recipe => recipe.text.code === 'H01')!
    expect(textRecipeElements(hook)[0]).toEqual({ kind: 'hook', key: 'H01' })
    expect(textRecipeElements(recipes[0]!)).toEqual([{ kind: 'text', key: 'T01' }, { kind: 'text_format', key: 'TF01' }, { kind: 'track', key: 'calm.mp3' }])
  })
  it('spreads a batch across text and formats, the same text over different formats included', () => {
    const chosen = chooseTextBatch(recipes, { size: 4 })
    expect(chosen).toHaveLength(4)
    expect(new Set(chosen.map(recipe => `${recipe.text.code}|${recipe.format.code}`)).size).toBe(4)
  })
  it('leaves out recipes with a dropped element, and nothing is batched twice', () => {
    const records = elementRecords([], [{ element_kind: 'hook', element_key: 'H01', dropped: true }])
    const pick = pickTextBatch(recipes, { size: 10, records, exclude: new Set([recipes[0]!.id]) })
    expect(pick.recipes.some(recipe => recipe.text.code === 'H01')).toBe(false)
    expect(pick.recipes.some(recipe => recipe.id === recipes[0]!.id)).toBe(false)
    expect(pick.dropped).toBe(3)
  })
  it('codes text batches TB01, TB02… and lists them for people', () => {
    expect(nextTextBatchCode([])).toBe('TB01')
    expect(nextTextBatchCode(['TB01', 'TB09', 'B12'])).toBe('TB10')
    expect(textBatchCsv(recipes.slice(0, 1)).split('\n')[0]).toBe('recipe,channel,text,format,song,lines,shots')
  })
})

describe('the plan\'s text videos', () => {
  const bundle = {
    shoot: { code: 'S020', shoot_date: null, status: 'draft', broll_variations: 1, submission_rate: 0.1, slot_values: {} },
    brand: { name: 'Well by Mak', slug: 'wellbymak' },
    product: { name: 'Detox', slug: 'detox' },
    channels: [{ id: 'c1', slug: 'mak', name: 'Mak' }, { id: 'c2', slug: 'jo', name: 'Jo' }],
    items: [{ kind: 'hook', code: 'H01', template_id: 'h1', channel_id: 'c1', status: 'planned', script_snapshot: 'Hello  from Mak', script_override: null, alternates: [] }],
    broll: [],
    text: {
      formats: [{ id: 'f1', code: 'TF01', name: 'Pan', description: null, shots: [{ description: 'pan', kind: 'clip' }], tracks: [] }],
      texts: [
        { id: 's1', code: 'T01', source: 'text', template_id: 't1', lines: [{ text: 'Try {{product}}' }], cast_channel_id: null },
        { id: 's2', code: 'H01', source: 'hook', template_id: 'h1', lines: [{ text: 'Hello from Mak', role: 'hook' }], cast_channel_id: 'c1' }
      ]
    }
  } as unknown as ShootBundle
  it('has each text\'s lines on each channel, slots filled, and a hook as it\'s filmed there', () => {
    const plan = textPlan(bundle)!
    expect(plan.formats).toEqual([{ code: 'TF01', name: 'Pan', shots: [{ description: 'pan', kind: 'clip', position: 1 }] }])
    expect(plan.texts[0]).toMatchObject({ code: 'T01', channel: null, lines: { mak: [{ text: 'Try Detox' }], jo: [{ text: 'Try Detox' }] } })
    expect(plan.texts[1]).toEqual({ code: 'H01', source: 'hook', channel: 'mak', lines: { mak: [{ text: 'Hello from Mak', role: 'hook' }] } })
  })
  it('is left out of a shoot without text videos', () => {
    expect(textPlan({ ...bundle, text: { formats: [], texts: [] } })).toBeNull()
  })
})

describe('textStillAssets', () => {
  it('takes each still from its folder and every still shot it was ticked for', () => {
    const bundle = {
      channels: [{ id: 'c1', slug: 'mak' }],
      broll: [
        { id: 's1', text_format_id: 'f1', text_format: { code: 'TF01' }, position: 2, still: true },
        { id: 's2', text_format_id: 'f2', text_format: { code: 'TF02' }, position: 1, still: true }
      ]
    } as unknown as ShootBundle
    const ticks = new Map([['mak/b-roll/_text/TF01/2/p.jpg', [{ shot: 's1', channel: 'c1' }, { shot: 's2', channel: 'c1' }]]])
    expect(textStillAssets(['mak/b-roll/_text/TF01/2/p.jpg', 'mak/b-roll/_text/TF01/2/clip.mp4', 'mak/stills/product/x.jpg'], ticks, bundle)).toEqual({
      mak: { 'TF01:2': ['raw/mak/b-roll/_text/TF01/2/p.jpg'], 'TF02:1': ['raw/mak/b-roll/_text/TF01/2/p.jpg'] }
    })
  })
})

describe('estimateTextVideos', () => {
  const text = (id: string, channel: string | null) => ({ id, code: id, source: 'text' as const, template_id: id, lines: [{ text: 'Hi' }], cast_channel_id: channel })
  const format = (code: string, songs: number) => ({ id: code, code, name: code, description: null, shots: [], tracks: Array.from({ length: songs }, (_, i) => ({ id: `${i}`, title: `${i}`, path: '', duration: 30 })) })
  it('counts each text for a channel over each format with songs, in up to the b-roll variations', () => {
    const estimate = estimateTextVideos({
      shoot: { broll_variations: 2, submission_rate: 0.1 },
      channels: [{ id: 'c1', name: 'Mak' }, { id: 'c2', name: 'Jo' }],
      text: { formats: [format('TF01', 2), format('TF02', 1), format('TF03', 0)], texts: [text('T01', null), text('H01', 'c1')] }
    })
    // Mak: 2 texts × 2 formats with songs × 2 = 8; Jo: 1 × 2 × 2 = 4
    expect(estimate).toEqual({ recipes: 12, perChannel: [{ name: 'Mak', recipes: 8 }, { name: 'Jo', recipes: 4 }], batch: 1 })
  })
  it('is left out without both text and formats', () => {
    expect(estimateTextVideos({ shoot: {}, channels: [], text: { formats: [format('TF01', 1)], texts: [] } })).toBeNull()
  })
})

describe('text in its format (2026-12-09)', () => {
  it('plays a text only over its own format; text from before plays over every format', () => {
    const owned: PlanText = { ...text, texts: [{ ...text.texts[0]!, format: 'TF02' }, text.texts[1]!] }
    const mak = buildTextRecipes(manifest({ plan: { shoot: { code: 'S020', broll_variations: 2 }, channels: [{ slug: 'mak' }, { slug: 'jo' }], text: owned } as unknown as Manifest['plan'] })).recipes
      .filter(recipe => recipe.channel === 'mak')
    expect(mak.map(recipe => `${recipe.text.code}/${recipe.format.code}`)).toEqual(['T01/TF02', 'H01/TF01', 'H01/TF01', 'H01/TF02'])
  })
  it('counts only each format\'s own text in the estimate', () => {
    const format = (code: string) => ({ id: code, code, name: code, description: null, shots: [], tracks: [{ id: 'm', title: 'm', path: '', duration: 30 }], all_tracks: [] })
    const own = (id: string, formatId: string) => ({ id, code: id, source: 'text' as const, template_id: id, format_id: formatId, lines: [{ text: 'Hi' }], cast_channel_id: null })
    const estimate = estimateTextVideos({
      shoot: { broll_variations: 1, submission_rate: 0.1 },
      channels: [{ id: 'c1', name: 'Mak' }],
      text: { formats: [format('TF01'), format('TF02')], texts: [own('T01', 'TF01'), own('T02', 'TF01'), own('T03', 'TF02')] }
    })
    // TF01: 2 texts, TF02: 1 text, not 3 × 2
    expect(estimate?.recipes).toBe(3)
  })
})
