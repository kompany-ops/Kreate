// Loads everything about one shoot. Used by the builder and shot sheet in the browser and by
// the Nitro export route, always with the caller's own Supabase client (so RLS applies).
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../types/database.types'
import type { Row } from '../types/models'
import type { BundleItem, BundleTreatment, ShootBundle } from './shootsheet'
import type { CalcInput, CalcSettings, CalcTreatment, ItemKind } from './calculator'
import { beatShow, brollChannelIds, brollWanted, isFilmed, isStandalone, recordingKey } from './shootsheet'
import { combinationsOf, combinedTreatment, needsBroll } from './klip'
import type { LibraryTick } from './brollLibrary'
import { libraryCoveredChannels } from './brollLibrary'
import { beatWordings, parseBeats } from './slots'
import { parseChannelSlots } from './orgProfile'
import type { BundleText } from './textVideos'
import { parseTextLines, parseTextShots } from './textVideos'

export interface LoadedShoot extends ShootBundle {
  shoot: Row<'shoots'>
  brand: Row<'brands'>
  product: Row<'products'>
  people: Row<'people'>[]
  channels: Row<'channels'>[]
  broll: BrollShot[]
  /** formats added to the plan by hand (VO formats are included separately, from the items) */
  plannedFormats: PlannedFormat[]
  /** every treatment a shoot can use, with whether this one has it off (shoots.treatments_off) */
  treatmentChoices: TreatmentChoice[]
}

export interface TreatmentChoice { id: string, name: string, description: string | null, off: boolean, /** it plays b-roll, so b-roll has to be filmed */ broll: boolean }

/** A b-roll shot with the product feature it's for (null = generic b-roll), and a text format's shot with its format. */
export type BrollShot = Row<'broll_shots'> & { feature: { slug: string, name: string } | null, text_format?: { code: string, name: string } | null }

export interface PlannedFormat {
  id: string
  code: string
  name: string
  description: string | null
  beats: string[]
  beat_descriptions: Record<string, string> | null
  beat_examples: Record<string, string> | null
  /** beat -> suggested b-roll shots */
  beat_broll: unknown
  /** modular or standalone */
  kind: string
  /** beat -> face or broll */
  beat_display: Record<string, string> | null
  source_url: string | null
}

export type ItemRow = Row<'shoot_items'> & {
  hook: { filming_notes: string | null, source_url: string | null, shoot_id: string | null, product_id: string | null, hook_type: { name: string } | null } | null
  cta: { source_url: string | null, shoot_id: string | null, product_id: string | null } | null
  body: {
    cast_channel_id: string | null
    hook_links: { hook_template_id: string }[]
    cta_links: { cta_template_id: string }[]
    title: string | null
    feature: { name: string, slug: string } | null
    person_id: string | null
    source_url: string | null
    format: {
      id: string, code: string, name: string, description: string | null, cta_modes: string[], beats: string[]
      beat_descriptions: Record<string, string> | null, beat_examples: Record<string, string> | null, beat_broll: unknown
      kind: string, beat_display: Record<string, string> | null, source_url: string | null
    } | null
  } | null
}

/** A shoot item with what it needs from its template (the shoots list uses it too, for estimates). */
export const ITEM_SELECT = `*,
  hook:hook_templates(filming_notes, source_url, shoot_id, product_id, hook_type:angles(name)),
  cta:cta_templates(source_url, shoot_id, product_id),
  body:body_templates(cast_channel_id, hook_links:vo_hook_links(hook_template_id), cta_links:vo_cta_links(cta_template_id), title, feature:product_features(name, slug), person_id, source_url, format:formats(id, code, name, description, cta_modes, beats, beat_descriptions, beat_examples, beat_broll, kind, beat_display, source_url))`

