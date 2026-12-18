import { describe, expect, it } from 'vitest'
import type { BrollClip, Manifest, TakeClip } from '../shared/utils/manifest'
import type { Recipe } from '../shared/utils/recipes'
import { elementId, elementRecords, elementState, pickBatch, recipeElements } from '../shared/utils/batchLoop'
import { FACE_TO_CAMERA_TREATMENT, RECIPES_SCHEMA_VERSION, recipesFileVersion, SPEAKER_STRETCH_SECONDS, recipesForFile, batchCsv, batchOrder, batchSize, beatMixes, brollRepeats, recipeBroll, buildRecipes, byChannel, channelQuotas, chooseBatch, footageKey, nextBatchCode, pickCombos, renderFolder, wordingMixesAvailable } from '../shared/utils/recipes'

/** every block and text Klip could make for a take, so any treatment has what it needs */
const everything = (file: string) => ({
  blocks: { captions: file.replace('.mp4', '.captions.webm'), 'cutout': file.replace('.mp4', '.cutout.webm'), 'captions-retro': file.replace('.mp4', '.captions-retro.webm') },
  text: { search_query: 'why is my dog so anxious', placed_text: { text: 'Calm in 20 minutes', x: 0.5, y: 0.3 } }
})
const take = (kind: TakeClip['kind'], code: string, person: string, channel: string, extra: Partial<TakeClip> = {}): TakeClip => {
  const file = extra.file ?? `${channel}/${kind}/${person}/${code}.mp4`
  return {
    kind, role: kind === 'vo' ? 'beat' : kind, code, person, channel, item_id: `${channel}-${person}-${code}`, beat: null, format: null, feature: null, mode: kind === 'cta' ? 'sync' : null,
    hook_type: null, script: '', file, raw_file: '', ...(file ? everything(file) : { blocks: null }), duration: 3, ...extra
  }
}
const vo = (code: string, person: string, channel: string, beats: [string, number][], format = 'F01') =>
  beats.map(([beat, duration]) => take('vo', code, person, channel, { beat, duration, format, file: `${channel}/vo/${person}/${beat}/${code}.mp4` }))
const clip = (channel: string, section: string, name: string, duration: number, feature: string | null = null): BrollClip => ({
  kind: 'broll', channel, section, feature, file: `${channel}/b-roll/${section}/${feature ? `${feature}/` : ''}${name}.mp4`, raw_file: '', duration, shot: null
})

function manifest(clips: Manifest['clips']): Manifest {
  return { schema_version: 2, version: 1, generated_at: '', plan: { shoot: { code: 'S001' } } as Manifest['plan'], clips }
}

const nixBroll = [
  clip('nix', 'problem', 'p1', 2), clip('nix', 'problem', 'p2', 2), clip('nix', 'problem', 'p3', 2),
  clip('nix', 'product', 'pr1', 2), clip('nix', 'product', 'pr2', 2),
  clip('nix', 'general', 'g1', 3)
]

