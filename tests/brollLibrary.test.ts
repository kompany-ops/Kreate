import { describe, expect, it } from 'vitest'
import type { Manifest } from '../shared/utils/manifest'
import type { LibraryTick } from '../shared/utils/brollLibrary'
import { GENERAL_BROLL_LIBRARY, libraryClipFits, descriptionFromPath, descriptionLikeness, libraryCoveredChannels, libraryEntries, libraryFits, libraryMatches } from '../shared/utils/brollLibrary'

const shoot = {
  shoot: { id: 's8', code: 'S008' },
  brand: { slug: 'popflex' },
  product: { id: 'p1', slug: 'cloud-hoodie' },
  channels: [{ id: 'c1', slug: 'wellbymak' }],
  broll: [
    { id: 'hood', description: 'Hood going up slowly', product_visible: true },
    { id: 'couch', description: 'Curled up on the couch', product_visible: false },
    { id: 'coffee', description: 'Sleeves over a coffee', product_visible: true }
  ],
  features: [{ id: 'f1', slug: 'pockets' }]
}
const clip = (file: string, shot: string | null, section = 'why', feature: string | null = null) => ({
  kind: 'broll' as const, channel: 'wellbymak', file: `wellbymak/b-roll/${section}/${file}.mp4`, raw_file: `wellbymak/b-roll/${section}/${file}.mov`,
  duration: 2.5, section, feature, shot: shot ? { id: shot, description: '', beat: section, general: false } : null
})

describe('libraryEntries', () => {
  it('makes one library clip per file, in its product’s library unless the product isn’t in it', () => {
    const manifest = { clips: [
      clip('IMG_1', 'hood'),
      // the same file filling another beat, for a feature
      { ...clip('IMG_1', 'coffee', 'how', 'pockets'), file: 'wellbymak/b-roll/why/IMG_1.mp4' },
      clip('IMG_2', 'couch'),
      clip('IMG_3', null)
    ] } as unknown as Pick<Manifest, 'clips'>
    const entries = libraryEntries(shoot, manifest, 'popflex/cloud-hoodie/shoots/S008')
    expect(entries).toHaveLength(3)
    const [hood, couch, loose] = entries
    expect(hood).toMatchObject({
      from: { edited: 'popflex/cloud-hoodie/shoots/S008/edited/wellbymak/b-roll/why/IMG_1.mp4', raw: 'popflex/cloud-hoodie/shoots/S008/raw/wellbymak/b-roll/why/IMG_1.mov' },
      product_id: 'p1', channel_id: 'c1', product_visible: true,
      edited_path: 'popflex/cloud-hoodie/b-roll/edited/wellbymak/S008_IMG_1.mp4',
      raw_path: 'popflex/cloud-hoodie/b-roll/raw/wellbymak/S008_IMG_1.mov',
      description: 'Hood going up slowly', source_shot_id: 'hood'
    })
    expect(hood).not.toHaveProperty('sections')
    expect(couch).toMatchObject({ product_id: null, product_visible: false, edited_path: `${GENERAL_BROLL_LIBRARY}/edited/wellbymak/S008_IMG_2.mp4` })
    // dropped in by hand: no shot, so it shows the product
    expect(loose).toMatchObject({ product_id: 'p1', product_visible: true, source_shot_id: null })
  })

  it('leaves out library clips the shoot used: they are in a library already (S012)', () => {
    const manifest = { clips: [
      clip('IMG_1', 'hood'),
      { ...clip('IMG_9', 'coffee'), file: '/UGC/_b-roll/edited/wellbymak/PILOTS/Tick Mitt/IMG_9.mp4', raw_file: '/UGC/_b-roll/raw/wellbymak/PILOTS/Tick Mitt/IMG_9.mov' }
    ] } as unknown as Pick<Manifest, 'clips'>
    expect(libraryEntries(shoot, manifest, 'popflex/cloud-hoodie/shoots/S008').map(entry => entry.from.edited))
      .toEqual(['popflex/cloud-hoodie/shoots/S008/edited/wellbymak/b-roll/why/IMG_1.mp4'])
  })

  it('brings earlier shoots into the general library', () => {
    const manifest = { clips: [
      clip('IMG_1', 'hood'),
      { ...clip('IMG_1', 'coffee', 'how', 'pockets'), file: 'wellbymak/b-roll/why/IMG_1.mp4' }
    ] } as unknown as Pick<Manifest, 'clips'>
    const [hood] = libraryEntries(shoot, manifest, 'popflex/cloud-hoodie/shoots/S008', { general: true })
    expect(hood).toMatchObject({
      product_id: null, product_visible: true,
      edited_path: `${GENERAL_BROLL_LIBRARY}/edited/wellbymak/S008_IMG_1.mp4`, raw_path: `${GENERAL_BROLL_LIBRARY}/raw/wellbymak/S008_IMG_1.mov`
    })
  })
})

