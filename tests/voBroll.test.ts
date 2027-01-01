import { describe, expect, it } from 'vitest'
import type { BundleItem, ShootBundle } from '../shared/utils/shootsheet'
import type { BrollClip, BrollTick, Manifest, TakeClip } from '../shared/utils/manifest'
import type { KlipIndex } from '../shared/utils/klip'
import { beatShotRange, brollChannelIds, brollFolder, brollShortfalls, buildShootsheet, voBeatShots } from '../shared/utils/shootsheet'
import { buildManifest } from '../shared/utils/manifest'
import { planHash } from '../shared/utils/klip'
import { buildRecipes } from '../shared/utils/recipes'
import { libraryClipFits } from '../shared/utils/brollLibrary'

// B-roll under the VOs (Joe, 2026-12-18): a shot belongs to a VO's beat (and section), plays in the
// order written, and is filmed on every channel with that VO into b-roll/<VO>/<beat>[-pN]/<NN>.

const format = { code: 'F01', cta_modes: ['sync', 'vo'], beats: ['problem', 'product'] }
function item(id: string, code: string, kind: BundleItem['kind'], channel: string, extra: Partial<BundleItem> = {}): BundleItem {
  return {
    id, code, kind, person_id: 'p1', channel_id: channel,
    script_snapshot: kind === 'body' ? [{ beat: 'problem', script: 'My dog pulled on every walk until I found this' }, { beat: 'product', script: 'Then {{product}}' }] : 'Watch {{dog}} go',
    script_override: null, cta_mode: kind === 'cta' ? 'sync' : null, location: null, status: 'filmed', sort_order: 0,
    template_id: `t-${id}`, hook_type: null, format: kind === 'body' ? format : null, ...extra
  }
}
const shot = (id: string, vo: string, beat: string, position: number, number: number, extra: Partial<ShootBundle['broll'][number]> = {}): ShootBundle['broll'][number] => ({
  id, channel_id: null, format_id: null, body_template_id: `t-${vo}`, beat, part: 1, position, shot_number: number, description: `shot ${id}`, status: 'planned', ...extra
})

/** Joe on Nix and Whiskey: V01 on both channels, V02 on Nix only, each with b-roll under its beats. */
function bundle(broll: ShootBundle['broll'], status = 'filmed'): ShootBundle {
  return {
    shoot: { code: 'S001', shoot_date: '2026-10-20', status, submission_rate: 0.05 },
    brand: { name: 'PawCo', slug: 'pawco' },
    product: { name: 'Calming Chews', slug: 'calming-chews' },
    people: [{ id: 'p1', slug: 'joe', name: 'Joe' }],
    channels: [
      { id: 'c1', name: 'topdognix', slug: 'topdognix', folder_slug: 'nix', dogs: ['nix'], slot_values: { dog: 'my Doberman' } },
      { id: 'c2', name: 'topdogwhiskey', slug: 'topdogwhiskey', folder_slug: 'whiskey', dogs: ['whiskey'], slot_values: { dog: 'my Vizsla' } }
    ],
    items: [
      item('h', 'H01', 'hook', 'c1'), item('c', 'C01', 'cta', 'c1'),
      item('v', 'V01', 'body', 'c1'), { ...item('v', 'V01', 'body', 'c2'), id: 'v-2' },
      item('w', 'V02', 'body', 'c1')
    ],
    broll,
    channelPeople: { c1: ['p1'], c2: ['p1'] },
    treatments: [{ name: 'Over b-roll', kind: 'layout', placement: 'vo', needs: [], component: 'layout', settings: { show: 'broll' } }]
  }
}