describe('buildRecipes', () => {
  it('pairs one person\'s hook, VO and CTA on one channel, never across people or channels', () => {
    const recipes = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'), take('hook', 'H01', 'sam', 'nix'), take('hook', 'H01', 'joe', 'whiskey'),
      ...vo('V01', 'joe', 'nix', [['problem', 3], ['product', 2]]),
      take('cta', 'C01', 'joe', 'nix'),
      ...nixBroll
    ]))
    // Sam has no VO or CTA, and Joe's Whiskey hook has no Whiskey VO
    expect(recipes).toHaveLength(1)
    expect(recipes[0]!.id).toMatch(/^S001_nix_joe_H01_V01_C01_[0-9a-f]{8}$/)
  })

  it('covers each beat by length from its own clips, fresh clips before any repeat', () => {
    const [recipe] = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 5], ['product', 3]]),
      take('cta', 'C01', 'joe', 'nix'),
      ...nixBroll
    ]))
    const [problem, product] = recipe!.vo.beats
    // 5s of problem: three 2s clips from problem/
    expect(problem!.broll).toHaveLength(3)
    expect(problem!.broll.every(file => file.includes('/problem/'))).toBe(true)
    // 3s of product: both 2s clips from product/
    expect([...product!.broll].sort()).toEqual(['nix/b-roll/product/pr1.mp4', 'nix/b-roll/product/pr2.mp4'])
    const all = recipe!.vo.beats.flatMap(beat => beat.broll)
    expect(new Set(all).size).toBe(all.length)
  })

  it('plays a beat’s further sections in order, each its own entry over the beat’s b-roll, none repeated', () => {
    const sections = [
      take('vo', 'V01', 'joe', 'nix', { beat: 'problem', duration: 2, parts: 2, file: 'nix/vo/joe/problem/V01.mp4' }),
      take('vo', 'V01', 'joe', 'nix', { beat: 'problem', part: 2, parts: 2, duration: 2, file: 'nix/vo/joe/problem/V01-p2.mp4' }),
      ...vo('V01', 'joe', 'nix', [['product', 2]])
    ]
    const [recipe] = buildRecipes(manifest([take('hook', 'H01', 'joe', 'nix'), ...sections, take('cta', 'C01', 'joe', 'nix'), ...nixBroll]))
    expect(recipe!.vo.beats.map(beat => `${beat.beat}/${beat.part}/${beat.vo}`)).toEqual([
      'problem/1/nix/vo/joe/problem/V01.mp4', 'problem/2/nix/vo/joe/problem/V01-p2.mp4', 'product/1/nix/vo/joe/product/V01.mp4'
    ])
    const [first, second] = recipe!.vo.beats
    expect([...first!.broll, ...second!.broll].every(file => file.startsWith('nix/b-roll/problem/'))).toBe(true)
    const all = recipeBroll(recipe!)
    expect(new Set(all).size).toBe(all.length)
    // a beat missing one of its sections makes no recipe
    expect(buildRecipes(manifest([take('hook', 'H01', 'joe', 'nix'), sections[0]!, sections[2]!, take('cta', 'C01', 'joe', 'nix'), ...nixBroll]))).toEqual([])
    // recipes.json is version 8 only with sections, so an older Klip keeps rendering other shoots
    expect(recipesFileVersion([recipe!])).toBe(8)
    const [plain] = buildRecipes(manifest([take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 2]]), take('cta', 'C01', 'joe', 'nix'), ...nixBroll]))
    expect(plain!.vo.beats[0]!.part).toBe(1)
    expect(recipesFileVersion([plain!])).toBe(7)
  })

  it('tops a beat up with general product shots only when its own clips run short', () => {
    const [recipe] = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 7]]),
      take('cta', 'C01', 'joe', 'nix'),
      ...nixBroll
    ]))
    expect(recipe!.vo.beats[0]!.broll.at(-1)).toBe('nix/b-roll/general/g1.mp4')
  })

  it('never tops a beat up with product shots from manifest 18: b-roll is only ever under a format beat', () => {
    const m = manifest([
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 7]]),
      take('cta', 'C01', 'joe', 'nix'),
      ...nixBroll
    ])
    m.schema_version = 18
    const [recipe] = buildRecipes(m)
    expect(recipeBroll(recipe!)).not.toContain('nix/b-roll/general/g1.mp4')
    // nor another beat's clips: only the problem beat's own (and the speaker never just flashes up)
    expect(recipe!.vo.beats[0]!.broll.every(file => file.startsWith('nix/b-roll/problem/'))).toBe(true)
  })

  it('never shows the speaker for a split second at the end of a part (manifest 18): drops clips, or plays the speaker throughout', () => {
    const build = (length: number, durations: number[]) => {
      const m = manifest([
        take('hook', 'H01', 'joe', 'nix'),
        ...vo('V01', 'joe', 'nix', [['problem', length]]),
        take('cta', 'C01', 'joe', 'nix'),
        ...durations.map((duration, i) => clip('nix', 'problem', `p${i + 1}`, duration))
      ])
      m.schema_version = 18
      return buildRecipes(m)[0]!.vo.beats[0]!
    }
    // 2 + 2 + 2.2 = 6.2s of a 7s beat would leave the speaker 0.8s: one clip goes
    const beat = build(7, [2, 2, 2.2])
    expect(beat.broll).toHaveLength(2)
    expect(7 - beat.speaker_from!).toBeGreaterThanOrEqual(SPEAKER_STRETCH_SECONDS)
    // never a held last frame: 0.2s short goes to the speaker too, for 1.5s or more
    const nearly = build(6.4, [2, 2, 2.2])
    expect(nearly.speaker_from).not.toBeNull()
    expect(6.4 - nearly.speaker_from!).toBeGreaterThanOrEqual(SPEAKER_STRETCH_SECONDS)
    // b-roll covering the part to the end is left alone
    expect(build(6, [2, 2, 2.2]).speaker_from).toBeNull()
    // 1.2s of a 2.2s beat: dropping it leaves no b-roll, so the speaker plays the whole beat
    expect(build(2.2, [1.2])).toMatchObject({ broll: [], speaker_from: 0 })
  })

  it('never plays a clip twice in a video: when the clips run out, the speaker takes over', () => {
    const [recipe] = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 9], ['product', 3]]),
      take('cta', 'C01', 'joe', 'nix'),
      clip('nix', 'problem', 'p1', 2), clip('nix', 'problem', 'p2', 2), clip('nix', 'general', 'g1', 3)
    ]))
    const [problem, product] = recipe!.vo.beats
    // the beat's own clips, then the product shot, each once; the speaker from 7s to the end
    expect(problem!.broll).toHaveLength(3)
    expect(problem!.broll[2]).toBe('nix/b-roll/general/g1.mp4')
    expect(problem!.speaker_from).toBe(7)
    // nothing left for the next beat: the speaker throughout
    expect(product!.broll).toEqual([])
    expect(product!.speaker_from).toBe(0)
    const all = recipeBroll(recipe!)
    expect(new Set(all).size).toBe(all.length)
  })

  it('never plays one piece of footage twice in a video, whatever its files are called (S009)', () => {
    // the same video added to three clip slots, kept by Dropbox as IMG_5067, IMG_5067 (1), IMG_5067 (2),
    // and in another beat's folder too: one piece of footage, played once; the speaker takes over after
    const m = manifest([
      take('hook', 'H01', 'jess', 'arlo'),
      ...vo('V05', 'jess', 'arlo', [['product', 9], ['result', 4]]),
      take('cta', 'C03', 'jess', 'arlo'),
      clip('arlo', 'product', 'IMG_5067', 2.267), clip('arlo', 'product', 'IMG_5067 (1)', 2.1), clip('arlo', 'product', 'IMG_5067 (2)', 2.267),
      clip('arlo', 'product', 'IMG_5070', 3.567), clip('arlo', 'result', 'IMG_5070 (1)', 3.567), clip('arlo', 'result', 'IMG_5168', 1.417)
    ])
    m.schema_version = 18
    const [recipe] = buildRecipes(m)
    const all = recipeBroll(recipe!)
    expect(new Set(all.map(footageKey)).size).toBe(all.length)
    expect(all.filter(file => footageKey(file) === 'img_5067')).toHaveLength(1)
    // product had 5.8s of different footage for 9s: the speaker shows for the rest
    expect(recipe!.vo.beats[0]!.speaker_from).not.toBeNull()
  })

  it('knows footage by its camera name, not its file name', () => {
    expect(footageKey('arlo/b-roll/product/IMG_5067 (3).mp4')).toBe('img_5067')
    expect(footageKey('_b-roll/edited/arlo/S008_IMG_5067.mp4')).toBe('img_5067')
    expect(footageKey('_b-roll/edited/arlo/S008_result_IMG_1446.mp4')).toBe('img_1446')
    expect(footageKey('_b-roll/raw/any/UP251207_PXL_20251207_101500.mov')).toBe('pxl_20251207_101500')
    expect(footageKey('nix/b-roll/problem/scratching.mp4')).toBe('scratching')
    expect(footageKey('nix/b-roll/problem/IMG_1.mp4')).not.toBe(footageKey('nix/b-roll/problem/IMG_12.mp4'))
  })

  it('shows the speaker throughout a beat its clips cover less than half of, and holds the last frame over a tiny gap', () => {
    const recipeFor = (seconds: number) => buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', seconds]]),
      take('cta', 'C01', 'joe', 'nix'),
      clip('nix', 'problem', 'p1', 2), clip('nix', 'problem', 'p2', 2), clip('nix', 'problem', 'p3', 2)
    ]))[0]!.vo.beats[0]!
    expect(recipeFor(13)).toMatchObject({ broll: [], speaker_from: 0 })
    expect(recipeFor(6.3).broll).toHaveLength(3)
    expect(recipeFor(6.3).speaker_from).toBeNull()
    expect(recipeFor(5).speaker_from).toBeNull()
  })

  it('says how the b-roll of a batch repeats', () => {
    const recipes = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'), take('hook', 'H02', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 3]]),
      take('cta', 'C01', 'joe', 'nix'),
      clip('nix', 'problem', 'p1', 2), clip('nix', 'problem', 'p2', 2)
    ]))
    const repeats = brollRepeats(recipes)
    expect(repeats.videos).toBe(recipes.length)
    expect(repeats.speaker).toBe(0)
    expect(repeats.clips).toBe(2)
    expect(repeats.most).toBeGreaterThan(1)
    expect(brollRepeats([])).toEqual({ videos: 0, clips: 0, speaker: 0, shared: 0, most: 0 })
  })

  it('never cuts to the speaker on a take sent as sound only', () => {
    const [recipe] = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 9]]).map(t => ({ ...t, audio_only: true as const })),
      take('cta', 'C01', 'joe', 'nix'),
      clip('nix', 'problem', 'p1', 2), clip('nix', 'problem', 'p2', 2)
    ]))
    expect(recipe!.vo.beats[0]).toMatchObject({ speaker_from: null })
    expect(recipe!.vo.beats[0]!.broll).toHaveLength(2)
  })

  it('keeps a recipe its b-roll can only part cover, with the speaker for the rest', () => {
    const recipes = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 3.5]]), take('cta', 'C01', 'joe', 'nix'),
      clip('nix', 'problem', 'p1', 2)
    ]))
    expect(recipes).toHaveLength(1)
    expect(recipes[0]!.vo.beats[0]).toMatchObject({ broll: ['nix/b-roll/problem/p1.mp4'], speaker_from: 2 })
  })

  it('uses feature b-roll only under VOs about that feature, and generic b-roll under any', () => {
    const feature = (name: string, slug: string) => clip('nix', 'problem', name, 2, slug)
    const recipes = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 6]]).map(t => ({ ...t, feature: 'joints' })),
      ...vo('V02', 'joe', 'nix', [['problem', 6]]).map(t => ({ ...t, feature: 'coat' })),
      take('cta', 'C01', 'joe', 'nix'),
      clip('nix', 'problem', 'any1', 2), clip('nix', 'problem', 'any2', 2),
      feature('j1', 'joints'), feature('c1', 'coat')
    ]))
    const brollOf = (code: string) => recipes.find(recipe => recipe.vo.code === code)!.vo.beats[0]!.broll
    expect(brollOf('V01')).not.toContain('nix/b-roll/problem/coat/c1.mp4')
    expect(brollOf('V02')).not.toContain('nix/b-roll/problem/joints/j1.mp4')
    expect(brollOf('V01')).toContain('nix/b-roll/problem/joints/j1.mp4')
    expect(brollOf('V02')).toContain('nix/b-roll/problem/coat/c1.mp4')
  })

  it('pairs a VO linked to hooks / CTAs only with those, while they still go with other VOs', () => {
    const recipes = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'), take('hook', 'H02', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 2]]).map(t => ({ ...t, hooks: ['H02'], ctas: ['C01'] })),
      ...vo('V02', 'joe', 'nix', [['problem', 2]]),
      take('cta', 'C01', 'joe', 'nix'), take('cta', 'C02', 'joe', 'nix'),
      ...nixBroll
    ]))
    const pairs = (code: string) => recipes.filter(recipe => recipe.vo.code === code).map(recipe => `${recipe.hook.code} ${recipe.cta.code}`).sort()
    expect(pairs('V01')).toEqual(['H02 C01'])
    expect(pairs('V02')).toEqual(['H01 C01', 'H01 C02', 'H02 C01', 'H02 C02'])
    // linked to a hook that isn't on the shoot: no recipes
    expect(buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 2]]).map(t => ({ ...t, hooks: [] })), take('cta', 'C01', 'joe', 'nix'), ...nixBroll
    ]))).toEqual([])
  })

  it('lays product shots under a VO CTA', () => {
    const [recipe] = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 2]]),
      take('cta', 'C01', 'joe', 'nix', { mode: 'vo', duration: 2 }), ...nixBroll
    ]))
    expect(recipe!.cta.broll).toEqual(['nix/b-roll/general/g1.mp4'])
  })

  it('leaves out a VO missing one of its format\'s beats (a manifest marked ready anyway)', () => {
    const m = manifest([
      take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 2]]), take('cta', 'C01', 'joe', 'nix'), ...nixBroll
    ])
    m.plan = { ...m.plan, formats: [{ code: 'F01', cta_modes: [], beats: ['problem', 'product'] }] }
    expect(buildRecipes(m)).toEqual([])
  })

  it('gives the same recipe the same id every time', () => {
    const clips = [take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 3]]), take('cta', 'C01', 'joe', 'nix'), ...nixBroll]
    expect(buildRecipes(manifest(clips))[0]!.id).toBe(buildRecipes(manifest([...clips].reverse()))[0]!.id)
  })

  it('lists recipes grouped by channel, then by id', () => {
    const recipes = buildRecipes(manifest([
      ...['whiskey', 'nix'].flatMap(channel => [
        take('hook', 'H02', 'joe', channel), take('hook', 'H01', 'joe', channel),
        ...vo('V01', 'joe', channel, [['problem', 2]]), take('cta', 'C01', 'joe', channel),
        ...nixBroll.map(c => ({ ...c, channel, file: c.file.replace('nix/', `${channel}/`) }))
      ])
    ]))
    expect(recipes.map(recipe => `${recipe.channel} ${recipe.hook.code}`)).toEqual(['nix H01', 'nix H02', 'whiskey H01', 'whiskey H02'])
    // by the channel field itself, not the id prefix
    const fake = (id: string, channel: string) => ({ id, channel }) as Recipe
    expect([fake('a', 'whiskey'), fake('z', 'nix'), fake('b', 'nix')].sort(byChannel).map(recipe => recipe.id)).toEqual(['b', 'z', 'a'])
  })
})