function unwrap<T>(result: { data: T | null, error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data as T
}

export function toBundleItem(row: ItemRow): BundleItem {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind as ItemKind,
    person_id: row.person_id,
    channel_id: row.channel_id,
    script_snapshot: row.script_snapshot,
    script_override: row.script_override,
    alternates: row.alternates ?? [],
    cta_mode: row.cta_mode,
    location: row.location,
    status: row.status,
    rating: row.rating === 'good' || row.rating === 'bad' ? row.rating : null,
    home: (row.hook?.shoot_id ?? row.cta?.shoot_id) ? 'shoot' : (row.hook?.product_id ?? row.cta?.product_id) ? 'product' : null,
    linked_hooks: row.body?.hook_links.map(link => link.hook_template_id) ?? [],
    linked_ctas: row.body?.cta_links.map(link => link.cta_template_id) ?? [],
    feature_slug: row.body?.feature?.slug ?? null,
    take_notes: row.take_notes,
    sort_order: row.sort_order,
    template_id: (row.hook_template_id ?? row.body_template_id ?? row.cta_template_id)!,
    hook_type: row.hook?.hook_type?.name ?? null,
    filming_notes: row.hook?.filming_notes ?? null,
    caption: row.caption,
    // a VO is known by the product feature it's about (older VOs by their title)
    title: row.body?.feature?.name ?? row.body?.title ?? null,
    writer_id: row.body?.person_id ?? null,
    cast_channel_id: row.body?.cast_channel_id ?? null,
    source_url: row.hook?.source_url ?? row.body?.source_url ?? row.cta?.source_url ?? null,
    format: row.body?.format ?? null
  }
}

export async function loadShootBundle(db: SupabaseClient<Database>, code: string): Promise<LoadedShoot | null> {
  const found = unwrap(
    await db.from('shoots').select('*, product:products(*, brand:brands(*))').eq('code', code).maybeSingle()
  ) as (Row<'shoots'> & { product: Row<'products'> & { brand: Row<'brands'> } }) | null
  if (!found) return null
  const { product: productWithBrand, ...shoot } = found
  const { brand, ...product } = productWithBrand

  const [people, channels, items, broll, links, planned, treatments, settings, staticFormats, staticCopies, stills, kit, features, libraryBroll, textFormats, texts] = await Promise.all([
    db.from('shoot_people').select('person:people(*)').eq('shoot_id', shoot.id),
    db.from('shoot_channels').select('channel:channels(*)').eq('shoot_id', shoot.id),
    db.from('shoot_items').select(ITEM_SELECT).eq('shoot_id', shoot.id).order('sort_order').order('created_at'),
    db.from('broll_shots').select('*, feature:product_features(slug, name)').eq('shoot_id', shoot.id).order('sort_order').order('created_at'),
    db.from('person_channels').select('person_id, channel_id'),
    db.from('shoot_formats').select('format:formats(id, code, name, description, beats, beat_descriptions, beat_examples, beat_broll, kind, beat_display, source_url)').eq('shoot_id', shoot.id),
    loadTreatmentRows(db),
    db.from('settings').select('channel_slots').limit(1).maybeSingle(),
    db.from('shoot_static_formats').select('format:static_formats(*)').eq('shoot_id', shoot.id),
    db.from('static_copies').select('*').eq('shoot_id', shoot.id).order('code'),
    db.from('still_shots').select('*').eq('shoot_id', shoot.id).order('sort_order').order('created_at'),
    db.from('brand_kits').select('*').eq('brand_id', brand.id).maybeSingle(),
    db.from('product_features').select('id, slug, name').eq('product_id', product.id).order('sort_order'),
    db.from('shoot_library_broll').select('id, shot_id, clip:broll_library(id, product_id, channel_id, any_channel, description, sections, feature_ids, archived, edited_path, raw_path, duration)').eq('shoot_id', shoot.id),
    db.from('shoot_text_formats').select('shots, sort_order, skipped_track_ids, format:text_formats(id, code, name, description, tracks:text_format_tracks(sort_order, track:music_tracks(id, title, path, duration, archived)))').eq('shoot_id', shoot.id),
    db.from('shoot_texts').select('*').eq('shoot_id', shoot.id).order('sort_order').order('created_at')
  ])

  const peopleRows = unwrap(people).map(row => row.person as Row<'people'>).sort((a, b) => a.name.localeCompare(b.name))
  const channelRows = unwrap(channels).map(row => row.channel as Row<'channels'>).sort((a, b) => a.name.localeCompare(b.name))
  const text = textBundle(unwrap(textFormats) as unknown as TextFormatRow[], unwrap(texts))
  const textFormatOf = new Map(text.formats.map(format => [format.id, { code: format.code, name: format.name }]))

  return {
    shoot,
    brand,
    product,
    people: peopleRows,
    channels: channelRows,
    items: (unwrap(items) as unknown as ItemRow[]).map(toBundleItem),
    broll: (unwrap(broll) as BrollShot[]).map(shot => shot.text_format_id ? { ...shot, text_format: textFormatOf.get(shot.text_format_id) ?? null } : shot),
    text,
    libraryBroll: (unwrap(libraryBroll) as unknown as LibraryTick[]).filter(tick => !!tick.clip),
    channelPeople: channelPeopleFor(peopleRows, channelRows, unwrap(links)),
    plannedFormats: unwrap(planned).map(row => row.format as unknown as PlannedFormat).filter(Boolean),
    treatments: treatmentsFrom(treatments, shoot.treatments_off),
    treatmentChoices: treatments.filter(row => row.active).map(row => ({
      id: row.id, name: row.name, description: row.description, off: shoot.treatments_off.includes(row.id),
      broll: needsBroll({ ...row, parts: treatments.filter(part => row.parts.includes(part.id)) })
    })),
    channelSlots: parseChannelSlots(unwrap(settings)?.channel_slots).map(slot => slot.name),
    statics: {
      formats: unwrap(staticFormats).map(row => row.format as unknown as Row<'static_formats'>).filter(Boolean).sort((a, b) => a.code.localeCompare(b.code)),
      copies: unwrap(staticCopies),
      stills: unwrap(stills),
      kit: unwrap(kit),
      features: unwrap(features)
    }
  }
}

