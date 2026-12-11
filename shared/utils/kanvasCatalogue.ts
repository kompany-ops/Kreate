// The Kanvas catalogue (docs/contract-kanvas.md §9, Joe 2026-12-11): the static formats Kanvas has
// tested, the only ones an organisation can use. Kanvas owns docs/kanvas-catalogue.json and adds a
// format only once it passes its quality bar; Kreate copies the file (tests/kanvasContract.test.ts
// checks the copies match). Nobody makes or proposes their own formats: an organisation turns
// catalogue formats on, which gives it a static_formats row (SF##, catalogue_id) whose definition is
// always the catalogue's (catalogueRow), so a catalogue update reaches every organisation's formats
// without editing them. An AI format's example ad (in public/kanvas/) is stored as its reference
// when it's turned on, so the manifest can hand it to Kanvas as for any format.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '../types/database.types'
import type { Row } from '../types/models'
import type { StaticRules, StaticSize, StaticSlot, StaticTemplate, StaticTextRender, StaticVariant } from './statics'
import { nextStaticFormatCode } from './statics'
import catalogueFile from '../../docs/kanvas-catalogue.json'

export interface CatalogueFormat {
  /** stable: what an organisation's format is linked by (static_formats.catalogue_id) */
  id: string
  name: string
  description: string
  mechanism: string
  text_render: StaticTextRender
  template: StaticTemplate | null
  slots: StaticSlot[]
  variants: StaticVariant[]
  sizes: StaticSize[]
  rules: StaticRules
  plate: boolean
  /** the example ad's file, served from /kanvas/<example> */
  example: string
}

export const KANVAS_CATALOGUE_VERSION: number = catalogueFile.catalogue_version
export const KANVAS_CATALOGUE = catalogueFile.formats as CatalogueFormat[]

export const catalogueFormat = (id: string | null | undefined) => KANVAS_CATALOGUE.find(format => format.id === id) ?? null
/** where the Library shows a format's example ad from */
export const catalogueExampleUrl = (format: Pick<CatalogueFormat, 'example'>) => `/kanvas/${format.example}`
/** Made as: the image AI from the example ad, or one of Kanvas's iPhone screens drawn by code */
export const catalogueMadeAs = (format: Pick<CatalogueFormat, 'template'>) => format.template ? 'iPhone template' : 'AI'

/** The columns a catalogue format sets on an organisation's static format. */
export function catalogueColumns(format: CatalogueFormat) {
  return {
    name: format.name,
    description: format.description,
    mechanism: format.mechanism,
    text_render: format.text_render,
    template: format.template,
    slots: format.slots as unknown as Json,
    variants: [...format.variants],
    sizes: [...format.sizes],
    rules: format.rules as unknown as Json,
    plate: format.plate
  }
}

/**
 * An organisation's static format with its catalogue definition: the catalogue is the truth, so a
 * format Kanvas has changed reads as the catalogue has it. A row from before the catalogue (no
 * catalogue_id) comes back as it is: it's archived and untested.
 */
export function catalogueRow<T extends { catalogue_id?: string | null }>(row: T): T {
  const format = catalogueFormat(row.catalogue_id)
  if (!format) return row
  const columns = catalogueColumns(format)
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, key in columns ? columns[key as keyof typeof columns] : value])) as T
}

type Db = SupabaseClient<Database>
function check<T>(result: { data: T, error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

/**
 * Turn a catalogue format on for the organisation: its static format comes back if it was turned
 * off, or is made (the next SF##) with the example ad stored as its reference. `example` is the
 * example ad's image (the caller fetches /kanvas/<example>); a template needs none. Returns the row.
 */
export async function turnOnCatalogueFormat(db: Db, id: string, example: () => Promise<Blob | null>): Promise<Row<'static_formats'>> {
  const format = catalogueFormat(id)
  if (!format) throw new Error(`"${id}" isn't in Kanvas's catalogue. The formats are ${KANVAS_CATALOGUE.map(entry => entry.id).join(', ')}.`)
  const existing = check(await db.from('static_formats').select('*').eq('catalogue_id', id).maybeSingle())
  let row: Row<'static_formats'>
  if (existing) {
    row = check(await db.from('static_formats').update({ ...catalogueColumns(format), archived: false }).eq('id', existing.id).select('*').single())!
  } else {
    const codes = (check(await db.from('static_formats').select('code')) ?? []).map(entry => entry.code)
    row = check(await db.from('static_formats').insert({ ...catalogueColumns(format), catalogue_id: id, code: nextStaticFormatCode(codes) }).select('*').single())!
  }
  if (format.template) return row
  // the reference is only ever the catalogue's example ad (a format linked from before keeps none of its own)
  const stored = row.reference_images as { path?: string }[] | null
  if (Array.isArray(stored) && stored.length === 1 && stored[0]?.path === `${row.org_id}/${row.id}/${format.example}`) return row
  const blob = await example()
  if (!blob) return row
  const type = blob.type || 'image/png'
  const path = `${row.org_id}/${row.id}/${format.example}`
  const { error } = await db.storage.from('static-references').upload(path, blob, { contentType: type, cacheControl: '3600', upsert: true })
  if (error) throw new Error(error.message)
  return check(await db.from('static_formats').update({ reference_images: [{ path, source_url: null }] as unknown as Json }).eq('id', row.id).select('*').single())!
}

/** Turn a catalogue format off: no new shoot can use it (shoots that have it keep it). */
export async function turnOffCatalogueFormat(db: Db, id: string) {
  check(await db.from('static_formats').update({ archived: true }).eq('catalogue_id', id))
}