describe('variations', () => {
  const withVariations = (clips: Manifest['clips'], broll_variations: number, vo_variations = 0) => {
    const m = manifest(clips)
    m.plan = { ...m.plan, shoot: { ...m.plan.shoot, broll_variations, vo_variations } }
    return m
  }

  it('gives each hook + VO + CTA one b-roll selection, whatever an older manifest\u2019s broll_variations says', () => {
    const clips = [take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 3]]), take('cta', 'C01', 'joe', 'nix'), ...nixBroll]
    const [single] = buildRecipes(manifest(clips))
    const recipes = buildRecipes(withVariations(clips, 3))
    expect(recipes.map(recipe => recipe.id)).toEqual([single!.id])
  })

  it('stops at as many different selections as the b-roll allows', () => {
    const clips = [take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 1]]), take('cta', 'C01', 'joe', 'nix'), clip('nix', 'problem', 'only', 2)]
    expect(buildRecipes(withVariations(clips, 5))).toHaveLength(1)
  })

  it('mixes the beats of a VO cast on several people, with anyone\u2019s hook and CTA on the channel', () => {
    const clips = [
      take('hook', 'H01', 'joe', 'nix'), take('cta', 'C01', 'sam', 'nix'),
      ...vo('V01', 'joe', 'nix', [['problem', 2], ['product', 2]]),
      ...vo('V01', 'sam', 'nix', [['problem', 2], ['product', 2]]),
      ...nixBroll
    ]
    // without mixing: Joe has no CTA and Sam no hook, so nothing
    expect(buildRecipes(withVariations(clips, 1, 0))).toEqual([])
    const recipes = buildRecipes(withVariations(clips, 1, 2))
    expect(recipes).toHaveLength(2)
    for (const recipe of recipes) {
      expect(recipe.mixed).toBe(true)
      expect(recipe.person).toBe('joe+sam')
      expect(recipe.id).toMatch(/^S001_nix_mix_joe-H01_V01-(joe\.sam|sam\.joe)_sam-C01_[0-9a-f]{8}$/)
      expect(new Set(recipe.vo.beats.map(beat => beat.person)).size).toBe(2)
      expect(recipe.vo.item_ids).toHaveLength(2)
    }
  })

  it('picks mixes that never come from one person, up to the number asked for', () => {
    const mixes = beatMixes(['joe', 'sam'], 3, 10, 'seed')
    expect(mixes).toHaveLength(6)
    expect(mixes.every(mix => new Set(mix).size > 1)).toBe(true)
    expect(beatMixes(['joe', 'sam'], 3, 2, 'seed')).toEqual(mixes.slice(0, 2))
    expect(beatMixes(['joe'], 3, 2, 'seed')).toEqual([])
  })
})

