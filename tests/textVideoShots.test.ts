import { describe, expect, it } from 'vitest'
import type { ShootBundle } from '../shared/utils/shootsheet'
import { brollChannelIds, brollFolder, brollReasonsFor, brollShortfalls, brollWanted, clipSpotInfo, isTextShot } from '../shared/utils/shootsheet'
import { hasTextVideos, textBlockers } from '../shared/utils/textVideos'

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
    expect(brollReasonsFor({ treatments: [], text: { formats: [{ id: 'tf1', code: 'TF01', name: 'Pan', description: null, shots: [], tracks: [], all_tracks: [] }], texts: [] } })).toEqual(['text videos'])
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
    expect(warnings[0]).toContain('problem has 0 of')
  })
  it('are named by format and position on the checklist', () => {
    expect(clipSpotInfo(bundle, 'broll:s1:c1:0')?.label).toBe('TF01 shot 2 "Slow pan" · Well by Mak')
  })
})

describe('planning a shoot with text videos', () => {
  const songs = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `m${i}`, title: 'Song', path: '_music/a.mp3', duration: 30 }))
  const format = (tracks: number, id = 'tf1', code = 'TF01') => ({ id, code, name: 'Pan', description: null, shots: [], tracks: songs(tracks), all_tracks: songs(Math.max(tracks, 1)) })
  const text = (format_id: string | null) => ({ id: 't1', code: 'T01', source: 'text' as const, template_id: 'x', format_id, lines: [{ text: 'Hi' }], cast_channel_id: null })
  it('needs text and a song for every format, or no formats at all', () => {
    expect(textBlockers(undefined)).toEqual([])
    expect(textBlockers({ formats: [], texts: [] })).toEqual([])
    expect(textBlockers({ formats: [format(1)], texts: [] })).toEqual(['Pick or write text for TF01 (Text videos → Formats)'])
    expect(textBlockers({ formats: [format(0)], texts: [text('tf1')] })).toEqual(['Give TF01 at least one song (Text videos → Formats)'])
    expect(textBlockers({ formats: [format(2)], texts: [text('tf1')] })).toEqual([])
    expect(hasTextVideos({ formats: [format(2)], texts: [text('tf1')] })).toBe(true)
  })
  it('plays a text only over its own format, and text from before over every format', () => {
    const two = [format(1), format(1, 'tf2', 'TF02')]
    expect(textBlockers({ formats: two, texts: [text('tf1')] })).toEqual(['Pick or write text for TF02 (Text videos → Formats)'])
    expect(textBlockers({ formats: two, texts: [text(null)] })).toEqual([])
  })
})
