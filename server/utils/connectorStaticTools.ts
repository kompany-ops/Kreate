import * as z from 'zod/v4'
import type { Row } from '#shared/types/models'
import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { BrandKitInput, StaticCopyInput, StaticFormatInput } from '#shared/utils/staticPlan'
import type { StillKind } from '#shared/utils/statics'
import type { ShootToolKit } from './connectorShootTools'
import type { ConnectorDb, ToolResult } from './connectorTools'

// The AI connector's static ad tools (docs/spec-statics.md §9): the Library's static formats (with
// their example ads shown to the AI as images), a brand's design kit, and a draft shoot's static
// copy and stills. Each goes through the same shared code as the app (shared/utils/staticPlan.ts),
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

/** Hosts an example ad's URL may not point at: this machine and private networks. */
function privateHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true
  if (host === '::1' || host === '::' || /^f[cd][0-9a-f]{2}:/.test(host) || host.startsWith('fe80:')) return true
  const ip = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/)
  if (!ip) return false
  const [a, b] = [Number(ip[1]), Number(ip[2])]
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
}

/** An example ad from a URL the AI gave: an image or PDF, at most 20 MB. */
async function fetchReference(url: string): Promise<{ blob: Blob, type: string }> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`"${url}" isn't a web address.`)
  }
  if (!['https:', 'http:'].includes(parsed.protocol) || privateHost(parsed.hostname)) throw new Error(`Kreate can't fetch ${url}: give a public http(s) link to the image.`)
  const response = await fetch(parsed, { redirect: 'follow', signal: AbortSignal.timeout(20_000) }).catch(() => null)
  if (!response) throw new Error(`Couldn't reach ${url}.`)
  if (response.url && privateHost(new URL(response.url).hostname)) throw new Error(`Kreate can't fetch ${url}: it leads somewhere private.`)
  if (!response.ok) throw new Error(`Couldn't fetch ${url} (${response.status}).`)
  const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (!STATIC_REFERENCE_TYPES[type]) throw new Error(`${url} isn't an image Kreate takes (${type || 'unknown type'}): use a PNG, JPG, WebP, GIF or PDF link, not a web page.`)
  if (Number(response.headers.get('content-length')) > MAX_STATIC_REFERENCE_BYTES) throw new Error(`${url} is over 20 MB.`)
  const buffer = await response.arrayBuffer()
  if (buffer.byteLength > MAX_STATIC_REFERENCE_BYTES) throw new Error(`${url} is over 20 MB.`)
  return { blob: new Blob([buffer], { type }), type }
}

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