describe('wordings and standalone VOs', () => {
  const withShoot = (clips: Manifest['clips'], shoot: Record<string, number>) => {
    const m = manifest(clips)
    m.plan = { ...m.plan, shoot: { ...m.plan.shoot, ...shoot } }
    return m
  }
  /** one wording of a VO beat */
  const wording = (code: string, person: string, beat: string, option: number, extra: Partial<TakeClip> = {}) =>
    take('vo', code, person, 'nix', { beat, option, duration: 2, file: `nix/vo/${person}/${beat}/${code}${option > 1 ? `-${option}` : ''}.mp4`, ...extra })

  it('makes extra versions from alternate wordings, up to wording_variations, keeping the first wordings\u2019 id', () => {
    const clips = [
      take('hook', 'H01', 'joe', 'nix'), take('cta', 'C01', 'joe', 'nix'),
      wording('V01', 'joe', 'problem', 1), wording('V01', 'joe', 'problem', 2), wording('V01', 'joe', 'problem', 3),
      ...nixBroll
    ]
    const [base] = buildRecipes(manifest(clips.filter(clip => clip.kind === 'broll' || (clip as TakeClip).option !== 2 && (clip as TakeClip).option !== 3)))
    // no wording mixes asked for: just the first wordings
    expect(buildRecipes(withShoot(clips, { wording_variations: 0 })).map(recipe => recipe.id)).toEqual([base!.id])
    const recipes = buildRecipes(withShoot(clips, { wording_variations: 5 }))
    expect(recipes).toHaveLength(3)
    expect(recipes.map(recipe => recipe.id)).toContain(base!.id)
    expect(recipes.map(recipe => recipe.vo.beats[0]!.option).sort()).toEqual([1, 2, 3])
    expect(recipes.find(recipe => recipe.vo.beats[0]!.option === 2)!.id).toMatch(/^S001_nix_joe_H01_V01\.2_C01_/)
    expect(pickCombos([3, 1], 1, 'seed')).toHaveLength(1)
    expect(pickCombos([1, 1], 4, 'seed')).toEqual([])
  })

  it('makes a standalone VO its own whole video: its hook and CTA beats, never a Library hook or CTA', () => {
    const standalone = { standalone: true, format: 'F13' }
    const recipes = buildRecipes(withShoot([
      take('hook', 'H01', 'joe', 'nix'), take('cta', 'C01', 'joe', 'nix'),
      wording('V02', 'joe', 'hook', 1, { ...standalone, show: 'face', hook_type: 'Confession' }),
      wording('V02', 'joe', 'hook', 2, { ...standalone, show: 'face', hook_type: 'Curiosity' }),
      wording('V02', 'joe', 'problem', 1, { ...standalone, show: 'broll' }),
      wording('V02', 'joe', 'cta', 1, { ...standalone, show: 'face' }),
      ...nixBroll
    ], { wording_variations: 1 }))
    expect(recipes).toHaveLength(2)
    for (const recipe of recipes) {
      expect(recipe.standalone).toBe(true)
      expect(recipe.hook.file).toMatch(/nix\/vo\/joe\/hook\/V02/)
      expect(recipe.cta).toMatchObject({ mode: 'sync', take: 'cta', broll: [] })
      expect(recipe.vo.beats.map(beat => beat.beat)).toEqual(['problem'])
      expect(recipe.id).not.toContain('H01')
    }
    expect(recipes.map(recipe => recipe.hook.hook_type).sort()).toEqual(['Confession', 'Curiosity'])
    // each hook wording is its own hook: both can go in one batch
    expect(chooseBatch(recipes, { size: 2 })).toHaveLength(2)
  })

  it('lays only the VO over b-roll for Over b-roll: a standalone VO’s own hook and CTA play their take (manifest 16)', () => {
    const standalone = { standalone: true, format: 'F13', show: 'face' as const }
    const m = withShoot([
      wording('V02', 'joe', 'hook', 1, standalone), wording('V02', 'joe', 'problem', 1, standalone), wording('V02', 'joe', 'cta', 1, standalone),
      ...nixBroll
    ], { wording_variations: 0 })
    m.plan = { ...m.plan, treatments: [{ name: 'Over b-roll', slug: 'over-b-roll', kind: 'layout', placement: 'vo', needs: [], component: 'layout', settings: { show: 'broll' }, parts: [] }] } as unknown as Manifest['plan']
    m.schema_version = 16
    const recipes = buildRecipes(m)
    // the untreated version is face to camera throughout
    expect(recipes.find(recipe => !recipe.treatment)!.vo.beats[0]).toMatchObject({ show: 'face', broll: [] })
    const over = recipes.find(recipe => recipe.treatment?.slug === 'over-b-roll')!
    expect(over.vo.beats[0]!.show).toBe('broll')
    expect(over.vo.beats[0]!.broll.length).toBeGreaterThan(0)
    expect(over.hook).toMatchObject({ show: 'face', broll: [] })
    expect(over.cta).toMatchObject({ mode: 'sync', broll: [] })
  })

  it('gives a beat shown face to camera no b-roll', () => {
    const [recipe] = buildRecipes(manifest([
      take('hook', 'H01', 'joe', 'nix'), take('cta', 'C01', 'joe', 'nix'),
      wording('V01', 'joe', 'problem', 1, { show: 'face', duration: 30 }),
      ...nixBroll
    ]))
    // 30 seconds could never be covered by b-roll; on camera it doesn't need to be
    expect(recipe!.vo.beats[0]).toMatchObject({ show: 'face', broll: [] })
  })
})

/** the Library's treatments, with their components and placements as in the database */
const COMPONENT: Record<string, [string, string]> = {
  'Search bar': ['search_bar', 'hook'], 'Unusual text placement': ['placed_text', 'hook'], 'Greenscreen': ['greenscreen', 'video'],
  'Picture-in-picture': ['picture_in_picture', 'video'], 'Retro look': ['retro_look', 'video'], 'Face to camera': ['layout', 'video'],
  'Over b-roll': ['layout', 'video'], 'Offer badge': ['offer_badge', 'cta'], 'Then & now labels': ['then_now_labels', 'video']
}
const treatment = (name: string, kind: string, needs: string[], settings: Record<string, unknown> = {}) =>
  ({ slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, kind, placement: COMPONENT[name]?.[1] ?? 'video', needs, component: COMPONENT[name]?.[0] ?? 'x', settings })