type TextFormatRow = {
  shots: unknown
  sort_order: number
  skipped_track_ids: string[]
  format: {
    id: string, code: string, name: string, description: string | null
    tracks: { sort_order: number, track: { id: string, title: string, path: string, duration: number, archived: boolean } | null }[]
  } | null
}

/** A shoot's text formats (with their shots as added, and their songs now, less the ones it leaves out) and its text. */
function textBundle(formats: TextFormatRow[], texts: Row<'shoot_texts'>[]): BundleText {
  return {
    formats: formats.filter(row => !!row.format).sort((a, b) => a.sort_order - b.sort_order || a.format!.code.localeCompare(b.format!.code)).map((row) => {
      const all = [...row.format!.tracks].sort((a, b) => a.sort_order - b.sort_order).flatMap(link => link.track && !link.track.archived
        ? [{ id: link.track.id, title: link.track.title, path: link.track.path, duration: Number(link.track.duration) }]
        : [])
      return {
        id: row.format!.id,
        code: row.format!.code,
        name: row.format!.name,
        description: row.format!.description,
        shots: parseTextShots(row.shots),
        tracks: all.filter(track => !(row.skipped_track_ids ?? []).includes(track.id)),
        all_tracks: all
      }
    }),
    texts: texts.map(row => ({
      id: row.id,
      code: row.code,
      source: row.hook_template_id ? 'hook' as const : 'text' as const,
      template_id: (row.hook_template_id ?? row.text_template_id)!,
      format_id: row.text_format_id,
      lines: parseTextLines(row.lines),
      cast_channel_id: row.cast_channel_id
    }))
  }
}

/** The shoot's people linked to each of the shoot's channels (Settings → People). */
export function channelPeopleFor(
  people: { id: string }[],
  channels: { id: string }[],
  links: { person_id: string, channel_id: string }[]
): Record<string, string[]> {
  const personIds = new Set(people.map(person => person.id))
  return Object.fromEntries(channels.map(channel => [
    channel.id,
    links.filter(link => link.channel_id === channel.id && personIds.has(link.person_id)).map(link => link.person_id)
  ]))
}

/** The treatments every account has (one shared set, archived ones left out), in order. */
export async function loadTreatmentRows(db: SupabaseClient<Database>) {
  return unwrap(await db.from('treatments').select('id, name, description, kind, placement, needs, component, settings, parts, active')
    .eq('archived', false).order('sort_order'))
}
type TreatmentRow = Awaited<ReturnType<typeof loadTreatmentRows>>[number]

/**
 * The treatments that are on for a shoot (on, and not switched off for it: `off`), each
 * combination with its parts (a part can itself be switched off and still be part of a
 * combination). Every recipe gets a version for each that applies.
 */
export function treatmentsFrom(rows: TreatmentRow[], off: string[] = []): BundleTreatment[] {
  const byId = new Map(rows.map(row => [row.id, row]))
  const spec = (row: TreatmentRow): BundleTreatment => ({
    name: row.name, description: row.description, kind: row.kind, placement: row.placement, needs: row.needs, component: row.component, settings: row.settings
  })
  return rows.filter(row => row.active && !off.includes(row.id)).map(row => ({
    ...spec(row),
    parts: row.parts.map(id => byId.get(id)).filter((part): part is TreatmentRow => !!part).map(spec)
  }))
}

/**
 * Calculator input for a shoot: the shoot page and the shoots list both use this, so their
 * estimates always match (variations, cast and wording mixes, standalone VOs, links, treatments).
 */
