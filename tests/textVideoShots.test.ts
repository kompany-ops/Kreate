import { describe, expect, it } from 'vitest'
import type { ShootBundle } from '../shared/utils/shootsheet'
import { brollChannelIds, brollFolder, brollReasonsFor, brollShortfalls, brollWanted, clipSpotInfo, isTextShot } from '../shared/utils/shootsheet'
import { shootHooks } from '../shared/utils/textVideoPlan'
import { hasTextVideos, hookAsLines, textBlockers } from '../shared/utils/textVideos'

// Text videos on a shoot (docs/contract.md §7b): a text format's shots are b-roll shots, filmed on
// every channel into their own folder, never under a VO.
const channels = [{ id: 'c1', slug: 'wellbymak', name: 'Well by Mak' }, { id: 'c2', slug: 'macro', name: 'Macro' }]
const textShot = { id: 's1', channel_id: null, format_id: null, beat: 'text', description: 'Slow pan', status: 'planned', feature: null, text_format_id: 'tf1', text_format: { code: 'TF01', name: 'Pan' }, position: 2, still: false }
const bundle = {
  shoot: { code: 'S020', shoot_date: null, status: 'draft', broll_variations: 1, submission_rate: 0.1 },
  brand: { name: 'Well by Mak', slug: 'wellbymak' },
  product: { name: 'Detox', slug: 'detox' },
  people: [],
  channels,
  items: [],
  broll: [textShot]
} as unknown as ShootBundle

describe('text format shots', () => {
  it('file under b-roll/_text/<format>/<position>, apart from every beat folder', () => {
    expect(brollFolder(bundle, textShot, 'c2')).toBe('wellbymak/detox/shoots/S020/raw/macro/b-roll/_text/TF01/2')
    expect(brollFolder(bundle, textShot, 'c1', 'edited')).toBe('wellbymak/detox/shoots/S020/edited/wellbymak/b-roll/_text/TF01/2')
  })
  it('are filmed on every channel, with no VO needed', () => {
    expect(brollChannelIds({ channels, items: [] }, textShot)).toEqual(['c1', 'c2'])
  })
  it('are always filmed; a structured format\'s b-roll only when a treatment plays it', () => {
    expect(isTextShot(textShot)).toBe(true)
    expect(brollWanted({ treatments: [] }, textShot)).toBe(true)
    expect(brollWanted({ treatments: [] }, { text_format_id: null })).toBe(false)
    expect(brollReasonsFor({ treatments: [] })).toEqual([])
    expect(brollReasonsFor({ treatments: [], text: { formats: [{ id: 'tf1', code: 'TF01', name: 'Pan', description: null, shots: [], tracks: [] }], texts: [] } })).toEqual(['text videos'])
  })
  it('never count as b-roll under a VO', () => {
    const vo = {
      kind: 'body', status: 'planned', code: 'V01', channel_id: 'c1', feature_slug: null, script_override: null,
      format: { kind: 'modular', beats: ['problem'], beat_display: {} },
      script_snapshot: [{ beat: 'problem', script: Array.from({ length: 20 }, () => 'word').join(' ') }]
    }
    const overBroll = [{ name: 'Over b-roll', kind: 'layout', placement: 'vo', needs: [], component: 'layout', settings: { show: 'broll' } }]
    const many = Array.from({ length: 10 }, () => textShot)
    const warnings = brollShortfalls({ ...bundle, items: [vo], broll: many, treatments: overBroll } as unknown as Parameters<typeof brollShortfalls>[0], 2.5)
    expect(warnings[0]).toContain('0 shots')
  })
  it('are named by format and position on the checklist', () => {
    expect(clipSpotInfo(bundle, 'broll:s1:c1:0')?.label).toBe('TF01 shot 2 "Slow pan" · Well by Mak')
  })
})

describe('hooks as text', () => {
  it('lists the shoot\'s hooks once each, with their code', () => {
    const hook = (code: string, template_id: string, status = 'planned') => ({ kind: 'hook', code, template_id, status, script_snapshot: `Line ${code}` })
    const items = [hook('H02', 'b'), hook('H01', 'a'), hook('H01', 'a'), hook('H03', 'c', 'skipped'), { kind: 'body', code: 'V01', template_id: 'v', status: 'planned', script_snapshot: [] }]
    expect(shootHooks({ items } as never)).toEqual([
      { template_id: 'a', code: 'H01', script: 'Line H01' },
      { template_id: 'b', code: 'H02', script: 'Line H02' }
    ])
  })
  it('makes a hook\'s script one hook line', () => {
    expect(hookAsLines('  Stop   scrolling ')).toEqual([{ text: 'Stop scrolling', role: 'hook' }])
    expect(hookAsLines(' ')).toEqual([])
  })
})

describe('planning a shoot with text videos', () => {
  const format = (tracks: number) => ({ id: 'tf1', code: 'TF01', name: 'Pan', description: null, shots: [], tracks: Array.from({ length: tracks }, (_, i) => ({ id: `m${i}`, title: 'Song', path: '_music/a.mp3', duration: 30 })) })
  const text = { id: 't1', code: 'T01', source: 'text' as const, template_id: 'x', lines: [{ text: 'Hi' }], cast_channel_id: null }
  it('needs text and a format with songs, or neither', () => {
    expect(textBlockers(undefined)).toEqual([])
    expect(textBlockers({ formats: [], texts: [] })).toEqual([])
    expect(textBlockers({ formats: [format(1)], texts: [] })).toEqual(['Add text for your text videos (Text videos → Text)'])
    expect(textBlockers({ formats: [], texts: [text] })).toEqual(['Add a text video format for your text (Text videos → Formats)'])
    expect(textBlockers({ formats: [format(0)], texts: [text] })).toEqual(['Give TF01 some songs (Library → Text videos → Formats)'])
    expect(textBlockers({ formats: [format(2)], texts: [text] })).toEqual([])
    expect(hasTextVideos({ formats: [format(2)], texts: [text] })).toBe(true)
  })
})