describe('treatments', () => {
  const withTreatments = (clips: Manifest['clips'], treatments: ReturnType<typeof treatment>[], slotValues: Record<string, string> = {}) => {
    const m = manifest(clips)
    m.plan = { ...m.plan, shoot: { ...m.plan.shoot, slot_values: slotValues }, treatments } as Manifest['plan']
    return m
  }
  const clips = [take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 3]]), take('cta', 'C01', 'joe', 'nix'), ...nixBroll]

  it('adds one version per treatment that applies, alongside the untreated one, whose id doesn\u2019t change', () => {
    const [plain] = buildRecipes(manifest(clips))
    const recipes = buildRecipes(withTreatments(clips, [
      treatment('Search bar', 'overlay', ['text']),
      treatment('Greenscreen', 'footage', ['speaker_video']),
      // components the renderer can't draw: never applied, even with an offer on the shoot
      treatment('Offer badge', 'overlay', ['offer']),
      treatment('Then & now labels', 'overlay', ['old_footage'])
    ], { offer: '20% off' }))
    expect(recipes.map(recipe => recipe.id).sort()).toEqual([plain!.id, `${plain!.id}_greenscreen`, `${plain!.id}_search-bar`].sort())
    expect(recipes.find(recipe => recipe.id === plain!.id)!.treatment).toBeNull()
    expect(recipes.find(recipe => recipe.id.endsWith('_search-bar'))!.treatment!.name).toBe('Search bar')
  })

  it('gives greenscreen and picture-in-picture b-roll under every VO beat (never the hook or CTA), with no clip twice while others are left', () => {
    // a face beat and a b-roll beat: the untreated version only has b-roll for the second
    const faceAndBroll = [
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['intro', 3], ['problem', 3]]).map(t => t.beat === 'intro' ? { ...t, show: 'face' as const } : t),
      take('cta', 'C01', 'joe', 'nix'),
      ...nixBroll, clip('nix', 'problem', 'p4', 2), clip('nix', 'problem', 'p5', 2)
    ]
    const recipes = buildRecipes(withTreatments(faceAndBroll, [treatment('Greenscreen', 'footage', ['speaker_video'])]))
    const plain = recipes.find(recipe => !recipe.treatment)!
    const green = recipes.find(recipe => recipe.treatment?.slug === 'greenscreen')!
    expect(plain.vo.beats[0]!.broll).toEqual([])
    expect(plain.hook.broll).toEqual([])
    // on the VO only: the face beat gets b-roll too, the hook and CTA none
    for (const beat of green.vo.beats) expect(beat.broll.length).toBeGreaterThan(0)
    expect(green.hook.broll).toEqual([])
    expect(green.cta.broll).toEqual([])
    const all = recipeBroll(green)
    expect(new Set(all).size).toBe(all.length)
    expect(green.id).toBe(`${plain.id}_greenscreen`)
  })

  it('shows the speaker full frame where greenscreen runs out of b-roll, and leaves out a version with none', () => {
    // one 4s clip: it covers the face beat, then nothing is left for the b-roll beat
    const little = [
      take('hook', 'H01', 'joe', 'nix'),
      ...vo('V01', 'joe', 'nix', [['intro', 3], ['problem', 3]]).map(t => t.beat === 'intro' ? { ...t, show: 'face' as const } : t),
      take('cta', 'C01', 'joe', 'nix'), clip('nix', 'problem', 'p1', 4)
    ]
    const recipes = buildRecipes(withTreatments(little, [treatment('Greenscreen', 'footage', ['speaker_video'])]))
    const green = recipes.find(recipe => recipe.treatment?.slug === 'greenscreen')!
    expect(green.vo.beats[0]).toMatchObject({ broll: ['nix/b-roll/problem/p1.mp4'], speaker_from: null })
    expect(green.vo.beats[1]).toMatchObject({ broll: [], speaker_from: 0 })
    const none = little.filter(entry => entry.kind !== 'broll')
    expect(buildRecipes(withTreatments(none, [treatment('Greenscreen', 'footage', ['speaker_video'])])).map(recipe => recipe.treatment?.slug ?? null)).toEqual([null])
  })

  it('combines treatments on different sections by itself (manifest 15), one per section, never the whole-video ones', () => {
    const m = withTreatments(clips, [
      treatment('Search bar', 'overlay', ['text']),
      treatment('Face to camera', 'layout', ['speaker_video'], { show: 'face' }),
      treatment('Greenscreen', 'footage', ['speaker_video']),
      treatment('Retro look', 'overlay', []),
      // an old curated combination in the plan is ignored: the parts combine by themselves
      { ...treatment('Search, then face to camera', 'layout', ['speaker_video', 'text']), component: 'combo', parts: [treatment('Search bar', 'overlay', ['text']), treatment('Face to camera', 'layout', ['speaker_video'], { show: 'face' })] }
    ])
    m.schema_version = 15
    const slugs = [...new Set(buildRecipes(m).map(recipe => recipe.treatment?.slug ?? null))].sort()
    expect(slugs).toEqual([null, 'face-to-camera', 'greenscreen', 'retro-look', 'search-bar', 'search-bar-face-to-camera', 'search-bar-greenscreen'].sort())
    const combo = buildRecipes(m).find(recipe => recipe.treatment?.slug === 'search-bar-greenscreen')!
    expect(combo.treatment).toMatchObject({ name: 'Search bar + Greenscreen', component: 'combo', auto: true })
    // scored through its parts
    expect(recipeElements(combo).filter(element => element.kind === 'treatment').map(element => element.key)).toEqual(['search-bar', 'greenscreen'])
    // an older manifest keeps its curated combinations and makes none
    m.schema_version = 14
    expect(buildRecipes(m).some(recipe => recipe.treatment?.slug === 'search-bar-greenscreen')).toBe(false)
    expect(buildRecipes(m).some(recipe => recipe.treatment?.slug === 'search-then-face-to-camera')).toBe(true)
  })

  it('plays a companion on its own over Face to camera: a combination with its own slug, so batched (manifest 15)', () => {
    const m = withTreatments(clips, [treatment('Search bar', 'overlay', ['text']), treatment('Greenscreen', 'footage', ['speaker_video'])])
    m.schema_version = 15
    const recipes = buildRecipes(m)
    const search = recipes.find(recipe => recipe.treatment?.slug === 'search-bar')!
    expect(search.id.endsWith('_search-bar')).toBe(true)
    expect(search.treatment).toMatchObject({ name: 'Search bar + Face to camera', component: 'combo', auto: true })
    expect(search.treatment!.parts!.map(part => part.slug)).toEqual(['search-bar', 'face-to-camera'])
    expect(recipeElements(search).filter(element => element.kind === 'treatment').map(element => element.key)).toEqual(['search-bar', 'face-to-camera'])
    // with greenscreen it's still its own combination, and both go into batches
    const batched = chooseBatch(recipes, { size: recipes.length }).map(recipe => recipe.treatment?.slug ?? null)
    expect(batched).toContain('search-bar')
    expect(batched).toContain('search-bar-greenscreen')
  })

  it('re-lays the beats for a layout treatment, and skips one that would change nothing', () => {
    const recipes = buildRecipes(withTreatments(clips, [
      treatment('Face to camera', 'layout', ['speaker_video'], { show: 'face' }),
      // the VO is already over b-roll throughout
      treatment('Over b-roll', 'layout', [], { show: 'broll' })
    ]))
    expect(recipes).toHaveLength(2)
    const face = recipes.find(recipe => recipe.treatment?.name === 'Face to camera')!
    expect(face.id).toMatch(/_face-to-camera$/)
    expect(face.vo.beats[0]).toMatchObject({ show: 'face', broll: [] })
  })

  it('applies a curated combination where every part would, with its layout and its overlays together', () => {
    const search = treatment('Search bar', 'overlay', ['text'])
    const face = treatment('Face to camera', 'layout', ['speaker_video'], { show: 'face' })
    const pip = treatment('Picture-in-picture', 'footage', ['speaker_video'])
    const combo = (name: string, parts: ReturnType<typeof treatment>[]) => ({ ...treatment(name, parts.find(part => part.kind !== 'overlay')?.kind ?? 'overlay', [...new Set(parts.flatMap(part => part.needs))]), component: 'combo', parts })
    const recipes = buildRecipes(withTreatments(clips, [
      combo('Search, then face to camera', [search, face]),
      combo('Search, then picture-in-picture', [search, pip]),
      // an offer part that doesn't apply (no offer on the shoot) stops the whole combination
      combo('Search, then offer', [search, treatment('Offer badge', 'overlay', ['offer'])])
    ]))
    expect(recipes.map(recipe => recipe.treatment?.name ?? null).sort()).toEqual([null, 'Search, then face to camera', 'Search, then picture-in-picture'].sort())
    const faced = recipes.find(recipe => recipe.treatment?.name === 'Search, then face to camera')!
    expect(faced.vo.beats[0]).toMatchObject({ show: 'face', broll: [] })
    expect(faced.treatment!.parts!.map(part => part.name)).toEqual(['Search bar', 'Face to camera'])
    expect(faced.id).toMatch(/_search-then-face-to-camera$/)
  })

  it('doesn\u2019t use the speaker\u2019s picture when a take is audio only', () => {
    const audio = clips.map(clip => clip.kind === 'vo' ? { ...clip, file: clip.file.replace('.mp4', '.m4a') } : clip)
    expect(buildRecipes(withTreatments(audio, [treatment('Greenscreen', 'footage', ['speaker_video'])]))).toHaveLength(1)
  })
})