const slotInput = z.object({
  label: z.string().min(1).max(80).describe('What the slot is, e.g. Headline, Note body, Button'),
  key: z.string().max(60).optional().describe('Its key in copy, lowercase snake case (made from the label if left out)'),
  max_words: z.number().int().min(1).max(200).nullable().optional().describe('The most words it fits'),
  guidance: z.string().max(1000).nullable().optional().describe('What to write in it'),
  example: z.string().max(1000).nullable().optional().describe('An example, as it reads on the ad'),
  required: z.boolean().optional().describe('Every copy must fill it (default true)')
})
const rulesInput = z.object({
  always: z.array(z.string().min(1).max(300)).max(20).optional().describe('What every ad in it must do'),
  never: z.array(z.string().min(1).max(300)).max(20).optional().describe('What no ad in it may do')
})
const formatInputs = {
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional().describe('What the ad looks like: layout, what\'s on it'),
  mechanism: z.string().max(2000).nullable().optional().describe('Why it works: what makes people stop and read'),
  slots: z.array(slotInput).min(1).max(12).optional().describe('Every piece of copy it takes, in order, replacing the current ones'),
  variants: z.array(z.enum(STATIC_VARIANTS)).min(1).max(4).optional()
    .describe('What it can be made with: text (copy only), text_product (with the product), text_avatar (with a person), text_product_avatar (both). Replaces the current list.'),
  rules: rulesInput.optional().describe('Always and never rules for the design; a list you pass replaces that list'),
  plate: z.boolean().optional().describe('true: the AI renders a background plate and Kanvas sets the rest over it'),
  text_render: z.enum(['ai', 'overlay']).optional().describe('ai: the image AI draws the text; overlay: Kanvas sets the text over the image in the brand\'s fonts. For an iPhone screen use template instead.'),
  template: z.enum(STATIC_TEMPLATES).nullable().optional().describe('Make it one of Kanvas\'s built-in iPhone screens, drawn by code with no image AI and no example ad needed: ios-notes (a Notes page: title, body; text only), ios-airdrop (an AirDrop request with the product photo: sender; with the product only), ios-messages (an iMessage conversation: contact, thread, where the thread is one message per line starting them: or me:, and a line [photo] is a picture of the product; text or with the product). It sets the slots, variants and sizes (9x16), so don\'t pass those. null: back to the image AI.'),
  sizes: z.array(z.enum(STATIC_SIZES)).min(1).max(3).optional().describe('Sizes to render: 4x5, 1x1, 9x16'),
  tags: z.array(z.string().min(1).max(40)).max(12).optional(),
  notes: z.string().max(4000).nullable().optional()
}
type FormatArgs = Omit<StaticFormatInput, 'rules' | 'reference_images' | 'code'> & { rules?: { always?: string[], never?: string[] }, organisation?: string }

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
  const formatLink = (id: string) => link(`/library?tab=statics&open=${id}`)
  const staticsLink = (code: string) => link(`${paths.shoot(code)}?tab=statics`)

  async function formatByCode(db: ConnectorDb, code: string) {
    const row = check(await db.from('static_formats').select('*').eq('code', code.trim().toUpperCase()).maybeSingle())
    if (!row) throw new Error(`There's no static format ${code.toUpperCase()}. get_static_formats lists them.`)
    return row
  }

  async function describeFormat(db: ConnectorDb, row: Row<'static_formats'>) {
    const refs = parseStaticReferences(row.reference_images)
    const urls = await signedStaticReferences(db, refs.map(ref => ref.path))
    return {
      code: row.code,
      name: row.name,
      description: row.description,
      mechanism: row.mechanism,
      slots: parseStaticSlots(row.slots),
      variants: row.variants,
      rules: parseStaticRules(row.rules),
      plate: row.plate,
      text_render: row.text_render,
      ...(row.template ? { template: row.template } : {}),
      sizes: row.sizes,
      tags: row.tags,
      ai_draft: row.tags.includes(AI_DRAFT_TAG),
      notes: row.notes,
      archived: row.archived,
      references: refs.map((ref, index) => ({ number: index + 1, file: ref.path.split('.').pop(), source_url: ref.source_url, url: urls[ref.path], path: ref.path })),
      link: formatLink(row.id)
    }
  }

  /** Store each URL as an example ad of the format; what couldn't be fetched comes back as notes. */
  async function addReferences(db: ConnectorDb, row: Row<'static_formats'>, urls: string[]) {
    const problems: string[] = []
    let added = 0
    for (const url of urls) {
      try {
        const { blob, type } = await fetchReference(url)
        await addStaticReference(db, row, blob, type, url)
        added++
      } catch (caught) {
        problems.push(caught instanceof Error ? caught.message : `Couldn't add ${url}.`)
      }
    }
    return { added, problems }
  }

  const formatColumns = (input: FormatArgs, current?: Row<'static_formats'>): StaticFormatInput => ({
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.mechanism !== undefined ? { mechanism: input.mechanism } : {}),
    ...(input.slots !== undefined ? { slots: input.slots } : {}),
    ...(input.variants !== undefined ? { variants: input.variants } : {}),
    ...(input.rules !== undefined ? { rules: { ...parseStaticRules(current?.rules), ...input.rules } } : {}),
    ...(input.plate !== undefined ? { plate: input.plate } : {}),
    ...(input.text_render !== undefined ? { text_render: input.text_render } : {}),
    ...(input.template !== undefined ? { template: input.template } : {}),
    ...(input.sizes !== undefined ? { sizes: input.sizes } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {})
  })

  // --- static formats ------------------------------------------------------------------------------
  server.registerTool('get_static_formats', {
    title: 'Get static formats',
    description: 'The Library\'s static ad formats (designs for image ads: their copy slots, variants, rules, sizes). With `format`, one format in full with its example ads shown to you as images, so you can see what it looks like.',
    inputSchema: z.object({
      format: z.string().max(20).optional().describe('A static format code, e.g. SF03, to see it in full with its example ads'),
      archived: z.boolean().optional().describe('true: include archived formats'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: true }
  }, guarded(async ({ format, archived }: { format?: string, archived?: boolean, organisation?: string }, org, db): Promise<ToolResult> => {
    if (format) {
      const row = await formatByCode(db, format)
      const described = await describeFormat(db, row)
      const { shown, skipped } = await referenceImages(described.references)
      const result = text({
        organisation: org.name,
        ...described,
        references: described.references.map(({ path: _path, ...ref }) => ref),
        images: shown.length
          ? `The ${shown.length} example ad${shown.length === 1 ? '' : 's'} below ${shown.length === 1 ? 'is' : 'are'} references ${described.references.filter(ref => !skipped.includes(ref.number)).map(ref => ref.number).join(', ')}, in order.`
          : 'No example ads to show.',
        ...(skipped.length ? { not_shown: `Reference${skipped.length === 1 ? '' : 's'} ${skipped.join(', ')} (a PDF, too large, or past the first ${MAX_SHOWN_IMAGES}): open the url to see ${skipped.length === 1 ? 'it' : 'them'}.` } : {})
      })
      return { content: [...result.content, ...shown] }
    }
    let query = db.from('static_formats').select('id, code, name, description, variants, sizes, text_render, template, plate, tags, archived, slots, reference_images').order('code')
    if (!archived) query = query.eq('archived', false)
    const rows = check(await query) ?? []
    return text({
      organisation: org.name,
      static_formats: rows.map(row => ({
        code: row.code,
        name: row.name,
        description: row.description,
        variants: row.variants,
        sizes: row.sizes,
        text_render: row.text_render,
        ...(row.template ? { template: row.template } : {}),
        plate: row.plate,
        slots: parseStaticSlots(row.slots).map(slot => slot.key),
        example_ads: parseStaticReferences(row.reference_images).length,
        tags: row.tags,
        ...(row.archived ? { archived: true } : {}),
        link: formatLink(row.id)
      })),
      variants: STATIC_VARIANT_LABELS,
      note: 'Pass `format` to see one in full with its example ads.'
    })
  }))

  server.registerTool('add_static_format', {
    title: 'Add static format',
    description: `Add a static ad format to the Library, tagged "${AI_DRAFT_TAG}" for a person to review: its name, what it looks like and why it works, its copy slots, variants, rules, sizes, and example ads as image links (Kreate fetches and stores them). Check get_static_formats first: if it's close to one already there, suggest changing that one (update_static_format) instead of adding a near-duplicate.`,
    inputSchema: z.object({
      ...formatInputs,
      name: z.string().min(1).max(120),
      slots: formatInputs.slots.unwrap(),
      variants: formatInputs.variants.unwrap(),
      reference_urls: z.array(z.string().url().max(2000)).max(10).optional().describe('Example ads: direct links to the images (PNG, JPG, WebP, GIF) or PDFs'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
  }, guarded(async (input: FormatArgs & { name: string, reference_urls?: string[] }, org, db) => {
    const named = check(await db.from('static_formats').select('code, name').ilike('name', input.name.trim()).maybeSingle())
    if (named) return failure(`There's already a static format called ${named.name} (${named.code}). Change it with update_static_format, or give this one another name.`)
    const row = await saveStaticFormat(db, { ...formatColumns(input), tags: withDraftTag(input.tags) })
    const { added, problems } = await addReferences(db, row, input.reference_urls ?? [])
    await db.rpc('post_ai_drafts_event', { p_kind: 'static formats', p_count: 1 })
    const saved = check(await db.from('static_formats').select('*').eq('id', row.id).single())!
    const { references, ...described } = await describeFormat(db, saved)
    return text({
      added: 'static format',
      organisation: org.name,
      ...described,
      example_ads: references.length,
      ...(input.reference_urls?.length ? { references_added: added } : {}),
      ...(problems.length ? { problems } : {}),
      review: `It's in Kreate's Library under Statics, tagged "${AI_DRAFT_TAG}".`
    })
  }))

  server.registerTool('update_static_format', {
    title: 'Update static format',
    description: 'Change a static format: any of its fields, its example ads (add by image link, remove by number from get_static_formats), or archive or restore it. Only what you pass changes. Shoots already planned keep the format as it was planned. Confirm with the person before archiving it or removing example ads.',
    inputSchema: z.object({
      format: z.string().min(2).max(20).describe('The static format code, e.g. SF03'),
      ...formatInputs,
      add_reference_urls: z.array(z.string().url().max(2000)).max(10).optional().describe('More example ads: direct image or PDF links'),
      remove_references: z.array(z.number().int().min(1)).max(20).optional().describe('Example ads to remove, by number (get_static_formats)'),
      archived: z.boolean().optional().describe('true archives it (no new shoots can use it), false restores it'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
  }, guarded(async (input: FormatArgs & { format: string, add_reference_urls?: string[], remove_references?: number[], archived?: boolean }, org, db) => {
    const current = await formatByCode(db, input.format)
    const fields: StaticFormatInput = formatColumns(input, current)
    if (input.name?.trim()) {
      const named = check(await db.from('static_formats').select('code, name').neq('id', current.id).ilike('name', input.name.trim()).maybeSingle())
      if (named) return failure(`${named.code} is already called ${named.name}.`)
    }
    if (input.tags !== undefined) {
      fields.tags = current.tags.includes(AI_DRAFT_TAG) ? withDraftTag(input.tags) : input.tags
    }
    if (input.archived !== undefined) fields.archived = input.archived
    const refs = parseStaticReferences(current.reference_images)
    if (input.remove_references?.length) {
      const wrong = input.remove_references.filter(number => number > refs.length)
      if (wrong.length) return failure(`${current.code} has ${refs.length} example ad${refs.length === 1 ? '' : 's'}: there's no ${wrong.join(', ')}.`)
      fields.reference_images = refs.filter((_ref, index) => !input.remove_references!.includes(index + 1))
    }
    if (!Object.keys(fields).length && !input.add_reference_urls?.length) return failure('Nothing to change: pass what should change.')
    let row = Object.keys(fields).length ? await saveStaticFormat(db, fields, current.id) : current
    const { added, problems } = await addReferences(db, row, input.add_reference_urls ?? [])
    if (added) row = await formatByCode(db, row.code)
    const { references, ...described } = await describeFormat(db, row)
    return text({
      updated: 'static format',
      organisation: org.name,
      changed: [...Object.keys(fields), ...(added ? ['example ads added'] : [])],
      ...described,
      example_ads: references.length,
      ...(problems.length ? { problems } : {})
    })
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
