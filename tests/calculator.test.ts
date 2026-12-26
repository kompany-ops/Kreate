import { describe, expect, it } from 'vitest'
import type { CalcInput, CalcItem } from '../shared/utils/calculator'
import { DEFAULT_CALC_SETTINGS, calculate, monthsOfSupply } from '../shared/utils/calculator'

const people = ['joe', 'sam', 'alex'].map(id => ({ id, name: id }))
const channels = ['nix', 'whiskey', 'both'].map(id => ({ id, name: id }))

/** One person's items for one channel: hooks, VOs and CTAs, each filmed for that channel. */
function itemsFor(personId: string, channelId: string, counts: { hooks: number, bodies: number, ctas: number }, shared = false): CalcItem[] {
  // a shared recording (the script doesn't name the dog) has the same key on every channel
  const key = (kind: string, n: number) => shared ? `${personId}|${kind}${n}` : `${personId}|${channelId}|${kind}${n}`
  return [
    ...Array.from({ length: counts.hooks }, (_, n) => ({ personId, channelId, kind: 'hook' as const, recordingKey: key('H', n) })),
    ...Array.from({ length: counts.bodies }, (_, n) => ({ personId, channelId, kind: 'body' as const, recordingKey: key('V', n) })),
    ...Array.from({ length: counts.ctas }, (_, n) => ({ personId, channelId, kind: 'cta' as const, ctaMode: n % 2 ? 'vo' : 'sync', recordingKey: key('C', n) }))
  ]
}

const base = (items: CalcItem[], overrides: Partial<CalcInput> = {}): CalcInput => ({
  people, channels, items, submissionRate: 0.05, settings: DEFAULT_CALC_SETTINGS, ...overrides
})

describe('calculate: recipes under the batching rules', () => {
  // Joe is on Nix and Whiskey, Sam on Nix, Alex on Both: 10 hooks, 4 VOs, 3 CTAs each per channel
  const counts = { hooks: 10, bodies: 4, ctas: 3 }
  const items = [
    ...itemsFor('joe', 'nix', counts),
    ...itemsFor('joe', 'whiskey', counts),
    ...itemsFor('sam', 'nix', counts),
    ...itemsFor('alex', 'both', counts)
  ]

  it('counts hook × VO × CTA per person per channel, the same person throughout', () => {
    const result = calculate(base(items))
    // Nix: Joe 120 + Sam 120; Whiskey: Joe 120; Both: Alex 120
    expect(result.perChannel.map(channel => channel.recipes)).toEqual([240, 120, 120])
    expect(result.totals.recipes).toBe(480)
    expect(result.perPerson.map(person => person.recipes)).toEqual([240, 120, 120])
    expect(result.warnings).toEqual([])
  })

  it('batches the shoot\'s percentage of the valid recipes', () => {
    const result = calculate(base(items))
    expect(result.totals.submissions).toBe(24)
    expect(calculate(base(items, { submissionRate: 0.15 })).totals.submissions).toBe(72)
  })

  it('counts concepts as hook × VO pairs per person per channel', () => {
    expect(calculate(base(items)).perChannel[0]!.concepts).toBe(2 * 10 * 4)
  })

  it('never mixes people: a channel needs one person with hooks, VOs and CTAs', () => {
    const result = calculate(base([
      ...itemsFor('joe', 'nix', { hooks: 2, bodies: 1, ctas: 0 }),
      ...itemsFor('sam', 'nix', { hooks: 0, bodies: 1, ctas: 2 })
    ]))
    expect(result.totals.recipes).toBe(0)
    expect(result.warnings).toContain('joe on nix: no CTAs, so their VOs can\'t make recipes')
  })

  it('ignores skipped items', () => {
    const result = calculate(base([
      ...itemsFor('joe', 'nix', { hooks: 2, bodies: 1, ctas: 1 }),
      { personId: 'joe', channelId: 'nix', kind: 'hook', status: 'skipped' }
    ]))
    expect(result.totals.recipes).toBe(2)
    expect(result.totals.clips).toBe(4)
  })
})