describe('a text thread', () => {
  const screen = (code: string, person: string, beat: string, text: string) =>
    take('vo', code, person, 'nix', { beat, option: 1, show: 'screen', standalone: true, format: 'F21', file: '', script: text, duration: 2 })
  const note = (code: string, person: string, beat: string) =>
    take('vo', code, person, 'nix', { beat, option: 1, show: 'voice_note', standalone: true, format: 'F21', file: `nix/vo/${person}/${beat}/${code}.mp4`, duration: 3 })
  const thread = (person: string) => [screen('V09', person, 'hook', 'ok how is your dog so chill'), note('V09', person, 'voice note'), note('V09', person, 'reply'), screen('V09', person, 'cta', 'link below')]
  const withPlan = (clips: Manifest['clips'], extra: Record<string, unknown> = {}) => {
    const m = manifest(clips)
    m.plan = { ...m.plan, shoot: { ...m.plan.shoot, ...extra } } as Manifest['plan']
    return m
  }

  it('makes the whole video from messages and voice notes: no b-roll, no Library hook or CTA', () => {
    const [recipe, ...rest] = buildRecipes(withPlan([take('hook', 'H01', 'joe', 'nix'), take('cta', 'C01', 'joe', 'nix'), ...thread('joe'), ...nixBroll]))
    expect(rest).toEqual([])
    expect(recipe!.hook).toMatchObject({ show: 'screen', text: 'ok how is your dog so chill', broll: [] })
    expect(recipe!.cta).toMatchObject({ mode: 'screen', text: 'link below', broll: [] })
    expect(recipe!.vo.beats.map(beat => `${beat.beat}/${beat.show}/${beat.broll.length}`)).toEqual(['voice note/voice_note/0', 'reply/voice_note/0'])
  })

  it('leaves it alone for layout treatments, but takes overlays that need nothing but what Klip made', () => {
    const t = treatment
    const m = withPlan([...thread('joe'), ...nixBroll])
    m.plan = { ...m.plan, treatments: [t('Face to camera', 'layout', ['speaker_video'], { show: 'face' }), t('Over b-roll', 'layout', [], { show: 'broll' }), t('Greenscreen', 'footage', ['speaker_video']), t('Retro look', 'overlay', [])] } as Manifest['plan']
    expect(buildRecipes(m).map(recipe => recipe.treatment?.name ?? null).sort()).toEqual([null, 'Retro look'].sort())
  })

  it('mixes only the voice notes across the people cast on it', () => {
    const mixed = buildRecipes(withPlan([...thread('joe'), ...thread('sam'), ...nixBroll], { vo_variations: 9 })).filter(recipe => recipe.mixed)
    // 2 voice notes, 2 people: joe+sam and sam+joe (never two people swapping identical messages)
    expect(mixed).toHaveLength(2)
    expect(mixed.map(recipe => recipe.vo.beats.map(beat => beat.person).join('.')).sort()).toEqual(['joe.sam', 'sam.joe'])
  })
})

describe('treatment ingredients', () => {
  const clips = () => [take('hook', 'H01', 'joe', 'nix'), ...vo('V01', 'joe', 'nix', [['problem', 3], ['product', 2]]), take('cta', 'C01', 'joe', 'nix')]
  const build = (takes: TakeClip[], treatments: ReturnType<typeof treatment>[]) => {
    const m = manifest([...takes, ...nixBroll])
    m.plan = { ...m.plan, treatments } as Manifest['plan']
    return buildRecipes(m)
  }
  const retro = treatment('Retro look', 'overlay', [])

  it('a treated version keeps the takes, and every take carries its blocks and Klip\u2019s text', () => {
    const recipes = build(clips(), [retro])
    expect(recipes).toHaveLength(2)
    const version = recipes.find(recipe => recipe.treatment)!
    const plain = recipes.find(recipe => !recipe.treatment)!
    expect(version.hook.file).toBe('nix/hook/joe/H01.mp4')
    expect(version.vo.beats.map(beat => beat.vo)).toEqual(plain.vo.beats.map(beat => beat.vo))
    expect(version.hook.blocks).toMatchObject({ captions: 'nix/hook/joe/H01.captions.webm', 'captions-retro': 'nix/hook/joe/H01.captions-retro.webm' })
    expect(version.vo.beats[0]!.blocks).toMatchObject({ captions: 'nix/vo/joe/problem/V01.captions.webm' })
    expect(version.hook.klip_text).toMatchObject({ search_query: 'why is my dog so anxious' })
    expect(version.treatment).not.toHaveProperty('sidecar')
    expect(plain).not.toHaveProperty('vo_captions')
  })

  it('isn\u2019t made when a take it covers is missing an ingredient', () => {
    // no cut-out of the product beat: greenscreen covers every take, so no greenscreen version
    const noCutout = clips().map(clip => clip.beat === 'product' ? { ...clip, blocks: { captions: 'x.captions.webm' } } : clip)
    expect(build(noCutout, [treatment('Greenscreen', 'footage', ['speaker_video'])]).map(recipe => recipe.treatment)).toEqual([null])
    // the search bar covers hooks only: a CTA without a query doesn't matter, a hook without one does
    const ctaWithout = clips().map(clip => clip.kind === 'cta' ? { ...clip, text: undefined } : clip)
    expect(build(ctaWithout, [treatment('Search bar', 'overlay', ['text'])])).toHaveLength(2)
    const hookWithout = clips().map(clip => clip.kind === 'hook' ? { ...clip, text: undefined } : clip)
    expect(build(hookWithout, [treatment('Search bar', 'overlay', ['text'])])).toHaveLength(1)
  })

  it('a combination needs each part\u2019s ingredients over that part\u2019s takes', () => {
    const combo = { ...treatment('Search, then face to camera', 'layout', ['speaker_video', 'text']), component: 'combo', parts: [treatment('Search bar', 'overlay', ['text']), treatment('Face to camera', 'layout', ['speaker_video'], { show: 'face' })] }
    expect(build(clips(), [combo])).toHaveLength(2)
    const hookWithout = clips().map(clip => clip.kind === 'hook' ? { ...clip, text: undefined } : clip)
    expect(build(hookWithout, [combo])).toHaveLength(1)
  })
})