describe('a VO shot on the shoot', () => {
  it('is filed under its VO, beat (and section) and its own number, never its place in the order', () => {
    const b = bundle([])
    expect(brollFolder(b, shot('s1', 'v', 'problem', 3, 1), 'c1')).toBe('pawco/calming-chews/shoots/S001/raw/topdognix/b-roll/V01/problem/01')
    expect(brollFolder(b, shot('s2', 'v', 'problem', 1, 12, { part: 2 }), 'c2', 'edited')).toBe('pawco/calming-chews/shoots/S001/edited/topdogwhiskey/b-roll/V01/problem-p2/12')
  })

  it('is filmed on every channel with its VO, and only those', () => {
    const b = bundle([])
    expect(brollChannelIds(b, shot('s1', 'v', 'problem', 1, 1))).toEqual(['c1', 'c2'])
    expect(brollChannelIds(b, shot('s2', 'w', 'problem', 1, 1))).toEqual(['c1'])
  })

  it('plays in its beat\'s order, and is in the plan with its VO, part and place', () => {
    const shots = [shot('a', 'v', 'problem', 2, 1), shot('b', 'v', 'problem', 1, 2), shot('c', 'v', 'product', 1, 1), shot('d', 'v', 'problem', 1, 1, { part: 2 })]
    expect(voBeatShots(shots, 't-v', 'problem').map(entry => entry.id)).toEqual(['b', 'a'])
    expect(voBeatShots(shots, 't-v', 'problem', 2).map(entry => entry.id)).toEqual(['d'])
    const plan = buildShootsheet(bundle(shots))
    expect(plan.broll.find(entry => entry.raw_folder.endsWith('/topdognix/b-roll/V01/problem/02'))).toMatchObject({ vo: 'V01', part: 1, position: 1, general: false, beat: 'problem' })
  })

  it('says how many shots a beat wants for its length (Klip holds a clip 0.8 to 1.6 s)', () => {
    expect(beatShotRange(6)).toEqual({ min: 4, max: 7 })
    expect(beatShotRange(1)).toEqual({ min: 1, max: 1 })
    expect(beatShotRange(0)).toBeNull()
  })

  it('warns about each beat with too few shots for its length, once per VO', () => {
    const warnings = brollShortfalls(bundle([shot('a', 'v', 'problem', 1, 1)], 'draft'), 2.5)
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toMatch(/^V01: .*problem has 1 of the 3\+ it needs; product has 0 of the 1\+ it needs/)
    expect(warnings[1]).toMatch(/^V02: /)
  })
})

describe('the manifest', () => {
  const index = (b: ShootBundle, files: string[]): KlipIndex => ({
    schema_version: 2, klip_version: '0.1.0', plan_hash: planHash(b), shoot: 'S001', updated_at: '', complete: true, takes: [], unknown: [],
    broll: files.map(file => ({ file, raw_file: file.replace('.mp4', '.MOV'), status: 'edited' as const, duration: 2, frames: 120, fps: 60 }))
  })

  it('places a clip by its shot: under its VO, beat section and place, once for each shot filmed together', () => {
    const b = bundle([shot('a', 'v', 'problem', 2, 1, { film_group: 'g' }), shot('b', 'v', 'problem', 1, 2), shot('c', 'w', 'product', 1, 1, { film_group: 'g' })])
    const ticks = new Map<string, BrollTick[]>([['topdognix/b-roll/V01/problem/01/IMG_1.MOV', [{ shot: 'a', channel: 'c1' }, { shot: 'c', channel: 'c1' }]]])
    const manifest = buildManifest(b, index(b, ['topdognix/b-roll/V01/problem/01/IMG_1.mp4', 'topdognix/b-roll/V01/problem/02/IMG_2.mp4', 'topdognix/b-roll/V09/problem/01/IMG_3.mp4']), { version: 1, generatedAt: '', brollShots: ticks })
    const broll = manifest.clips.filter((entry): entry is BrollClip => entry.kind === 'broll')
    expect(broll.map(entry => [entry.file, entry.vo, entry.section, entry.part, entry.position])).toEqual([
      ['topdognix/b-roll/V01/problem/01/IMG_1.mp4', 'V01', 'problem', 1, 2],
      ['topdognix/b-roll/V01/problem/01/IMG_1.mp4', 'V02', 'product', 1, 1],
      // dropped in by hand: the shot its folder names
      ['topdognix/b-roll/V01/problem/02/IMG_2.mp4', 'V01', 'problem', 1, 1]
      // a folder no shot has: left out
    ])
    expect(broll.every(entry => entry.feature === null && entry.channel === 'topdognix')).toBe(true)
  })
})