export function bundleToCalcInput(
  bundle: Pick<ShootBundle, 'shoot' | 'items' | 'broll' | 'treatments' | 'channelSlots' | 'libraryBroll'> & { people: { id: string, name: string }[], channels: { id: string, name: string }[] },
  settings: CalcSettings
): CalcInput {
  return {
    people: bundle.people,
    channels: bundle.channels,
    items: bundle.items.map(item => ({
      templateId: item.template_id,
      linkedHooks: item.linked_hooks,
      linkedCtas: item.linked_ctas,
      // beats (not takes: alternates are extra takes of a beat), and how many ways the wordings combine
      beats: item.kind === 'body' ? parseBeats(item.script_snapshot).filter(beat => isFilmed(beatShow(item.format, beat.beat))).length : undefined,
      layoutBeats: item.kind === 'body' ? parseBeats(item.script_snapshot).filter(beat => ['face', 'broll'].includes(beatShow(item.format, beat.beat))).length : undefined,
      wordingCombos: item.kind === 'body' ? parseBeats(item.script_snapshot).reduce((product, beat) => product * beatWordings(beat).length, 1) : undefined,
      wordings: item.kind === 'body' ? undefined : 1 + (item.alternates?.length ?? 0),
      standalone: isStandalone(item),
      faceBeats: item.kind === 'body' ? parseBeats(item.script_snapshot).filter(beat => beatShow(item.format, beat.beat) === 'face').length : undefined,
      personId: item.person_id,
      kind: item.kind,
      channelId: item.channel_id,
      ctaMode: item.cta_mode,
      label: item.code,
      status: item.status,
      recordingKey: recordingKey(item, bundle.channelSlots)
    })),
    // b-roll is only filmed on channels with a VO it can go under (its beat, its feature); a shot
    // also used for other beats (`same_as` it) is filmed once, on any channel one of them needs.
    // A structured format's shots only when something on the shoot plays b-roll (brollNeeds); a text
    // format's always (brollWanted). Channels where library clips ticked for it cover it don't film it
    brollShots: bundle.broll.filter(shot => !shot.same_as).flatMap((shot) => {
      const group = [shot, ...bundle.broll.filter(entry => entry.same_as === shot.id)].filter(entry => brollWanted(bundle, entry))
      if (!group.length) return []
      const scoped = group.some(entry => entry.feature || entry.format_id || entry.text_format_id)
      const channels = [...new Set(group.flatMap(entry => brollChannelIds(bundle, entry)))]
      const covered = libraryCoveredChannels(group.map(entry => entry.id).filter((id): id is string => !!id), channels, bundle.libraryBroll ?? [], bundle.shoot.broll_variations)
      const left = channels.filter(channel => !covered.has(channel))
      return [{
        channelId: shot.channel_id ?? null,
        status: covered.size && !left.length ? 'skipped' : shot.status,
        ...(scoped || covered.size ? { channels: left } : {})
      }]
    }),
    submissionRate: Number(bundle.shoot.submission_rate),
    brollVariations: bundle.shoot.broll_variations,
    voVariations: bundle.shoot.vo_variations ?? 0,
    wordingVariations: bundle.shoot.wording_variations ?? 0,
    // the treatments that are on, and every combination of them on different sections (as the recipes make them)
    treatments: [...(bundle.treatments ?? []), ...combinationsOf(bundle.treatments ?? []).map(parts => combinedTreatment(parts) as BundleTreatment)].map(function toCalc(treatment: BundleTreatment): CalcTreatment {
      return {
        name: treatment.name,
        kind: treatment.kind,
        needs: treatment.needs,
        layout: ((treatment.settings as { show?: string } | null)?.show ?? null) as 'face' | 'broll' | null,
        parts: treatment.parts?.length ? treatment.parts.map(toCalc) : undefined
      }
    }),
    offer: typeof (bundle.shoot.slot_values as Record<string, unknown> | null)?.offer === 'string'
      && ((bundle.shoot.slot_values as Record<string, string>).offer ?? '').trim() !== '',
    settings
  }
}

/** Numeric settings columns as plain numbers, falling back to the spec defaults. */
export function toCalcSettings(settings: Row<'settings'> | null, fallback: CalcSettings): CalcSettings {
  if (!settings) return fallback
  return {
    minutes_per_hook: Number(settings.minutes_per_hook),
    minutes_per_cta_sync: Number(settings.minutes_per_cta_sync),
    minutes_per_vo: Number(settings.minutes_per_vo),
    minutes_per_cta_vo: Number(settings.minutes_per_cta_vo),
    productive_hours_per_day: Number(settings.productive_hours_per_day)
  }
}