describe('batches', () => {
  // Joe and Sam on Nix, two hooks each, one VO each in different formats, two CTAs each
  const recipes = buildRecipes(manifest([
    ...['joe', 'sam'].flatMap(person => [
      take('hook', 'H01', person, 'nix', { hook_type: 'POV' }), take('hook', 'H02', person, 'nix', { hook_type: 'Problem' }),
      ...vo('V01', person, 'nix', [['problem', 2]], person === 'joe' ? 'F01' : 'F02'),
      take('cta', 'C01', person, 'nix'), take('cta', 'C02', person, 'nix')
    ]),
    ...nixBroll
  ]))

  it('takes the shoot\'s share of the valid recipes', () => {
    expect(recipes).toHaveLength(8)
    expect(batchSize(recipes.length, 0.05)).toBe(1)
    expect(batchSize(200, 0.05)).toBe(10)
    expect(batchSize(0, 0.05)).toBe(0)
  })

  it('puts every hook + VO pair in before any comes back, and spreads across people first', () => {
    const batch = chooseBatch(recipes, { size: 8 })
    const pairs = batch.map(recipe => `${recipe.hook.item_id}|${recipe.vo.item_id}`)
    // 2 people × 2 hooks × 1 VO = 4 distinct pairs, all in the first four
    expect(new Set(pairs.slice(0, 4)).size).toBe(4)
    expect(batch).toHaveLength(Math.min(8, recipes.length))
    expect(batch.slice(0, 2).map(recipe => recipe.person).sort()).toEqual(['joe', 'sam'])
    // a pair that comes back is its most different version: here, the other CTA
    for (const pair of new Set(pairs)) {
      const ctas = batch.filter(recipe => `${recipe.hook.item_id}|${recipe.vo.item_id}` === pair).map(recipe => recipe.cta.code)
      expect(new Set(ctas).size).toBe(ctas.length)
    }
  })

  it('weights the VO above everything after treatments: every VO in before any comes back (S012)', () => {
    // one person on one channel, 5 hooks, 4 VOs and a CTA, with b-roll for every beat: 20 recipes
    const many = buildRecipes(manifest([
      ...['H01', 'H02', 'H03', 'H04', 'H05'].map(code => take('hook', code, 'mak', 'whiskey')),
      ...['V01', 'V02', 'V03', 'V04'].flatMap(code => vo(code, 'mak', 'whiskey', [['problem', 2]])),
      take('cta', 'C01', 'mak', 'whiskey'),
      ...['w1', 'w2', 'w3', 'w4', 'w5', 'w6'].map(name => clip('whiskey', 'problem', name, 2))
    ]))
    expect(many).toHaveLength(20)
    const batch = chooseBatch(many, { size: 10 })
    const vos = batch.map(recipe => recipe.vo.code)
    // the first four are four different VOs, and over ten no VO is in more than once more than another
    expect(new Set(vos.slice(0, 4)).size).toBe(4)
    const counts = ['V01', 'V02', 'V03', 'V04'].map(code => vos.filter(entry => entry === code).length)
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
  })

  it('never batches a recipe twice', () => {
    const first = chooseBatch(recipes, { size: 2 })
    const exclude = new Set(first.map(recipe => recipe.id))
    const second = chooseBatch(recipes, { size: 8, exclude })
    expect(second.some(recipe => exclude.has(recipe.id))).toBe(false)
  })

  it('picks what it\u2019s told to prefer first, and carries on from recipes already picked', () => {
    const [pick] = chooseBatch(recipes, { size: 1, prefer: recipe => recipe.cta.item_id === 'nix-sam-C02' ? -1 : 0 })
    expect(pick!.cta.item_id).toBe('nix-sam-C02')
    const rest = chooseBatch(recipes, { size: 8, after: [pick!] })
    expect(rest.some(recipe => recipe.id === pick!.id)).toBe(false)
    // the three other hook + VO pairs come before the pick's pair comes back
    expect(rest.slice(0, 3).some(recipe => recipe.hook.item_id === pick!.hook.item_id && recipe.vo.item_id === pick!.vo.item_id)).toBe(false)
  })

  it('writes a batch grouped by channel, keeping the pick order within each channel', () => {
    const pick = (id: string, channel: string) => ({ id, channel, person: 'joe', hook: { code: 'H01' }, vo: { code: 'V01', format: 'F01' }, cta: { code: 'C01' } }) as Recipe
    const chosen = [pick('w2', 'whiskey'), pick('n3', 'nix'), pick('w1', 'whiskey'), pick('n1', 'nix'), pick('s1', 'siblings')]
    const ordered = batchOrder(chosen)
    expect(ordered.map(recipe => recipe.id)).toEqual(['n3', 'n1', 's1', 'w2', 'w1'])
    // the same recipes, only reordered; the CSV follows
    expect([...ordered].sort(byChannel)).toEqual([...chosen].sort(byChannel))
    expect(batchCsv(ordered).split('\r\n').slice(1, -1).map(row => row.split(',')[0])).toEqual(['n3', 'n1', 's1', 'w2', 'w1'])
    expect(renderFolder('B01', 'topdognix')).toBe('renders/B01/topdognix')
  })

  it('numbers batches B01, B02…', () => {
    expect(nextBatchCode([])).toBe('B01')
    expect(nextBatchCode(['B01', 'B03'])).toBe('B04')
  })
})

describe('the batch loop', () => {
  const recipes = buildRecipes(manifest([
    ...['joe', 'sam'].flatMap(person => [
      take('hook', 'H01', person, 'nix', { hook_type: 'POV' }), take('hook', 'H02', person, 'nix', { hook_type: 'Problem' }),
      ...vo('V01', person, 'nix', [['problem', 2]], person === 'joe' ? 'F01' : 'F02'),
      take('cta', 'C01', person, 'nix'), take('cta', 'C02', person, 'nix')
    ]),
    ...nixBroll
  ]))
  const score = (kind: string, key: string, value: string) => ({ element_kind: kind, element_key: key, score: value })

  it('writes Face to camera into recipes.json where a recipe has no other treatment, keeping its id', () => {
    const written = recipesForFile(recipes)
    expect(written.map(recipe => recipe.id)).toEqual(recipes.map(recipe => recipe.id))
    expect(written.every(recipe => recipe.treatment)).toBe(true)
    expect(written[0]!.treatment).toEqual(FACE_TO_CAMERA_TREATMENT)
    expect(FACE_TO_CAMERA_TREATMENT).toMatchObject({ slug: 'face-to-camera', component: 'layout', placement: 'vo', settings: { show: 'face' } })
    expect(RECIPES_SCHEMA_VERSION).toBe(8)
  })

  it('scores every element a recipe is made of, b-roll aside', () => {
    expect(recipeElements(recipes[0]!).map(elementId)).toEqual(['treatment:face-to-camera', 'hook:H01', 'format:F01', 'hook_type:POV', 'vo:V01', 'cta:C01', 'person:joe'])
  })

  it('drops an element after two losers and no wins, unless it’s kept by hand', () => {
    const records = elementRecords([score('hook', 'H02', 'loser'), score('hook', 'H02', 'loser'), score('hook', 'H01', 'loser'), score('hook', 'H01', 'loser'), score('hook', 'H01', 'winner')])
    expect(elementState(records.get('hook:H02'))).toBe('dropped')
    expect(elementState(records.get('hook:H01'))).toBe('winner')
    expect(elementState(records.get('hook:H03'))).toBe('untried')
    const kept = elementRecords([score('hook', 'H02', 'loser'), score('hook', 'H02', 'loser')], [{ element_kind: 'hook', element_key: 'H02', dropped: false }])
    expect(elementState(kept.get('hook:H02'))).toBe('tried')
    const pick = pickBatch(recipes, { size: 8, records: elementRecords([score('hook', 'H02', 'loser'), score('hook', 'H02', 'loser')]) })
    expect(pick.dropped).toBe(4)
    expect(pick.recipes.every(recipe => recipe.hook.code === 'H01')).toBe(true)
  })

  it('spreads first, puts winners first where the spread is tied, and fills the batch to its size', () => {
    const records = elementRecords([score('hook', 'H02', 'winner')])
    const pick = pickBatch(recipes, { size: 50, records })
    expect(pick.recipes).toHaveLength(Math.min(50, recipes.length))
    // a tie on the spread goes to the winner
    expect(pickBatch(recipes, { size: 1, records }).recipes[0]!.hook.code).toBe('H02')
  })

  it('never repeats a batched recipe', () => {
    const first = pickBatch(recipes, { size: 3 })
    expect(first.recipes).toHaveLength(3)
    const second = pickBatch(recipes, { size: 8, exclude: new Set(first.recipes.map(recipe => recipe.id)) })
    expect(second.recipes.some(recipe => first.recipes.includes(recipe))).toBe(false)
  })
})

