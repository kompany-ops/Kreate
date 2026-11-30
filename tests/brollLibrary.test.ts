import { describe, expect, it } from 'vitest'
import type { Manifest } from '../shared/utils/manifest'
import { GENERAL_BROLL_LIBRARY, libraryEntries } from '../shared/utils/brollLibrary'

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
      description: 'Hood going up slowly', sections: ['why', 'how'], feature_ids: ['f1'], source_shot_id: 'hood'
    })
    expect(couch).toMatchObject({ product_id: null, product_visible: false, edited_path: `${GENERAL_BROLL_LIBRARY}/edited/wellbymak/S008_IMG_2.mp4` })
    // dropped in by hand: no shot, so it shows the product
    expect(loose).toMatchObject({ product_id: 'p1', product_visible: true, source_shot_id: null })
  })
})