describe('calculate: time and recordings', () => {
  it('films a dog-naming script once per channel, a dog-free one once for every channel', () => {
    const perChannel = calculate(base([
      ...itemsFor('joe', 'nix', { hooks: 10, bodies: 0, ctas: 0 }),
      ...itemsFor('joe', 'whiskey', { hooks: 10, bodies: 0, ctas: 0 })
    ]))
    const shared = calculate(base([
      ...itemsFor('joe', 'nix', { hooks: 10, bodies: 0, ctas: 0 }, true),
      ...itemsFor('joe', 'whiskey', { hooks: 10, bodies: 0, ctas: 0 }, true)
    ]))
    // 20 takes vs 10 takes at 4.5 min; both still need a clip in each channel's spot
    expect(perChannel.perPerson[0]!.onCameraMin).toBe(90)
    expect(shared.perPerson[0]!.onCameraMin).toBe(45)
    expect(shared.perPerson[0]!.clips).toBe(20)
  })

  it('estimates time from the per-item settings and sizes the day by the busiest person', () => {
    const result = calculate(base([
      ...itemsFor('joe', 'nix', { hooks: 80, bodies: 10, ctas: 2 }),
      ...itemsFor('sam', 'nix', { hooks: 10, bodies: 0, ctas: 0 })
    ]))
    const joe = result.perPerson[0]!
    // 80 hooks x 4.5 + 1 sync CTA x 3
    expect(joe.onCameraMin).toBe(363)
    // 10 VOs x 9 + 1 VO CTA x 3
    expect(joe.voMin).toBe(93)
    // Joe's 6.05h on camera / 6h a day, rounded up to the half day
    expect(result.totals.shootDays).toBe(1.5)
  })
})

describe('calculate: warnings and b-roll', () => {
  it('doesn\'t ask for hooks on a channel whose VOs are all standalone (they have their own)', () => {
    const result = calculate(base([
      { personId: 'joe', channelId: 'nix', kind: 'body', standalone: true, beats: 3 },
      { personId: 'joe', channelId: 'whiskey', kind: 'body', beats: 3 }
    ], { people: [people[0]!] }))
    expect(result.warnings.filter(warning => warning.includes('has no hooks'))).toEqual(['whiskey has no hooks', 'both has no hooks'])
  })

  it('warns about items off the shoot\'s channels and channels with no hooks', () => {
    const result = calculate(base([
      { personId: 'joe', channelId: 'nix', kind: 'hook' },
      { personId: 'joe', channelId: null, kind: 'hook' }
    ], {
      people: [people[0]!],
      brollShots: [
        { channelId: 'nix' },
        { channelId: 'nix' },
        { channelId: null },
        { channelId: 'both', status: 'skipped' }
      ]
    }))
    expect(result.warnings).toEqual(['joe: 1 item not on one of this shoot\'s channels', 'whiskey has no hooks', 'both has no hooks'])
    // the shared shot is filmed for each of the 3 channels
    expect(result.perChannel.map(channel => channel.brollShots)).toEqual([3, 1, 1])
    expect(result.totals.sharedBrollShots).toBe(1)
    expect(result.totals.brollShots).toBe(5)
  })

  it('counts a feature’s b-roll only on the channels it’s filmed on', () => {
    const result = calculate(base([], {
      people: [people[0]!],
      brollShots: [
        { channelId: null },
        { channelId: null, channels: ['whiskey'] },
        { channelId: null, channels: [] }
      ]
    }))
    expect(result.perChannel.map(channel => channel.brollShots)).toEqual([1, 2, 1])
  })
})

describe('calculate: VOs linked to hooks and CTAs', () => {
  it('counts a linked VO only with its hooks and CTAs, and warns when none of them are on the shoot', () => {
    const hook = (n: number) => ({ personId: 'joe', channelId: 'nix', kind: 'hook' as const, templateId: `h${n}` })
    const cta = (n: number) => ({ personId: 'joe', channelId: 'nix', kind: 'cta' as const, ctaMode: 'sync', templateId: `c${n}` })
    const result = calculate(base([
      hook(1), hook(2), hook(3), cta(1), cta(2),
      // V1: any hook, any CTA (3 × 2); V2: H1 or H2, C2 only (2 × 1); V3: a hook not on the shoot
      { personId: 'joe', channelId: 'nix', kind: 'body', templateId: 'v1', label: 'V01' },
      { personId: 'joe', channelId: 'nix', kind: 'body', templateId: 'v2', label: 'V02', linkedHooks: ['h1', 'h2'], linkedCtas: ['c2'] },
      { personId: 'joe', channelId: 'nix', kind: 'body', templateId: 'v3', label: 'V03', linkedHooks: ['h9'] }
    ], { people: [people[0]!], channels: [channels[0]!] }))
    expect(result.totals.recipes).toBe(6 + 2 + 0)
    expect(result.totals.concepts).toBe(3 + 2 + 0)
    expect(result.warnings).toContain('V03: none of its linked hooks are on this shoot for joe on nix')
  })
})

describe('calculate: variations', () => {
  it('adds mixes of VOs cast on several people (one b-roll selection each: no b-roll variations)', () => {
    const on = (personId: string, kind: 'hook' | 'body' | 'cta', templateId: string) => ({ personId, channelId: 'nix', kind, templateId, ctaMode: kind === 'cta' ? 'sync' : undefined, beats: kind === 'body' ? 3 : undefined })
    const items = [on('joe', 'hook', 'h1'), on('sam', 'hook', 'h2'), on('joe', 'cta', 'c1'), on('sam', 'cta', 'c1'), on('joe', 'body', 'v1'), on('sam', 'body', 'v1')]
    const input = base(items, { people: [people[0]!, { id: 'sam', name: 'sam' }], channels: [channels[0]!] })
    // solo: Joe 1 × 1 × 1, Sam 1 × 1 × 1
    expect(calculate(input).totals.recipes).toBe(2)
    // plus 3 mixes of V1 (2 people, 3 beats: up to 6), each with both hooks and both CTAs
    expect(calculate({ ...input, voVariations: 3 }).totals.recipes).toBe(2 + 3 * 2 * 2)
    expect(calculate({ ...input, voVariations: 99 }).totals.recipes).toBe(2 + 6 * 2 * 2)
  })
})