describe('recipes', () => {
  const take = (kind: TakeClip['kind'], code: string, extra: Partial<TakeClip> = {}): TakeClip => ({
    kind, role: kind === 'vo' ? 'beat' : kind, code, person: 'joe', channel: 'nix', item_id: `nix-joe-${code}`, beat: null, format: 'F01', feature: null,
    mode: kind === 'cta' ? 'vo' : null, hook_type: null, script: '', file: `nix/${kind}/${code}${extra.beat ? `-${extra.beat}` : ''}.mp4`, raw_file: '',
    blocks: { captions: 'x.webm' }, duration: 3, ...extra
  })
  const clip = (vo: string, beat: string, position: number, name: string, duration = 2, part = 1): BrollClip => ({
    kind: 'broll', channel: 'nix', section: beat, feature: null, file: `nix/b-roll/${vo}/${beat}/${String(position).padStart(2, '0')}/${name}.mp4`, raw_file: '', duration, shot: null, vo, part, position
  })
  const manifest = (clips: Manifest['clips']): Manifest => ({ schema_version: 20, version: 1, generated_at: '', plan: { shoot: { code: 'S001' }, formats: [{ code: 'F01', beats: ['problem', 'product'] }] } as Manifest['plan'], clips })

  it('plays each beat\'s own shots in order, one clip each, every shot that fits at the shortest; the CTA has none', () => {
    const recipes = buildRecipes(manifest([
      take('hook', 'H01'), take('vo', 'V01', { beat: 'problem', duration: 3, show: 'broll' }), take('vo', 'V01', { beat: 'product', duration: 1, show: 'broll' }), take('cta', 'C01'),
      // problem: three shots (the second filmed twice), longer than the beat: all three play, cut down
      clip('V01', 'problem', 3, 'c'), clip('V01', 'problem', 1, 'a'), clip('V01', 'problem', 2, 'b1'), clip('V01', 'problem', 2, 'b2'),
      // product, 1 s: one fits at 0.8 s, so the second is dropped
      clip('V01', 'product', 1, 'p1'), clip('V01', 'product', 2, 'p2'),
      // another VO's shots never play here
      clip('V02', 'problem', 1, 'x')
    ]))
    const [recipe] = recipes.filter(entry => !entry.treatment)
    const [problem, product] = recipe!.vo.beats
    expect(problem!.broll.map(file => file.split('/').slice(-2).join('/'))).toEqual([
      '01/a.mp4', expect.stringMatching(/^02\/b[12]\.mp4$/), '03/c.mp4'
    ])
    expect(product!.broll).toEqual(['nix/b-roll/V01/product/01/p1.mp4'])
    expect(recipe!.cta.broll).toEqual([])
    expect(recipe!.cta.speaker_from).toBe(0)
  })

  // S016 (Joe, 2027-01-01): V03's beat had one shot of two, covering under half of it, and lost both
  const beats = (schemaVersion: number, clips: Manifest['clips']) => {
    const [recipe] = buildRecipes({ ...manifest(clips), schema_version: schemaVersion }).filter(entry => !entry.treatment)
    return recipe!.vo.beats.map(beat => ({ broll: beat.broll.map(file => file.split('/').slice(-2).join('/')), speaker_from: beat.speaker_from }))
  }
  const takes = [take('hook', 'H01'), take('vo', 'V01', { beat: 'problem', duration: 8, show: 'broll' }), take('vo', 'V01', { beat: 'product', duration: 4, show: 'broll' }), take('cta', 'C01')]

  it('from manifest 21 plays every shot a beat has, however little of it they cover, then the speaker', () => {
    const clips = [...takes, clip('V01', 'problem', 2, 'b', 2), clip('V01', 'product', 1, 'p', 1)]
    expect(beats(21, clips)).toEqual([
      { broll: ['02/b.mp4'], speaker_from: 2 },
      { broll: ['01/p.mp4'], speaker_from: 1 }
    ])
    // before 21 (Live shoots keep their recipes) a beat covered under half went to the speaker
    expect(beats(20, clips)).toEqual([
      { broll: [], speaker_from: 0 },
      { broll: [], speaker_from: 0 }
    ])
  })

  it('from manifest 21 cuts the shots down to give the speaker 1.5 s, rather than dropping the last', () => {
    // product, 4 s: 3 s of shots leave the speaker 1 s, so it starts at 2.5 s and both shots play
    const clips = [...takes, clip('V01', 'problem', 1, 'a', 3), clip('V01', 'problem', 2, 'b', 3), clip('V01', 'problem', 3, 'c', 3), clip('V01', 'product', 1, 'p1', 1.5), clip('V01', 'product', 2, 'p2', 1.5)]
    expect(beats(21, clips)).toEqual([
      { broll: ['01/a.mp4', '02/b.mp4', '03/c.mp4'], speaker_from: null },
      { broll: ['01/p1.mp4', '02/p2.mp4'], speaker_from: 2.5 }
    ])
    expect(beats(20, clips)[1]).toEqual({ broll: ['01/p1.mp4'], speaker_from: 1.5 })
  })
})

describe('library clips', () => {
  it('go under any VO, never twice under one', () => {
    const under = [{ format_id: null, feature_id: null, body_template_id: 't-v' }]
    expect(libraryClipFits(under, { format_id: null, feature_id: null, body_template_id: 't-w' })).toBe(true)
    expect(libraryClipFits(under, { format_id: null, feature_id: null, body_template_id: 't-v' })).toBe(false)
  })
})