describe('library names', () => {
  it('give two files with one name on a channel their folder too, raw and edited alike', () => {
    const manifest = { clips: [clip('IMG_9', 'hood', 'why'), clip('IMG_9', 'coffee', 'how'), clip('IMG_8', 'couch', 'why')] } as unknown as Pick<Manifest, 'clips'>
    const entries = libraryEntries(shoot, manifest, 'popflex/cloud-hoodie/shoots/S008', { general: true })
    expect(entries.map(entry => [entry.edited_path, entry.raw_path])).toEqual([
      [`${GENERAL_BROLL_LIBRARY}/edited/wellbymak/S008_why_IMG_9.mp4`, `${GENERAL_BROLL_LIBRARY}/raw/wellbymak/S008_why_IMG_9.mov`],
      [`${GENERAL_BROLL_LIBRARY}/edited/wellbymak/S008_how_IMG_9.mp4`, `${GENERAL_BROLL_LIBRARY}/raw/wellbymak/S008_how_IMG_9.mov`],
      [`${GENERAL_BROLL_LIBRARY}/edited/wellbymak/S008_IMG_8.mp4`, `${GENERAL_BROLL_LIBRARY}/raw/wellbymak/S008_IMG_8.mov`]
    ])
  })
})

describe('a library clip on several shots', () => {
  const place = (format_id: string | null, feature_id: string | null = null, text_format_id: string | null = null) => ({ format_id, feature_id, text_format_id })
  it('never plays twice in one video', () => {
    // another format: never in the same video
    expect(libraryClipFits([place('F01')], place('F04'))).toBe(true)
    // the same format: generic b-roll goes under every VO, so not twice
    expect(libraryClipFits([place('F01')], place('F01'))).toBe(false)
    expect(libraryClipFits([place('F01', 'gut')], place('F01'))).toBe(false)
    // the same format, different features: a VO is about one, so they never meet
    expect(libraryClipFits([place('F01', 'gut')], place('F01', 'clean-bowl'))).toBe(true)
    expect(libraryClipFits([place('F01', 'gut')], place('F01', 'gut'))).toBe(false)
    // a text video format's shots all play in each of its videos
    expect(libraryClipFits([place(null, null, 'TF1')], place(null, null, 'TF1'))).toBe(false)
    expect(libraryClipFits([place(null, null, 'TF1')], place('F01'))).toBe(true)
    expect(libraryClipFits([], place('F01'))).toBe(true)
  })
})

describe('footage from before Kreate', () => {
  it('describes a clip by its folders and name, to retag later', () => {
    expect(descriptionFromPath('2025/june_shoot/dog-scratching_ear.mov')).toBe('2025 / june shoot: dog scratching ear')
    expect(descriptionFromPath('IMG_0042.MOV')).toBe('IMG 0042')
  })
})

describe('planning from the libraries', () => {
  const clip = (id: string, extra: Partial<LibraryTick['clip']> = {}) => ({
    id, product_id: 'p1', channel_id: 'c1', channel_ids: ['c1'], description: '', archived: false,
    edited_path: `lib/${id}.mp4`, raw_path: null, duration: 2, ...extra
  })
  const shot = { id: 's1', description: 'Hood going up slowly, hair untouched', beat: 'why', format_id: 'f5', feature_id: null as string | null }
  const shoot = { productId: 'p1', channelIds: ['c1', 'c2'] }

  it('fits clips of this product or general, for its channels or every channel, whatever the shot\'s feature', () => {
    expect(libraryFits(clip('a'), shot, shoot)).toBe(true)
    expect(libraryFits(clip('b', { product_id: null }), shot, shoot)).toBe(true)
    expect(libraryFits(clip('c', { product_id: 'p2' }), shot, shoot)).toBe(false)
    expect(libraryFits(clip('d', { channel_id: 'c9', channel_ids: ['c9'] }), shot, shoot)).toBe(false)
    expect(libraryFits(clip('e', { channel_id: 'c9', channel_ids: [] }), shot, shoot)).toBe(true)
    // for several channels: fits when one of them is the shoot's
    expect(libraryFits(clip('e2', { channel_id: 'c9', channel_ids: ['c9', 'c2'] }), shot, shoot)).toBe(true)
    expect(libraryFits(clip('f', { archived: true }), shot, shoot)).toBe(false)
    // clips have no features: a shot for one takes any clip that fits
    expect(libraryFits(clip('h'), { ...shot, feature_id: 'pockets' }, shoot)).toBe(true)
  })

  it('ranks the most alike description first, then this product\'s before general ones (clips have no beats)', () => {
    const matches = libraryMatches([
      clip('other', { description: 'Phone into the pocket' }),
      clip('general', { product_id: null, description: 'Sleeves over a coffee' }),
      clip('alike', { description: 'Hood going up, hair stays put' }),
      clip('product', { description: 'Sleeves over a coffee' })
    ], shot, shoot)
    expect(matches.map(match => match.clip.id)).toEqual(['alike', 'other', 'product', 'general'])
    expect(matches.map(match => match.good)).toEqual([true, false, false, false])
    expect(descriptionLikeness('Hood going up slowly', 'hood going up')).toBeGreaterThan(0.5)
  })

  it('covers a channel once it has a clip from the library', () => {
    const ticks = [
      { id: 't1', shot_id: 's1', clip: clip('a', { channel_ids: ['c1'] }) }
    ]
    expect([...libraryCoveredChannels(['s1'], ['c1', 'c2'], ticks)]).toEqual(['c1'])
    // a clip for every channel covers them all
    expect([...libraryCoveredChannels(['s1'], ['c1', 'c2'], [...ticks, { id: 't2', shot_id: 's1', clip: clip('b', { channel_ids: [] }) }])].sort()).toEqual(['c1', 'c2'])
    expect([...libraryCoveredChannels(['s2'], ['c1', 'c2'], ticks)]).toEqual([])
  })
})