describe('calculate: standalone VOs and wordings', () => {
  it('counts a standalone VO as whole videos, and adds wording versions', () => {
    const on = (kind: 'hook' | 'body' | 'cta', templateId: string, extra: Partial<CalcItem> = {}) =>
      ({ personId: 'joe', channelId: 'nix', kind, templateId, ctaMode: kind === 'cta' ? 'sync' : undefined, ...extra })
    const input = base([
      on('hook', 'h1'), on('hook', 'h2'), on('cta', 'c1'),
      // modular: 2 hooks × 1 CTA; its wordings combine 4 ways
      on('body', 'v1', { beats: 3, wordingCombos: 4 }),
      // standalone: its own hook and CTA; its wordings combine 2 ways
      on('body', 'v2', { beats: 3, wordingCombos: 2, standalone: true })
    ], { people: [people[0]!], channels: [channels[0]!] })
    expect(calculate(input).totals.recipes).toBe(2 + 1)
    // wording mixes: up to 3 more for v1 (it has 3 others), 1 more for v2
    expect(calculate({ ...input, wordingVariations: 9 }).totals.recipes).toBe(4 * 2 + 2 * 1)
    expect(calculate({ ...input, wordingVariations: 1 }).totals.recipes).toBe(2 * 2 + 2 * 1)
  })
})

describe('calculate: treatments', () => {
  it('adds a version of every recipe a treatment applies to, and says why one doesn\u2019t apply', () => {
    const on = (kind: 'hook' | 'body' | 'cta', templateId: string, extra: Partial<CalcItem> = {}) =>
      ({ personId: 'joe', channelId: 'nix', kind, templateId, ctaMode: kind === 'cta' ? 'sync' : undefined, ...extra })
    const result = calculate(base([on('hook', 'h1'), on('hook', 'h2'), on('cta', 'c1'), on('body', 'v1', { beats: 3, faceBeats: 0 })], {
      people: [people[0]!],
      channels: [channels[0]!],
      treatments: [
        { name: 'Face to camera', kind: 'layout', needs: ['speaker_video'], layout: 'face' },
        { name: 'Over b-roll', kind: 'layout', needs: [], layout: 'broll' },
        { name: 'Search bar', kind: 'overlay', needs: ['text'] },
        { name: 'Offer badge', kind: 'overlay', needs: ['offer'] }
      ]
    }))
    // 2 recipes, plus a face-to-camera and a search-bar version of each
    expect(result.totals.recipes).toBe(2 + 2 + 2)
    expect(result.treatments.map(entry => [entry.name, entry.recipes])).toEqual([['Face to camera', 2], ['Over b-roll', 0], ['Search bar', 2], ['Offer badge', 0]])
    expect(result.treatments[3]!.why).toMatch(/offer/)
  })

  it('counts a combination where every part applies', () => {
    const on = (kind: 'hook' | 'body' | 'cta', templateId: string, extra: Partial<CalcItem> = {}) =>
      ({ personId: 'joe', channelId: 'nix', kind, templateId, ctaMode: kind === 'cta' ? 'sync' : undefined, ...extra })
    const search = { name: 'Search bar', kind: 'overlay', needs: ['text'] }
    const result = calculate(base([on('hook', 'h1'), on('cta', 'c1'), on('body', 'v1', { beats: 3, faceBeats: 0 })], {
      people: [people[0]!],
      channels: [channels[0]!],
      treatments: [
        { name: 'Search, then face', kind: 'layout', needs: ['text', 'speaker_video'], parts: [search, { name: 'Face to camera', kind: 'layout', needs: [], layout: 'face' }] },
        // over b-roll changes nothing on an all-b-roll VO, so the combination doesn't apply
        { name: 'Search, then b-roll', kind: 'layout', needs: ['text'], parts: [search, { name: 'Over b-roll', kind: 'layout', needs: [], layout: 'broll' }] }
      ]
    }))
    expect(result.totals.recipes).toBe(1 + 1)
    expect(result.treatments.map(entry => entry.recipes)).toEqual([1, 0])
  })
})

describe('monthsOfSupply', () => {
  it('divides submissions by the monthly target', () => {
    expect(monthsOfSupply(675, 150)).toBe(4.5)
    expect(monthsOfSupply(675, 0)).toBeNull()
  })
})