describe('channel shares of a batch', () => {
  const many = (channel: string, n: number) => Array.from({ length: n }, (_, i) => ({
    id: `${channel}-${i}`, channel, person: 'joe', broll: [],
    hook: { item_id: `${channel}-H${i}`, broll: [] }, vo: { item_id: `${channel}-V`, format: 'F01', beats: [] }, cta: { item_id: `${channel}-C`, broll: [] }
  }) as unknown as Recipe)
  const all = [...many('arlo', 30), ...many('nix', 5), ...many('siblings', 30), ...many('whiskey', 15)]
  const count = (batch: Recipe[]) => Object.fromEntries(['arlo', 'nix', 'siblings', 'whiskey'].map(channel => [channel, batch.filter(recipe => recipe.channel === channel).length]))

  it('gives each channel its share of the recipes', () => {
    expect(count(chooseBatch(all, { size: 16 }))).toEqual({ arlo: 6, nix: 1, siblings: 6, whiskey: 3 })
    expect([...channelQuotas(all, 7).values()].reduce((a, b) => a + b)).toBe(7)
  })

  it('takes the share from all the recipes, and passes on what a channel cannot fill', () => {
    const left = all.filter(recipe => recipe.channel !== 'arlo' || recipe.id === 'arlo-0')
    expect(Object.fromEntries(channelQuotas(left, 16, all))).toEqual({ arlo: 1, nix: 1, siblings: 9, whiskey: 5 })
    expect(chooseBatch(all, { size: 500 })).toHaveLength(all.length)
  })

  it('spreads treatments evenly within each channel, not just across the batch', () => {
    // each channel: four hook + VO pairs, each untreated (face to camera) and over b-roll
    const versions = (channel: string) => Array.from({ length: 4 }, (_, i) => [null, 'over-broll'].map(slug => ({
      id: `${channel}-${i}-${slug ?? 'plain'}`, channel, person: 'joe',
      treatment: slug ? { slug } : null,
      hook: { item_id: `${channel}-H${i}`, broll: [] }, vo: { item_id: `${channel}-V${i}`, format: 'F01', beats: [] }, cta: { item_id: `${channel}-C`, broll: [] }
    }) as unknown as Recipe)).flat()
    const batch = chooseBatch([...versions('arlo'), ...versions('nix')], { size: 8 })
    for (const channel of ['arlo', 'nix']) {
      const mine = batch.filter(recipe => recipe.channel === channel)
      expect(mine).toHaveLength(4)
      expect(mine.filter(recipe => recipe.treatment).length).toBe(2)
    }
  })

  it('evens treatments out ahead of hook + VO pairs, and never batches a search bar or placed text on its own', () => {
    const search = { slug: 'search-bar', component: 'search_bar' }
    const placed = { slug: 'unusual-text', component: 'placed_text' }
    const over = { slug: 'over-broll', component: 'layout' }
    const combo = { slug: 'search-bar-over-broll', component: 'combo', parts: [search, over] }
    // one pair, five versions: a pair-first rule alone would take its untreated version and move on
    const recipes = [null, search, placed, over, combo].map(treatment => ({
      id: `nix-${treatment?.slug ?? 'plain'}`, channel: 'nix', person: 'joe', treatment,
      hook: { item_id: 'H', broll: [] }, vo: { item_id: 'V', format: 'F01', beats: [] }, cta: { item_id: 'C', broll: [] }
    }) as unknown as Recipe)
    const batch = chooseBatch(recipes, { size: 5 })
    expect(batch.map(recipe => recipe.treatment?.slug ?? 'plain').sort()).toEqual(['over-broll', 'plain', 'search-bar-over-broll'])
  })
})

describe('wordingMixesAvailable', () => {
  it('is every combination of a VO\'s wordings but the first, at most', () => {
    const hooks4 = [
      { beat: 'hook', script: 'a', alternates: [{ script: 'b' }, { script: 'c' }, { script: 'd' }] },
      { beat: 'problem', script: 'p' },
      { beat: 'cta', script: 'c' }
    ]
    const twoByTwo = [
      { beat: 'hook', script: 'a', alternates: [{ script: 'b' }] },
      { beat: 'cta', script: 'c', alternates: [{ script: 'd' }] }
    ]
    expect(wordingMixesAvailable([{ kind: 'body', script_snapshot: hooks4 }, { kind: 'body', script_snapshot: twoByTwo }])).toBe(3)
    expect(wordingMixesAvailable([{ kind: 'body', script_snapshot: twoByTwo }])).toBe(3)
    expect(wordingMixesAvailable([{ kind: 'body', script_snapshot: [{ beat: 'hook', script: 'a' }] }])).toBe(0)
    expect(wordingMixesAvailable([{ kind: 'hook', script_snapshot: hooks4 }])).toBe(0)
  })
})

describe('hook and CTA wordings', () => {
  const clips = () => [
    take('hook', 'H01', 'joe', 'nix'),
    take('hook', 'H01', 'joe', 'nix', { option: 2, file: 'nix/hook/joe/H01-2.mp4' }),
    take('hook', 'H01', 'joe', 'nix', { option: 3, file: 'nix/hook/joe/H01-3.mp4' }),
    ...vo('V01', 'joe', 'nix', [['problem', 3], ['product', 2]]),
    take('cta', 'C01', 'joe', 'nix'),
    take('cta', 'C01', 'joe', 'nix', { option: 2, file: 'nix/cta/joe/C01-2.mp4' }),
    ...nixBroll
  ]
  const withMixes = (mixes: number) => {
    const built = manifest(clips())
    built.plan.shoot = { code: 'S001', wording_variations: mixes } as Manifest['plan']['shoot']
    return buildRecipes(built)
  }

  it('makes the first wordings\' recipe, and other wordings only as wording mixes', () => {
    expect(withMixes(0).map(recipe => [recipe.hook.option, recipe.cta.option])).toEqual([[1, 1]])
    const mixed = withMixes(5)
    // 3 hook wordings × 2 CTA wordings: the first, and every other combination
    expect(mixed).toHaveLength(6)
    expect(new Set(mixed.map(recipe => `${recipe.hook.option}.${recipe.cta.option}`)).size).toBe(6)
    expect(withMixes(2)).toHaveLength(3)
  })

  it('names the wording in the ID and plays its own take, scored as the one hook or CTA', () => {
    const recipe = withMixes(5).find(entry => entry.hook.option === 3 && entry.cta.option === 2)!
    expect(recipe.id).toMatch(/^S001_nix_joe_H01-3_V01_C01-2_[0-9a-f]{8}$/)
    expect(recipe.hook).toMatchObject({ code: 'H01', option: 3, file: 'nix/hook/joe/H01-3.mp4' })
    expect(recipe.cta).toMatchObject({ code: 'C01', option: 2, file: 'nix/cta/joe/C01-2.mp4' })
    expect(recipeElements(recipe)).toEqual(expect.arrayContaining([{ kind: 'hook', key: 'H01' }, { kind: 'cta', key: 'C01' }]))
    // the first wordings' recipe keeps the ID it always had
    expect(withMixes(5).find(entry => entry.hook.option === 1 && entry.cta.option === 1)!.id).toMatch(/^S001_nix_joe_H01_V01_C01_[0-9a-f]{8}$/)
  })

  it('counts a hook\'s and a CTA\'s wordings in the mixes available', () => {
    expect(wordingMixesAvailable([
      { kind: 'hook', script_snapshot: 'a', alternates: ['b', 'c'] },
      { kind: 'cta', script_snapshot: 'd', alternates: ['e'] },
      { kind: 'body', script_snapshot: [{ beat: 'problem', script: 'x', alternates: [{ script: 'y' }] }] }
    ])).toBe(5)
  })
})
