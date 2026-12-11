import * as z from 'zod/v4'
import type { Row } from '#shared/types/models'
import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { BrandKitInput, StaticCopyInput } from '#shared/utils/staticPlan'
import type { CatalogueFormat } from '#shared/utils/kanvasCatalogue'
import type { StillKind } from '#shared/utils/statics'
import type { ShootToolKit } from './connectorShootTools'
import type { ConnectorDb, ToolResult } from './connectorTools'

// The AI connector's static ad tools (docs/spec-statics.md §9): Kanvas's catalogue of tested static
// formats (with their example ads shown to the AI as images; turned on per organisation, never made),
// a brand's design kit, and a draft shoot's static copy and stills. Each goes through the same shared code as the app (shared/utils/staticPlan.ts),
// as the person, so the database's rules apply. What the AI adds is tagged "ai-draft" until a person
// saves it in Kreate.

export interface StaticToolKit extends Omit<ShootToolKit, 'paths'> {
  paths: { shoot: (code: string) => string, brand: (id: string) => string }
}

const check = <T>(result: { data: T, error: { message: string } | null }): T => {
  if (result.error) throw new Error(result.error.message)
  return result.data
}
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const withDraftTag = (tags: string[] | undefined) => [...new Set([...(tags ?? []).map(tag => tag.trim().toLowerCase()).filter(Boolean), AI_DRAFT_TAG])]

// --- example ads: fetching them for Kreate, and showing them to the AI ---------------------------

/** at most this many example ads go to the AI as images in one answer, each at most this size */
const MAX_SHOWN_IMAGES = 6
const MAX_SHOWN_BYTES = 4 * 1024 * 1024
const SHOWN_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** The images themselves, for the AI to look at (PDFs and very large files stay links). */
async function referenceImages(urls: { number: number, url: string | undefined, path: string }[]) {
  const shown: { type: 'image', data: string, mimeType: string }[] = []
  const skipped: number[] = []
  for (const ref of urls) {
    if (!ref.url || shown.length >= MAX_SHOWN_IMAGES) {
      skipped.push(ref.number)
      continue
    }
    try {
      const response = await fetch(ref.url, { signal: AbortSignal.timeout(20_000) })
      const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      const buffer = response.ok && SHOWN_TYPES.has(type) ? await response.arrayBuffer() : null
      if (!buffer || buffer.byteLength > MAX_SHOWN_BYTES) {
        skipped.push(ref.number)
        continue
      }
      shown.push({ type: 'image', data: Buffer.from(buffer).toString('base64'), mimeType: type })
    } catch {
      skipped.push(ref.number)
    }
  }
  return { shown, skipped }
}

// --- inputs ------------------------------------------------------------------------------------

const rulesInput = z.object({
  always: z.array(z.string().min(1).max(300)).max(20).optional().describe('What every ad must do'),
  never: z.array(z.string().min(1).max(300)).max(20).optional().describe('What no ad may do')
})

const copySlotInput = z.object({
  slot: z.string().min(1).max(60).describe('The slot\'s key, as get_static_formats lists it'),
  text: z.string().max(2000).describe('Its copy, with {{brand}}, {{product}}, channel and custom slots as in scripts'),
  alternates: z.array(z.string().min(1).max(2000)).max(5).optional().describe('Other wordings, mixed into extra ads up to the shoot\'s static wording mixes')
})
type CopySlotArg = z.infer<typeof copySlotInput>

const stillKindInput = z.enum(STILL_KINDS).describe('product (photos of the product, per channel) or avatar (photos of each person)')

