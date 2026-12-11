import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildKanvasTryFile, KANVAS_CONTRACT_VERSION, planStaticFormatFields } from '../shared/utils/kanvas'
import { catalogueRow, KANVAS_CATALOGUE } from '../shared/utils/kanvasCatalogue'
import { cleanCopySlots, STATIC_TEMPLATE_SPECS, threadMessages, threadProblems } from '../shared/utils/statics'

// Kanvas contract version 2 (docs/contract-kanvas.md §3a, §8, §9): template formats, thread slots,
// the Try in Kanvas file, and the catalogue of tested formats.
describe('template formats', () => {
  it('in the catalogue have the template\'s slots, variants and sizes', () => {
    for (const format of KANVAS_CATALOGUE.filter(entry => entry.template)) {
      const spec = STATIC_TEMPLATE_SPECS[format.template!]
      expect(format.text_render).toBe('template')
      expect(format.slots).toEqual(spec.slots)
      expect(format.variants).toEqual(spec.variants)
      expect(format.sizes).toEqual(spec.sizes)
    }
  })
  it('read as the catalogue has them, whatever the organisation\'s row says', () => {
    const messages = catalogueRow({ catalogue_id: 'text-thread', code: 'SF02', name: 'Old name', slots: [], variants: ['text_avatar'], template: null })
    expect(messages).toMatchObject({ code: 'SF02', name: 'Text thread', variants: ['text', 'text_product'], template: 'ios-messages' })
    // only the columns the row was read with
    expect(messages).not.toHaveProperty('sizes')
    expect((messages.slots as unknown as { key: string, kind?: string }[]).map(slot => `${slot.key}:${slot.kind ?? 'text'}`)).toEqual(['contact:text', 'thread:thread'])
    // untested, from before the catalogue: as it is
    expect(catalogueRow({ catalogue_id: null, name: 'Mine' })).toEqual({ catalogue_id: null, name: 'Mine' })
  })
  it('in the catalogue have unique ids, an example ad each, and only known variants and sizes', () => {
    expect(new Set(KANVAS_CATALOGUE.map(format => format.id)).size).toBe(KANVAS_CATALOGUE.length)
    for (const format of KANVAS_CATALOGUE) {
      expect(format.example).toMatch(/^[a-z0-9-]+\.(png|jpg|webp)$/)
      expect(existsSync(fileURLToPath(new URL(`../public/kanvas/${format.example}`, import.meta.url)))).toBe(true)
      expect(format.variants.length).toBeGreaterThan(0)
      expect(format.sizes.length).toBeGreaterThan(0)
      expect(format.slots.length).toBeGreaterThan(0)
    }
  })
  it('go into the plan with their template, and an AI format with none', () => {
    const row = { slots: STATIC_TEMPLATE_SPECS['ios-notes'].slots, variants: ['text'], rules: {}, reference_images: [], plate: false, sizes: ['9x16'] }
    expect(planStaticFormatFields({ ...row, text_render: 'template', template: 'ios-notes' })).toMatchObject({ text_render: 'template', template: 'ios-notes' })
    expect(planStaticFormatFields({ ...row, text_render: 'ai', template: null })).toMatchObject({ text_render: 'ai', template: null })
  })
})

describe('thread slots', () => {
  const thread = { key: 'thread', label: 'Thread', max_words: null, guidance: null, example: null, required: true, kind: 'thread' as const }
  it('read as a conversation, a line without them: or me: continuing the message before', () => {
    expect(threadMessages('them: is that the stuff??\nme: yes!!\nhe loves it\nme: [photo]')).toEqual([
      { from: 'them', text: 'is that the stuff??' },
      { from: 'me', text: 'yes!!\nhe loves it' },
      { from: 'me', text: '[photo]' }
    ])
  })
  it('start with them: or me:, and a [photo] needs a product variant', () => {
    expect(threadProblems('hello\nme: hi', ['text'])).toEqual(['Start the thread with them: or me:'])
    expect(threadProblems('me: [photo]', ['text'])).toEqual(['[photo] needs a product variant'])
    expect(threadProblems('me: [photo]', ['text', 'text_product'])).toEqual([])
    expect(() => cleanCopySlots([thread], [{ slot: 'thread', text: 'hello there' }])).toThrow(/start it with them: or me:/)
    expect(cleanCopySlots([thread], [{ slot: 'thread', text: 'them: hi\nme: hey' }])).toEqual([{ slot: 'thread', text: 'them: hi\nme: hey', alternates: [] }])
  })
})

describe('the Try in Kanvas file', () => {
  it('has the format, the brand and its kit, and each slot\'s example or label as copy', () => {
    const file = buildKanvasTryFile({
      format: {
        code: 'SF04', name: 'Texts', description: null, mechanism: null, text_render: 'template', template: 'ios-messages',
        slots: STATIC_TEMPLATE_SPECS['ios-messages'].slots, variants: ['text', 'text_product'], rules: {}, reference_images: [], plate: false, sizes: ['9x16']
      },
      brand: { name: 'TopDog' },
      product: null,
      kit: null,
      generatedAt: '2026-12-10T00:00:00Z'
    })
    expect(file).toMatchObject({ kind: 'kanvas-try', contract_version: KANVAS_CONTRACT_VERSION, brand: { name: 'TopDog' }, product: null, brand_kit: null })
    expect(file.format).toMatchObject({ code: 'SF04', template: 'ios-messages', sizes: ['9x16'] })
    expect(file.copy).toEqual({ contact: 'Contact', thread: STATIC_TEMPLATE_SPECS['ios-messages'].slots[1]!.example })
  })
})