export function registerStaticTools(kit: StaticToolKit) {
  const { server, guarded, text, failure, link, paths, organisationArg } = kit
  const shootArg = z.string().min(2).max(10).describe('The shoot code, e.g. S008')
  const formatLink = () => link('/library?tab=statics')
  const staticsLink = (code: string) => link(`${paths.shoot(code)}?tab=statics`)

  /** a catalogue format by its id or the organisation's SF code for it */
  function catalogueOf(rows: Row<'static_formats'>[], value: string) {
    const wanted = value.trim().toLowerCase()
    const byCode = rows.find(row => row.code.toLowerCase() === wanted)
    if (byCode && !byCode.catalogue_id) throw new Error(`${byCode.code} is from before Kanvas's catalogue and hasn't been tested: it can't be used.`)
    const entry = catalogueFormat(byCode?.catalogue_id ?? wanted)
    if (!entry) throw new Error(`There's no static format "${value}". get_static_formats lists Kanvas's catalogue.`)
    return entry
  }

  function describeCatalogue(entry: CatalogueFormat, row: Row<'static_formats'> | null) {
    return {
      id: entry.id,
      ...(row ? { code: row.code } : {}),
      on: !!row && !row.archived,
      name: entry.name,
      made_as: catalogueMadeAs(entry),
      ...(entry.template ? { template: entry.template } : {}),
      description: entry.description,
      mechanism: entry.mechanism,
      slots: entry.slots,
      variants: entry.variants,
      sizes: entry.sizes,
      rules: entry.rules
    }
  }

  // --- static formats ------------------------------------------------------------------------------
  server.registerTool('get_static_formats', {
    title: 'Get static formats',
    description: 'Kanvas\'s catalogue of tested static ad formats (designs for image ads: their copy slots, variants, rules, sizes), and which are on for the organisation (only those can go on a shoot, by their SF code). Nobody makes or proposes formats: new ones come when Kanvas has tested them. With `format`, one format in full with its example ad shown to you as an image.',
    inputSchema: z.object({
      format: z.string().max(40).optional().describe('A format\'s SF code or catalogue id (e.g. sale-banner), to see it in full with its example ad'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: true }
  }, guarded(async ({ format }: { format?: string, organisation?: string }, org, db): Promise<ToolResult> => {
    const rows = check(await db.from('static_formats').select('*').order('code')) ?? []
    const rowOf = (id: string) => rows.find(row => row.catalogue_id === id) ?? null
    if (format) {
      const entry = catalogueOf(rows, format)
      const row = rowOf(entry.id)
      const exampleUrl = link(catalogueExampleUrl(entry))
      const { shown } = await referenceImages([{ number: 1, url: exampleUrl, path: entry.example }])
      const result = text({
        organisation: org.name,
        ...describeCatalogue(entry, row),
        example_ad: exampleUrl,
        images: shown.length ? 'The example ad below is what Kanvas makes in this format.' : 'The example ad couldn\'t be shown: open example_ad.'
      })
      return { content: [...result.content, ...shown] }
    }
    const untested = rows.filter(row => !row.catalogue_id)
    return text({
      organisation: org.name,
      catalogue_version: KANVAS_CATALOGUE_VERSION,
      static_formats: KANVAS_CATALOGUE.map(entry => {
        const { slots, rules: _rules, ...rest } = describeCatalogue(entry, rowOf(entry.id))
        return { ...rest, slots: slots.map(slot => slot.key) }
      }),
      ...(untested.length ? { untested: `${untested.map(row => `${row.code} ${row.name}`).join(', ')}: from before the catalogue, archived. A draft shoot with one has to take it off to be planned.` } : {}),
      variants: STATIC_VARIANT_LABELS,
      note: 'Pass `format` to see one in full with its example ad. Only formats that are on can go on a shoot.'
    })
  }))

  server.registerTool('turn_on_static_format', {
    title: 'Turn on static format',
    description: 'Turn on one of Kanvas\'s tested static formats for the organisation (an admin\'s job), so shoots can add it: it gets an SF code. Confirm with the person first.',
    inputSchema: z.object({
      format: z.string().min(2).max(40).describe('The catalogue id (e.g. sale-banner) or SF code, from get_static_formats'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async ({ format }: { format: string, organisation?: string }, org, db) => {
    const rows = check(await db.from('static_formats').select('*')) ?? []
    const entry = catalogueOf(rows, format)
    const row = await turnOnCatalogueFormat(db, entry.id, async () => {
      const response = await fetch(link(catalogueExampleUrl(entry)), { signal: AbortSignal.timeout(20_000) }).catch(() => null)
      return response?.ok ? await response.blob() : null
    })
    return text({ turned_on: entry.name, code: row.code, organisation: org.name, link: formatLink() })
  }))

  server.registerTool('turn_off_static_format', {
    title: 'Turn off static format',
    description: 'Turn off a static format for the organisation: no new shoot can add it; shoots that have it keep it. Confirm with the person first.',
    inputSchema: z.object({
      format: z.string().min(2).max(40).describe('The catalogue id or SF code'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: true }
  }, guarded(async ({ format }: { format: string, organisation?: string }, org, db) => {
    const rows = check(await db.from('static_formats').select('*')) ?? []
    const entry = catalogueOf(rows, format)
    if (!rows.some(row => row.catalogue_id === entry.id && !row.archived)) return failure(`${entry.name} isn't on.`)
    await turnOffCatalogueFormat(db, entry.id)
    return text({ turned_off: entry.name, organisation: org.name, link: formatLink() })
  }))

  // --- brand kits ----------------------------------------------------------------------------------
  async function brandByName(db: ConnectorDb, brand: string) {
    const rows = check(await db.from('brands').select('id, name, org_id')) ?? []
    const row = rows.find(entry => entry.id === brand.trim()) ?? rows.find(entry => same(entry.name, brand))
    if (!row) throw new Error(`There's no brand "${brand}". Use a name or id from list_brands.`)
    return row
  }

  async function describeKit(db: ConnectorDb, brand: { id: string, name: string }) {
    const kit = parseBrandKit(check(await db.from('brand_kits').select('*').eq('brand_id', brand.id).maybeSingle()))
    const files = await signedBrandKitFiles(db, [...kit.logos.map(logo => logo.path), ...kit.fonts.flatMap(font => font.file ? [font.file] : [])])
    return {
      brand: brand.name,
      colors: kit.colors,
      fonts: kit.fonts.map(font => ({ role: font.role, family: font.family, file_uploaded: !!font.file })),
      logos: kit.logos.map(logo => ({ use: logo.use, url: files[logo.path] })),
      style_notes: kit.style_notes,
      rules: kit.rules,
      dropbox_folder: kit.dropbox_path,
      note: 'Logo and font files are uploaded by a person on the brand page; packshots go in the brand\'s Dropbox _kit/packshots folder.',
      link: link(paths.brand(brand.id))
    }
  }

  server.registerTool('get_brand_kit', {
    title: 'Get brand kit',
    description: 'A brand\'s design kit for static ads: its colours, fonts, logos, style notes and always/never rules.',
    inputSchema: z.object({ brand: z.string().min(1).max(120).describe('The brand\'s name or id (list_brands)'), organisation: organisationArg }),
    annotations: { readOnlyHint: true }
  }, guarded(async ({ brand }: { brand: string, organisation?: string }, org, db) =>
    text({ organisation: org.name, ...await describeKit(db, await brandByName(db, brand)) })))

  server.registerTool('update_brand_kit', {
    title: 'Update brand kit',
    description: 'Change a brand\'s design kit: colours, fonts by family name, style notes and always/never rules. A list you pass replaces that list. Logo and font files stay a person\'s upload on the brand page.',
    inputSchema: z.object({
      brand: z.string().min(1).max(120).describe('The brand\'s name or id (list_brands)'),
      colors: z.array(z.object({ name: z.string().max(60).optional(), hex: z.string().max(9).describe('e.g. #ff6600') })).max(12).optional(),
      fonts: z.array(z.object({ role: z.enum(KIT_FONT_ROLES), family: z.string().min(1).max(120).describe('e.g. Inter') })).max(2).optional()
        .describe('At most one headline and one body font. A font whose family stays the same keeps its uploaded file.'),
      style_notes: z.string().max(4000).nullable().optional().describe('How its ads should look and feel'),
      rules: rulesInput.optional(),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async (input: {
    brand: string, colors?: { name?: string, hex: string }[], fonts?: { role: 'headline' | 'body', family: string }[],
    style_notes?: string | null, rules?: { always?: string[], never?: string[] }, organisation?: string
  }, org, db) => {
    const brand = await brandByName(db, input.brand)
    const current = parseBrandKit(check(await db.from('brand_kits').select('*').eq('brand_id', brand.id).maybeSingle()))
    const changes: BrandKitInput = {}
    if (input.colors !== undefined) changes.colors = input.colors
    if (input.fonts !== undefined) {
      changes.fonts = input.fonts.map((font) => {
        const was = current.fonts.find(entry => entry.role === font.role)
        return { role: font.role, family: font.family, file: was && same(was.family, font.family) ? was.file : null }
      })
    }
    if (input.style_notes !== undefined) changes.style_notes = input.style_notes
    if (input.rules !== undefined) changes.rules = { ...current.rules, ...input.rules }
    if (!Object.keys(changes).length) return failure('Nothing to change: pass colours, fonts, style notes or rules.')
    await saveBrandKit(db, brand.id, changes)
    return text({ updated: 'brand kit', organisation: org.name, changed: Object.keys(changes), ...await describeKit(db, brand) })
  }))

  // --- a shoot's static copy -------------------------------------------------------------------------
  async function loadShoot(db: ConnectorDb, code: string): Promise<LoadedShoot> {
    const bundle = await loadShootBundle(db, code.trim().toUpperCase())
    if (!bundle) throw new Error(`There's no shoot ${code}. Use a code from list_shoots.`)
    return bundle
  }
  const statics = (bundle: LoadedShoot) => bundle.statics ?? { formats: [], copies: [], stills: [], features: [] }

  function namedIn<T extends { id: string, name: string }>(rows: T[], name: string | null | undefined, what: string): string | null | undefined {
    if (name === undefined) return undefined
    if (name === null || !name.trim()) return null
    const row = rows.find(entry => same(entry.name, name) || entry.id === name)
    if (!row) throw new Error(`There's no ${what} "${name}" on this shoot. It has ${rows.map(entry => entry.name).join(', ') || 'none'}.`)
    return row.id
  }

  function describeCopy(bundle: LoadedShoot, copy: Row<'static_copies'>) {
    const format = statics(bundle).formats.find(entry => entry.id === copy.static_format_id)
    const slots = parseCopySlots(copy.slots)
    const channels = copyChannels(bundle.channels, copy)
    const unfilled = [...new Set(channels.flatMap(channel => renderCopy(slots, copyContext(bundle, channel)).unfilled))]
    return {
      code: copy.code,
      id: copy.id,
      format: format?.code ?? null,
      slots: slots.map(slot => ({ slot: slot.slot, text: slot.text, alternates: slot.alternates.map(alt => alt.text) })),
      for_channel: copy.cast_channel_id ? bundle.channels.find(channel => channel.id === copy.cast_channel_id)?.name ?? null : 'every channel',
      person: bundle.people.find(person => person.id === copy.person_id)?.name ?? null,
      feature: statics(bundle).features?.find(feature => feature.id === copy.feature_id)?.name ?? null,
      missing: format ? copyGaps(parseStaticSlots(format.slots), slots) : [],
      unfilled_slots: unfilled.length ? unfilled : undefined,
      wordings: copyCombinations(slots),
      ai_draft: copy.tags.includes(AI_DRAFT_TAG) || undefined,
      tags: copy.tags.filter(tag => tag !== AI_DRAFT_TAG),
      notes: copy.notes
    }
  }

  /** feature, channel and person names → the copy's columns */
  function copyRefs(bundle: LoadedShoot, input: { feature?: string | null, channel?: string | null, person?: string | null }) {
    const features = (statics(bundle).features ?? []).map(feature => ({ id: feature.id, name: feature.name }))
    return {
      feature_id: namedIn(features, input.feature, 'feature of the product'),
      cast_channel_id: namedIn(bundle.channels, input.channel, 'channel'),
      person_id: namedIn(bundle.people, input.person, 'person')
    }
  }

  const copyArgs = {
    feature: z.string().max(120).nullable().optional().describe('The product feature it\'s about, by name (null: none)'),
    channel: z.string().max(120).nullable().optional().describe('Only for this channel of the shoot, by name (null: every channel)'),
    person: z.string().max(120).nullable().optional().describe('Who wrote it or whose words it is, by name (null: nobody in particular)'),
    tags: z.array(z.string().min(1).max(40)).max(8).optional(),
    notes: z.string().max(2000).nullable().optional()
  }

  server.registerTool('add_static_copy', {
    title: 'Add static copy',
    description: `Write copy for one of a draft shoot's static formats: text for each of the format's slots (get_static_formats lists them, with how many words each fits and what to write), with other wordings to mix. Gets the next code (A01…) and the tag "${AI_DRAFT_TAG}" until a person saves it. Follow the voice, script rules and claims as for scripts; slots like {{brand}} fill per channel.`,
    inputSchema: z.object({
      shoot: shootArg,
      format: z.string().min(2).max(20).describe('The static format code on the shoot, e.g. SF03 (update_shoot add_static_formats puts one on)'),
      slots: z.array(copySlotInput).min(1).max(12),
      ...copyArgs,
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async (input: { shoot: string, format: string, slots: CopySlotArg[], feature?: string | null, channel?: string | null, person?: string | null, tags?: string[], notes?: string | null, organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, input.shoot)
    const format = statics(bundle).formats.find(entry => same(entry.code, input.format))
    if (!format) return failure(`${input.format.toUpperCase()} isn't on ${bundle.shoot.code}. Its static formats are ${statics(bundle).formats.map(entry => entry.code).join(', ') || 'none yet (update_shoot add_static_formats)'}.`)
    const row = await saveStaticCopy(db, bundle, {
      static_format_id: format.id,
      slots: input.slots,
      ...copyRefs(bundle, input),
      tags: withDraftTag(input.tags),
      notes: input.notes ?? null
    })
    const after = await loadShoot(db, bundle.shoot.code)
    return text({ added: 'static copy', organisation: org.name, shoot: after.shoot.code, ...describeCopy(after, row), link: staticsLink(after.shoot.code) })
  }))

  server.registerTool('update_static_copy', {
    title: 'Update static copy',
    description: 'Change a draft shoot\'s static copy: the text and other wordings of the slots you pass (others stay), its feature, channel, person, tags or notes; or remove it (confirm with the person first).',
    inputSchema: z.object({
      shoot: shootArg,
      copy: z.string().min(2).max(10).describe('The copy\'s code, e.g. A02'),
      slots: z.array(copySlotInput).max(12).optional().describe('Slots to change; a slot with empty text is cleared (if it isn\'t required)'),
      ...copyArgs,
      remove: z.boolean().optional().describe('true removes the copy'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: true }
  }, guarded(async (input: { shoot: string, copy: string, slots?: CopySlotArg[], feature?: string | null, channel?: string | null, person?: string | null, tags?: string[], notes?: string | null, remove?: boolean, organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, input.shoot)
    const copy = statics(bundle).copies.find(entry => same(entry.code, input.copy))
    if (!copy) return failure(`${bundle.shoot.code} has no copy ${input.copy.toUpperCase()}. get_shoot lists its static copy.`)
    if (input.remove) {
      await removeStaticCopy(db, bundle, copy.id)
      return text({ removed: copy.code, organisation: org.name, shoot: bundle.shoot.code, link: staticsLink(bundle.shoot.code) })
    }
    const changes: StaticCopyInput = copyRefs(bundle, input)
    for (const key of Object.keys(changes) as (keyof typeof changes)[]) if (changes[key] === undefined) delete changes[key]
    if (input.slots?.length) {
      const merged = new Map(parseCopySlots(copy.slots).map(slot => [slot.slot, { slot: slot.slot, text: slot.text, alternates: slot.alternates.map(alt => alt.text) }]))
      for (const slot of input.slots) merged.set(slot.slot.trim(), { slot: slot.slot.trim(), text: slot.text, alternates: slot.alternates ?? merged.get(slot.slot.trim())?.alternates ?? [] })
      changes.slots = [...merged.values()]
    }
    if (input.tags !== undefined) changes.tags = copy.tags.includes(AI_DRAFT_TAG) ? withDraftTag(input.tags) : input.tags
    if (input.notes !== undefined) changes.notes = input.notes
    if (!Object.keys(changes).length) return failure('Nothing to change: pass what should change, or remove: true.')
    const row = await saveStaticCopy(db, bundle, changes, copy.id)
    const after = await loadShoot(db, bundle.shoot.code)
    return text({ updated: 'static copy', organisation: org.name, shoot: after.shoot.code, changed: Object.keys(changes), ...describeCopy(after, row), link: staticsLink(after.shoot.code) })
  }))

  // --- a shoot's stills --------------------------------------------------------------------------------
  function describeStills(bundle: LoadedShoot) {
    return statics(bundle).stills.map(still => ({
      id: still.id,
      kind: still.kind,
      description: still.description,
      feature: statics(bundle).features?.find(feature => feature.id === still.feature_id)?.name ?? null,
      photos_wanted: still.count,
      photos_taken: still.photos_filmed,
      status: still.status
    }))
  }
  const featureId = (bundle: LoadedShoot, name: string | null | undefined) =>
    namedIn((statics(bundle).features ?? []).map(feature => ({ id: feature.id, name: feature.name })), name, 'feature of the product')

  server.registerTool('add_still_shots', {
    title: 'Add still shots',
    description: 'Add photos to take on a draft shoot for its static ads: product stills (taken on each channel) and avatar stills (of each person). Formats with product or person variants need them.',
    inputSchema: z.object({
      shoot: shootArg,
      stills: z.array(z.object({
        kind: stillKindInput,
        description: z.string().min(1).max(500).describe('What to photograph, e.g. "The pack on a kitchen counter, label to camera"'),
        feature: z.string().max(120).optional().describe('A product still about one feature, by name'),
        count: z.number().int().min(1).max(20).optional().describe('How many photos to take (default 3)')
      })).min(1).max(20),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async (input: { shoot: string, stills: { kind: StillKind, description: string, feature?: string, count?: number }[], organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, input.shoot)
    await addStillShots(db, bundle, input.stills.map(still => ({ kind: still.kind, description: still.description, count: still.count, feature_id: featureId(bundle, still.feature) ?? null })))
    const after = await loadShoot(db, bundle.shoot.code)
    return text({ added: input.stills.length, organisation: org.name, shoot: after.shoot.code, stills: describeStills(after), link: staticsLink(after.shoot.code) })
  }))

  server.registerTool('update_still_shots', {
    title: 'Update still shots',
    description: 'Change a shoot\'s stills: what to photograph, the feature, or how many photos. Only what you pass changes.',
    inputSchema: z.object({
      shoot: shootArg,
      stills: z.array(z.object({
        id: z.string().uuid().describe('The still\'s id (get_shoot)'),
        description: z.string().min(1).max(500).optional(),
        feature: z.string().max(120).nullable().optional().describe('A feature by name; null clears'),
        count: z.number().int().min(1).max(20).optional()
      })).min(1).max(20),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async (input: { shoot: string, stills: { id: string, description?: string, feature?: string | null, count?: number }[], organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, input.shoot)
    for (const still of input.stills) {
      await updateStillShot(db, bundle, still.id, { description: still.description, count: still.count, feature_id: featureId(bundle, still.feature) })
    }
    const after = await loadShoot(db, bundle.shoot.code)
    return text({ updated: input.stills.length, organisation: org.name, shoot: after.shoot.code, stills: describeStills(after), link: staticsLink(after.shoot.code) })
  }))

  server.registerTool('remove_still_shots', {
    title: 'Remove still shots',
    description: 'Take stills off a draft shoot\'s list. Confirm with the person first.',
    inputSchema: z.object({
      shoot: shootArg,
      ids: z.array(z.string().uuid()).min(1).max(50).describe('The stills\' ids (get_shoot)'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: true }
  }, guarded(async (input: { shoot: string, ids: string[], organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, input.shoot)
    const unknown = input.ids.filter(id => !statics(bundle).stills.some(still => still.id === id))
    if (unknown.length) return failure(`These aren't stills on ${bundle.shoot.code}: ${unknown.join(', ')}. get_shoot lists them.`)
    await removeStillShots(db, bundle, input.ids)
    const after = await loadShoot(db, bundle.shoot.code)
    return text({ removed: input.ids.length, organisation: org.name, shoot: after.shoot.code, stills: describeStills(after), link: staticsLink(after.shoot.code) })
  }))
}

/** A shoot's statics as get_shoot shows them. */
export function shootStaticsSummary(bundle: LoadedShoot, link: string) {
  const statics = bundle.statics
  if (!statics?.formats.length && !statics?.stills.length) {
    return { formats: [], note: 'No static formats yet: update_shoot add_static_formats puts them on (get_static_formats lists them).' }
  }
  const feature = (id: string | null) => statics.features?.find(entry => entry.id === id)?.name ?? null
  return {
    formats: statics.formats.map(format => ({ code: format.code, name: format.name, variants: format.variants, slots: parseStaticSlots(format.slots).map(slot => slot.key) })),
    copy: statics.copies.map((copy) => {
      const slots = parseCopySlots(copy.slots)
      return {
        code: copy.code,
        format: statics.formats.find(format => format.id === copy.static_format_id)?.code ?? null,
        slots: slots.map(slot => ({ slot: slot.slot, text: slot.text, alternates: slot.alternates.length ? slot.alternates.map(alt => alt.text) : undefined })),
        for_channel: copy.cast_channel_id ? bundle.channels.find(channel => channel.id === copy.cast_channel_id)?.name ?? null : undefined,
        feature: feature(copy.feature_id) ?? undefined,
        ai_draft: copy.tags.includes(AI_DRAFT_TAG) || undefined
      }
    }),
    stills: statics.stills.map(still => ({ id: still.id, kind: still.kind, description: still.description, feature: feature(still.feature_id) ?? undefined, photos_wanted: still.count, photos_taken: still.photos_filmed })),
    wording_mixes: bundle.shoot.static_wording_variations,
    batch_size_pct: Math.round(Number(bundle.shoot.static_submission_rate) * 1000) / 10,
    link
  }
}
