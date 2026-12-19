import type { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import type { Json } from '#shared/types/database.types'
import type { Row, Update } from '#shared/types/models'
import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { ShotGroup } from '#shared/utils/shootsheet'
import type { Beat } from '#shared/utils/slots'
import type { ConnectorDb, ConnectorOrg, ToolResult } from './connectorTools'

// The AI connector's shoot tools: everything a person can change on a shoot's page, through the
// same shared code (shootPlan) and under the same rules (RLS, and the database's guards on who
// may do what at which status). Filming, uploads, editing and batches stay in Kreate and Klip.

export interface ShootToolKit {
  server: McpServer
  guarded: <A extends { organisation?: string }>(run: (args: A, org: ConnectorOrg, db: ConnectorDb) => Promise<ToolResult>) => (args: A) => Promise<ToolResult>
  text: (value: unknown) => ToolResult
  failure: (message: string) => ToolResult
  link: (path: string) => string
  paths: { shoot: (code: string) => string, vo: (code: string, id: string) => string, hook: (id: string) => string, cta: (id: string) => string }
  pace: (db: ConnectorDb) => Promise<number>
  organisationArg: z.ZodOptional<z.ZodString>
}

const STATUS_WORDS: Record<string, string> = { draft: 'a draft', planned: 'planned', shooting: 'being filmed', filmed: 'filmed', editing: 'being edited', edited: 'live' }
const KIND_WORDS: Record<string, string> = { hook: 'hook', body: 'VO', cta: 'CTA' }

const check = <T>(result: { data: T, error: { message: string } | null }): T => {
  if (result.error) throw new Error(result.error.message)
  return result.data
}
/** A list query's rows (never null). */
const list = <T>(result: { data: T[] | null, error: { message: string } | null }): T[] => check(result) ?? []
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Rows matched by name; any name that isn't one is an error listing what there is. */
function byNames<T extends { name: string }>(rows: T[], names: string[], what: string): T[] {
  const unknown = names.filter(name => !rows.some(row => same(row.name, name)))
  if (unknown.length) throw new Error(`No ${what} called ${unknown.map(name => `"${name}"`).join(', ')}. There's ${rows.map(row => row.name).join(', ') || 'none'}.`)
  return names.map(name => rows.find(row => same(row.name, name))!)
}

type LibraryPlaceRow = { format_id: string | null, text_format_id: string | null, feature_id: string | null, body_template_id?: string | null }
/** Where each library clip already plays on a shoot (libraryClipFits), leaving one shot out. */
function libraryPlaces(bundle: LoadedShoot, exceptShotId?: string) {
  const places = new Map<string, LibraryPlaceRow[]>()
  for (const tick of bundle.libraryBroll ?? []) {
    if (tick.shot_id === exceptShotId) continue
    const on = bundle.broll.find(entry => entry.id === tick.shot_id)
    if (on) places.set(tick.clip.id, [...(places.get(tick.clip.id) ?? []), { format_id: on.format_id, text_format_id: on.text_format_id ?? null, feature_id: on.feature_id, body_template_id: on.body_template_id }])
  }
  return places
}

async function loadShoot(db: ConnectorDb, code: string): Promise<LoadedShoot> {
  const bundle = await loadShootBundle(db, code.trim().toUpperCase())
  if (!bundle) throw new Error(`There's no shoot ${code}. Use a code from list_shoots.`)
  return bundle
}

function requireDraft(bundle: LoadedShoot, what: string) {
  if (bundle.shoot.status === 'draft') return
  throw new Error(`${bundle.shoot.code} is ${STATUS_WORDS[bundle.shoot.status] ?? bundle.shoot.status}, so ${what} can't change. `
    + (bundle.shoot.status === 'planned' ? 'Someone on the team can move it back to draft first (set_shoot_status draft).' : 'Its plan is frozen.'))
}
function requireNotLive(bundle: LoadedShoot) {
  if (bundle.shoot.status === 'edited') throw new Error(`${bundle.shoot.code} is live: its recipes are built from the edited clips, so nothing on it can change.`)
}

/** Formats on the plan: added by hand, plus every format the shoot's VOs use. */
function planFormats(bundle: LoadedShoot) {
  const formats = new Map(bundle.plannedFormats.map(format => [format.id, { id: format.id, code: format.code, name: format.name, kind: format.kind, beats: format.beats, beat_display: format.beat_display, planned: true }]))
  for (const group of groupShotList(bundle.items).filter(entry => entry.kind === 'body')) {
    const format = group.items[0]!.format
    if (!format?.id || formats.has(format.id)) continue
    formats.set(format.id, { id: format.id, code: format.code, name: format.name ?? format.code, kind: format.kind ?? 'modular', beats: format.beats, beat_display: format.beat_display ?? null, planned: false })
  }
  return [...formats.values()].sort((a, b) => a.code.localeCompare(b.code))
}

const findGroup = (bundle: LoadedShoot, code: string): ShotGroup => {
  const group = groupShotList(bundle.items).find(entry => same(entry.code, code))
  if (!group) throw new Error(`There's no ${code.toUpperCase()} on ${bundle.shoot.code}'s shot list (get_shoot lists it).`)
  return group
}

/** Beats in the format's order, matched by name; every beat needs a script. */
function orderedBeats(formatBeats: string[], given: { beat: string, script: string, alternates?: string[], hook_type?: string, more?: string[] }[], formatCode: string): Beat[] {
  const byBeat = new Map(given.map(entry => [entry.beat.trim().toLowerCase(), entry]))
  const missing = formatBeats.filter(name => !byBeat.get(name.toLowerCase())?.script.trim())
  if (missing.length) throw new Error(`${formatCode} needs these beats too: ${missing.join(', ')}. Its beats are, in order: ${formatBeats.join(', ')}.`)
  return formatBeats.map((name) => {
    const entry = byBeat.get(name.toLowerCase())!
    const alternates = (entry.alternates ?? []).map(script => script.trim()).filter(Boolean).map(script => ({ script }))
    const parts = (entry.more ?? []).map(script => script.trim()).filter(Boolean).map(script => ({ script }))
    // a standalone format's hook and cta (only a standalone format has beats by those names) are one take each
    if (parts.length && (name === 'hook' || name === 'cta')) throw new Error(`${formatCode}'s ${name} beat opens or closes the video in one take: it can't have more sections.`)
    return {
      beat: name, script: entry.script.trim(), ...(entry.hook_type ? { hook_type: entry.hook_type } : {}),
      ...(alternates.length ? { alternates } : {}), ...(parts.length ? { parts } : {})
    }
  })
}

/** How a VO's beat is shown to the AI: its line, and its further sections' lines (`more`) when it has some. */
const beatOut = (beat: Beat) => ({ beat: beat.beat, script: beat.script, ...(beat.parts?.length ? { more: beat.parts.map(part => part.script) } : {}) })

const moreArg = z.array(z.string().min(1).max(1000)).max(5).optional()
  .describe('A beat with more to say than one take holds: its further sections, in order, each filmed as its own take and played straight after the one before, over the beat\'s b-roll')

const beatInput = z.object({
  beat: z.string().min(1).max(60).describe('The beat\'s name, exactly as the format lists it'),
  script: z.string().min(1).max(1000).describe('What\'s said in this beat, with slots'),
  alternates: z.array(z.string().min(1).max(1000)).max(5).optional().describe('Other wordings of this beat, each filmed as its own take and mixed into extra versions (best on the first and last beats)'),
  hook_type: z.string().max(80).optional().describe('A standalone format\'s hook beat: its hook type'),
  more: moreArg.describe('A beat with more to say than one take holds: its further sections, in order, each filmed as its own take and played straight after the one before, over the beat\'s b-roll. Every section listed; left out, the beat is one section. Not on a standalone format\'s hook or cta beat')
})
type BeatInput = z.infer<typeof beatInput>

const wordingsArg = z.array(z.string().min(1).max(1000)).max(5).optional()
  .describe('Other wordings of the line, each filmed as its own take (H01-2, H01-3…) and mixed into extra versions up to the shoot’s wording mixes')

/**
 * When linking b-roll shots saves filming and when it costs b-roll: a clip never plays twice in
 * one video, so one clip only fills places that are never in the same video.
 */
const BROLL_SHARING = 'One clip that fits several shots (structured or text) can be ticked against each on the checklist when filming, so it\'s filmed once; shots used under several VOs are filmed together (same_as, film_with).'
/** b-roll under the VOs (Joe, 2026-12-18) */
const BROLL_UNDER_VOS = 'B-roll is written under the VOs: each shot belongs to one VO\'s beat (and section, for a beat with more to say), in the order it plays (order 1, 2…), and is filmed on every channel with that VO. Each beat plays its own shots in order, cut to fit (Klip holds a clip 0.8 to 1.6 s: fewer shots than the beat\'s length needs leave the speaker showing, more are dropped from the end); hooks and CTAs have no b-roll, and there are no general product shots or feature tags. The same shot under another VO is one shot filmed together (same_as on add_broll, or film_with). Older shoots past draft keep b-roll by format and beat (section, feature).'

export function registerShootTools(kit: ShootToolKit) {
  const { server, guarded, text, failure, link, paths, pace, organisationArg } = kit
  const shootArg = z.string().min(2).max(10).describe('The shoot code, e.g. S008')

  // --- reading ------------------------------------------------------------------------------------
  server.registerTool('get_shoot', {
    title: 'Get shoot',
    description: 'Everything about one shoot: its setup, people, channels and custom slots, its formats, every hook, VO and CTA on its shot list (with scripts as they\'ll be filmed, locations and per-person wording), its b-roll shot list (under each VO\'s beats, in the order they play, with which shots are filmed together) and, until filming ends, where its b-roll would run short (broll_warnings: there the speaker shows on camera instead), its statics (static formats, copy and stills, with ids), its text videos (text formats with their shots and songs, and text), and, for a draft, what still stops it being planned.',
    inputSchema: z.object({ code: shootArg, organisation: organisationArg }),
    annotations: { readOnlyHint: true }
  }, guarded(async ({ code }: { code: string, organisation?: string }, _org, db) => {
    const bundle = await loadShoot(db, code)
    const { shoot } = bundle
    const personName = (id: string | null) => bundle.people.find(person => person.id === id)?.name ?? null
    const channelName = (id: string | null) => bundle.channels.find(channel => channel.id === id)?.name ?? null
    const formats = planFormats(bundle)
    // where a VO's b-roll would run short (the planner's warnings), until filming ends
    const pace = ['draft', 'planned', 'shooting'].includes(shoot.status)
      ? Number(check(await db.from('settings').select('words_per_second').limit(1).maybeSingle())?.words_per_second) || DEFAULT_WORDS_PER_SECOND
      : 0
    return text({
      code: shoot.code,
      link: link(paths.shoot(shoot.code)),
      status: shoot.status,
      stale: !!shoot.stale_at,
      date: shoot.shoot_date,
      brand: bundle.brand.name,
      product: { id: bundle.product.id, name: bundle.product.name, claims_allowed: bundle.product.claims_allowed, claims_forbidden: bundle.product.claims_forbidden },
      setup: {
        kit: shoot.kit,
        batch_size_pct: Math.round(Number(shoot.submission_rate) * 1000) / 10,
        target_per_channel: shoot.runway_target,
        cast_mixes: shoot.vo_variations,
        wording_mixes: shoot.wording_variations,
        location_notes: shoot.location_notes,
        notes: shoot.notes
      },
      custom_slots: parseSlotValues(shoot.slot_values),
      // every treatment (the same for every account) and whether this shoot has it on
      treatments: bundle.treatmentChoices.map(choice => ({ name: choice.name, on: !choice.off })),
      people: bundle.people.map(person => person.name),
      channels: bundle.channels.map(channel => ({
        name: channel.name,
        slot_values: parseSlotValues(channel.slot_values),
        filmed_by: (bundle.channelPeople?.[channel.id] ?? []).map(personName).filter(Boolean)
      })),
      formats: formats.map(format => ({ code: format.code, name: format.name, kind: format.kind, beats: format.beats, added_by_hand: format.planned })),
      shot_list: groupShotList(bundle.items).map((group) => {
        const first = group.items[0]!
        const script = resolveItemScript(bundle, { ...first, script_override: null })
        const overrides = group.items.filter(item => item.script_override !== null && item.script_override !== undefined).map((item) => {
          const own = resolveItemScript(bundle, item)
          return { person: personName(item.person_id), channel: channelName(item.channel_id), script: own.beats ? own.beats.map(beatOut) : own.text }
        })
        return {
          code: group.code,
          kind: group.kind === 'body' ? 'vo' : group.kind,
          id: group.template_id,
          ...(group.kind === 'body' ? { link: link(paths.vo(shoot.code, group.template_id)) } : {}),
          about: first.title ?? null,
          hook_type: first.hook_type,
          format: first.format?.code ?? null,
          cta_mode: first.cta_mode,
          written_here: first.home === 'shoot',
          location: first.location,
          script: script.beats ? script.beats.map(beatOut) : script.text,
          // a hook or CTA's other wordings, each filmed as its own take (H01-2…)
          other_wordings: script.alternates.length ? script.alternates : undefined,
          unfilled_slots: script.unfilled.length ? script.unfilled : undefined,
          people: [...new Set(group.items.map(item => personName(item.person_id)).filter(Boolean))],
          filmed: group.items.filter(item => item.status === 'filmed').length || undefined,
          per_person_wording: overrides.length ? overrides : undefined
        }
      }),
      broll: bundle.broll.map((shot) => {
        const format = formats.find(entry => entry.id === shot.format_id)
        return {
          id: shot.id,
          // a VO's shot: under its VO's beat, in order; a text video format's: in its format, in
          // order (it comes and goes with the format); an older shoot's: its format's section
          ...(shot.body_template_id
            ? { vo: voOfShot(bundle.items, shot)?.code ?? null, part: (shot.part ?? 1) > 1 ? shot.part : undefined, order: shot.position }
            : { section: shot.text_format?.code ?? format?.code ?? 'general' }),
          ...(shot.text_format_id ? { text_video_shot: shot.position, still: shot.still || undefined } : {}),
          beat: shot.beat,
          description: shot.description,
          ...(shot.body_template_id ? {} : { feature: shot.feature?.name ?? null }),
          channel: channelName(shot.channel_id),
          status: shot.status,
          // filmed together with these (one card on the checklist, one clip for them all)
          film_with: shot.film_group ? bundle.broll.filter(other => other.film_group === shot.film_group && other.id !== shot.id).map(other => other.id) : undefined,
          // library clips ticked for it instead of filming (B-roll libraries)
          from_library: (bundle.libraryBroll ?? []).some(tick => tick.shot_id === shot.id)
            ? (bundle.libraryBroll ?? []).filter(tick => tick.shot_id === shot.id).map(tick => ({ clip_id: tick.clip.id, description: tick.clip.description }))
            : undefined
        }
      }),
      broll_warnings: pace ? brollShortfalls(bundle, pace) : undefined,
      statics: shootStaticsSummary(bundle, link(`${paths.shoot(shoot.code)}?tab=statics`)),
      text_videos: shootTextSummary(bundle, link(`${paths.shoot(shoot.code)}?tab=text`)),
      can_plan: shoot.status === 'draft' ? planBlockers(bundle).length === 0 : undefined,
      to_plan: shoot.status === 'draft' ? planBlockers(bundle) : undefined
    })
  }))

  // --- setup ----------------------------------------------------------------------------------------
  server.registerTool('update_shoot', {
    title: 'Update shoot',
    description: 'Change a shoot\'s setup: product, date, people, channels, formats, static formats and static settings (wording mixes, batch size), text video formats and text, custom slot values, batch size, target per channel, cast and wording mixes, kit, location notes, notes and which treatments it has on. Only what you pass changes. While it\'s a draft everything can change; once planned, only batch size, target, kit, notes and treatments (until it goes to editing). Taking people, channels or formats off takes their lines (and a format\'s VOs and b-roll) off the shot list.',
    inputSchema: z.object({
      shoot: shootArg,
      product_id: z.string().uuid().optional().describe('Another product (from list_brands). Only while it has no VOs.'),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Shoot date, YYYY-MM-DD (null clears)'),
      people: z.array(z.string().max(120)).max(50).optional().describe('Everyone filming it, by name, replacing the list. Each films the shot list on the shoot\'s channels they\'re linked to.'),
      channels: z.array(z.string().max(120)).max(50).optional().describe('Its channels, by name, replacing the list'),
      add_formats: z.array(z.string().max(20)).max(20).optional().describe('Format codes to add, e.g. ["F03"]'),
      remove_formats: z.array(z.string().max(20)).max(20).optional().describe('Format codes to take off (their VOs and b-roll go too)'),
      custom_slots: z.record(z.string().max(60), z.string().max(500).nullable()).optional().describe('Custom slot values for this shoot, e.g. {"benefit": "calmer walks"}; null removes one. Built-in and channel slots fill themselves.'),
      batch_size_pct: z.number().min(0).max(100).optional().describe('The share of the shoot\'s valid recipes each batch submits, %'),
      target_per_channel: z.number().int().min(1).max(10_000).optional().describe('Submissions per channel per month'),
      cast_mixes: z.number().int().min(0).max(50).optional().describe('Mixes of cast members\' beats per VO per channel (0 = none)'),
      wording_mixes: z.number().int().min(0).max(50).optional().describe('Extra combinations of alternate beat wordings per person (0 = first wordings only)'),
      kit: z.enum(['audition', 'scale', 'custom']).optional(),
      location_notes: z.string().max(2000).nullable().optional(),
      notes: z.string().max(4000).nullable().optional(),
      treatments: z.record(z.string().max(120), z.boolean()).optional().describe('Treatments to switch on (true) or off (false) for this shoot, by name (list_treatments), e.g. {"Search bar": false}. Others stay as they are.'),
      add_static_formats: z.array(z.string().max(20)).max(20).optional().describe('Static format codes to add, e.g. ["SF02"] (get_static_formats). The first needing product or person photos adds suggested stills.'),
      remove_static_formats: z.array(z.string().max(20)).max(20).optional().describe('Static format codes to take off (their copy goes too)'),
      static_wording_mixes: z.number().int().min(0).max(50).optional().describe('Extra static ads per copy from mixing the other wordings of its slots (0 = first wordings only)'),
      static_batch_size_pct: z.number().min(0).max(100).optional().describe('The share of the shoot\'s valid static recipes each static batch submits, %'),
      add_text_formats: z.array(z.string().max(20)).max(20).optional().describe('Text video format codes to add, e.g. ["TF02"] (get_text_videos). Their shots go on the b-roll list, filmed on every channel; then pick their text with add_texts.'),
      remove_text_formats: z.array(z.string().max(20)).max(20).optional().describe('Text video format codes to take off (their text and shots go too)'),
      add_texts: z.array(z.string().max(20)).max(50).optional().describe('Library text to show, by code (T03), from the text suggested for each format (get_text_videos). Each plays only over its own format, which goes on the shoot too if it isn\'t yet.'),
      remove_texts: z.array(z.string().max(20)).max(50).optional().describe('Text codes on the shoot to take off (the Library keeps them)'),
      text_channels: z.record(z.string().max(20), z.string().max(120).nullable()).optional().describe('Make text only for one channel\'s videos, e.g. {"T03": "Mak"}; null: every channel'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: true }
  }, guarded(async (input: {
    shoot: string, product_id?: string, date?: string | null, people?: string[], channels?: string[], add_formats?: string[], remove_formats?: string[],
    custom_slots?: Record<string, string | null>, batch_size_pct?: number, target_per_channel?: number,
    cast_mixes?: number, wording_mixes?: number, kit?: string, location_notes?: string | null, notes?: string | null,
    treatments?: Record<string, boolean>, add_static_formats?: string[], remove_static_formats?: string[],
    static_wording_mixes?: number, static_batch_size_pct?: number, add_text_formats?: string[], remove_text_formats?: string[],
    add_texts?: string[], remove_texts?: string[], text_channels?: Record<string, string | null>, organisation?: string
  }, org, db) => {
    let bundle = await loadShoot(db, input.shoot)
    requireNotLive(bundle)
    const changed: string[] = []
    const draftOnly = (['product_id', 'date', 'people', 'channels', 'add_formats', 'remove_formats', 'custom_slots', 'cast_mixes', 'wording_mixes', 'add_static_formats', 'remove_static_formats', 'add_text_formats', 'remove_text_formats', 'add_texts', 'remove_texts', 'text_channels'] as const)
      .filter(key => input[key] !== undefined)
    if (draftOnly.length) requireDraft(bundle, `its ${draftOnly.join(', ').replaceAll('_', ' ')}`)

    const patch: Update<'shoots'> = {}
    if (input.product_id !== undefined && input.product_id !== bundle.shoot.product_id) {
      if (groupShotList(bundle.items).some(group => group.kind === 'body')) throw new Error('It has VOs written for its product: take them off first to change the product.')
      const product = check(await db.from('products').select('id, brand:brands(archived_at)').eq('id', input.product_id).maybeSingle())
      if (!product) throw new Error('That product isn\'t in this organisation. Use an id from list_brands.')
      if ((product.brand as { archived_at: string | null } | null)?.archived_at) throw new Error('That product\'s brand is archived.')
      patch.product_id = input.product_id
    }
    if (input.date !== undefined) patch.shoot_date = input.date
    if (input.batch_size_pct !== undefined) patch.submission_rate = input.batch_size_pct / 100
    if (input.target_per_channel !== undefined) patch.runway_target = input.target_per_channel
    if (input.cast_mixes !== undefined) patch.vo_variations = input.cast_mixes
    if (input.wording_mixes !== undefined) patch.wording_variations = input.wording_mixes
    if (input.kit !== undefined) patch.kit = input.kit
    if (input.location_notes !== undefined) patch.location_notes = input.location_notes?.trim() || null
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null
    if (input.static_wording_mixes !== undefined) patch.static_wording_variations = input.static_wording_mixes
    if (input.static_batch_size_pct !== undefined) patch.static_submission_rate = input.static_batch_size_pct / 100
    if (input.treatments && Object.keys(input.treatments).length) {
      const off = new Set(bundle.shoot.treatments_off)
      for (const [name, on] of Object.entries(input.treatments)) {
        const choice = bundle.treatmentChoices.find(entry => same(entry.name, name))
        if (!choice) throw new Error(`There's no treatment "${name}" (list_treatments).`)
        if (on) off.delete(choice.id)
        else off.add(choice.id)
      }
      patch.treatments_off = [...off]
    }
    if (input.custom_slots) {
      const values = { ...parseSlotValues(bundle.shoot.slot_values) } as Record<string, string>
      for (const [name, value] of Object.entries(input.custom_slots)) {
        const key = name.replace(/^\{\{|\}\}$/g, '').trim()
        if (value === null || !value.trim()) delete values[key]
        else values[key] = value.trim()
      }
      patch.slot_values = values as Json
    }
    if (Object.keys(patch).length) {
      check(await db.from('shoots').update(patch).eq('id', bundle.shoot.id))
      changed.push(...Object.keys(patch))
    }

    let reload = Object.keys(patch).length > 0
    if (input.people) {
      const everyone = list(await db.from('people').select('id, name, active'))
      const picked = byNames(everyone, input.people, 'person')
      if (reload) bundle = await loadShoot(db, bundle.shoot.code)
      await setShootPeople(db, bundle, picked.map(person => person.id))
      changed.push('people')
      reload = true
    }
    if (input.channels) {
      const all = list(await db.from('channels').select('id, name'))
      const picked = byNames(all, input.channels, 'channel')
      if (reload) bundle = await loadShoot(db, bundle.shoot.code)
      await setShootChannels(db, bundle, picked.map(channel => channel.id))
      changed.push('channels')
      reload = true
    }
    if (input.people || input.channels) {
      bundle = await loadShoot(db, bundle.shoot.code)
      await fillMissingItems(db, bundle)
    }
    if (input.add_formats?.length || input.remove_formats?.length) {
      const codes = [...(input.add_formats ?? []), ...(input.remove_formats ?? [])].map(entry => entry.trim().toUpperCase())
      const rows = list(await db.from('formats').select('id, code, archived').in('code', codes))
      const unknown = codes.filter(entry => !rows.some(row => row.code === entry))
      if (unknown.length) throw new Error(`These aren't formats here: ${unknown.join(', ')}.`)
      bundle = await loadShoot(db, bundle.shoot.code)
      const onPlan = new Set(bundle.plannedFormats.map(format => format.id))
      const adding = rows.filter(row => input.add_formats?.some(entry => same(entry, row.code)) && !onPlan.has(row.id))
      const archived = adding.filter(row => row.archived)
      if (archived.length) throw new Error(`${archived.map(row => row.code).join(', ')} ${archived.length === 1 ? 'is' : 'are'} archived.`)
      if (adding.length) check(await db.from('shoot_formats').insert(adding.map(row => ({ shoot_id: bundle.shoot.id, format_id: row.id }))))
      for (const row of rows.filter(entry => input.remove_formats?.some(code => same(code, entry.code)))) {
        await removeFormat(db, bundle, row.id)
        bundle = await loadShoot(db, bundle.shoot.code)
      }
      changed.push('formats')
    }
    if (input.add_static_formats?.length || input.remove_static_formats?.length) {
      const codes = [...(input.add_static_formats ?? []), ...(input.remove_static_formats ?? [])].map(entry => entry.trim().toUpperCase())
      const rows = list(await db.from('static_formats').select('id, code').in('code', codes))
      const unknown = codes.filter(entry => !rows.some(row => row.code === entry))
      if (unknown.length) throw new Error(`These aren't static formats here: ${unknown.join(', ')} (get_static_formats).`)
      bundle = await loadShoot(db, bundle.shoot.code)
      const adding = rows.filter(row => input.add_static_formats?.some(code => same(code, row.code)))
      if (adding.length) await addShootStaticFormats(db, bundle, adding.map(row => row.id))
      for (const row of rows.filter(entry => input.remove_static_formats?.some(code => same(code, entry.code)))) {
        await removeShootStaticFormat(db, bundle, row.id)
      }
      changed.push('static formats')
    }
    if (input.add_text_formats?.length || input.remove_text_formats?.length) {
      const codes = [...(input.add_text_formats ?? []), ...(input.remove_text_formats ?? [])].map(entry => entry.trim().toUpperCase())
      const rows = list(await db.from('text_formats').select('id, code').in('code', codes))
      const unknown = codes.filter(entry => !rows.some(row => row.code === entry))
      if (unknown.length) throw new Error(`These aren't text video formats here: ${unknown.join(', ')} (get_text_videos).`)
      bundle = await loadShoot(db, bundle.shoot.code)
      const adding = rows.filter(row => input.add_text_formats?.some(code => same(code, row.code)))
      if (adding.length) await addShootTextFormats(db, bundle, adding.map(row => row.id))
      for (const row of rows.filter(entry => input.remove_text_formats?.some(code => same(code, entry.code)))) {
        await removeShootTextFormat(db, bundle, row.id)
      }
      changed.push('text video formats')
    }
    if (input.add_texts?.length) {
      bundle = await loadShoot(db, bundle.shoot.code)
      const textCodes = input.add_texts.map(entry => entry.trim().toUpperCase())
      const hookCodes = textCodes.filter(code => /^H\d+$/.test(code))
      if (hookCodes.length) throw new Error(`Hooks can't be used as text any more (${hookCodes.join(', ')}): add_text writes text for a format.`)
      const rows = list(await db.from('text_templates').select('id, code').in('code', textCodes))
      const unknown = textCodes.filter(code => !rows.some(row => row.code === code))
      if (unknown.length) throw new Error(`These aren't Library text here: ${unknown.join(', ')} (get_text_videos).`)
      await addShootTexts(db, bundle, rows.map(row => row.id))
      changed.push('text')
    }
    if (input.remove_texts?.length || (input.text_channels && Object.keys(input.text_channels).length)) {
      bundle = await loadShoot(db, bundle.shoot.code)
      const current = bundle
      const onShoot = current.text?.texts ?? []
      const find = (code: string) => {
        const entry = onShoot.find(row => same(row.code, code))
        if (!entry) throw new Error(`${current.shoot.code} has no text ${code.toUpperCase()}. It has ${onShoot.map(row => row.code).join(', ') || 'none'}.`)
        return entry
      }
      for (const code of input.remove_texts ?? []) await removeShootText(db, current, find(code).id)
      for (const [code, channel] of Object.entries(input.text_channels ?? {})) {
        const channelId = channel?.trim() ? byNames(current.channels, [channel], 'channel on this shoot')[0]!.id : null
        await setShootTextChannel(db, current, find(code).id, channelId)
      }
      changed.push('text')
    }
    if (!changed.length) return failure('Nothing to change: pass at least one field.')
    bundle = await loadShoot(db, bundle.shoot.code)
    return text({
      updated: bundle.shoot.code,
      organisation: org.name,
      changed: [...new Set(changed)],
      people: bundle.people.map(person => person.name),
      channels: bundle.channels.map(channel => channel.name),
      formats: planFormats(bundle).map(format => format.code),
      static_formats: bundle.statics?.formats.map(format => format.code) ?? [],
      text_video_formats: bundle.text?.formats.map(format => format.code) ?? [],
      texts: bundle.text?.texts.map(entry => entry.code) ?? [],
      shot_list_lines: bundle.items.length,
      to_plan: bundle.shoot.status === 'draft' ? planBlockers(bundle) : undefined,
      link: link(paths.shoot(bundle.shoot.code))
    })
  }))

  // --- the shot list ----------------------------------------------------------------------------------
  server.registerTool('add_to_shot_list', {
    title: 'Add to shot list',
    description: 'Put hooks, VOs and CTAs on a draft shoot\'s shot list, for everyone filming it: Library ones by id (get_library, search_library), earlier VOs for this product by id, and/or new hooks and CTAs written just for this shoot (they stay out of the Library unless kept for the product with edit_shot_list). A VO linked to particular hooks or CTAs brings them too. Each gets a code (H01, V01, C01).',
    inputSchema: z.object({
      shoot: shootArg,
      hook_ids: z.array(z.string().uuid()).max(50).optional().describe('Library hooks (general, or for this product)'),
      vo_ids: z.array(z.string().uuid()).max(50).optional().describe('VOs for this product (from this shoot or earlier ones)'),
      cta_ids: z.array(z.string().uuid()).max(50).optional().describe('Library CTAs (general, or for this product)'),
      new_hooks: z.array(z.object({
        script: z.string().min(1).max(500),
        caption: z.string().max(500).optional().describe('A suggested post caption'),
        filming_notes: z.string().max(1000).optional().describe('How to film it'),
        hook_type: z.string().max(80).optional().describe('A hook type name from get_workspace'),
        other_wordings: wordingsArg
      })).max(20).optional().describe('Hooks written just for this shoot'),
      new_ctas: z.array(z.object({ script: z.string().min(1).max(500), mode: z.literal('sync').optional().describe('Always sync: a CTA is said on camera'), other_wordings: wordingsArg })).max(20).optional()
        .describe('CTAs written just for this shoot'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async (input: {
    shoot: string, hook_ids?: string[], vo_ids?: string[], cta_ids?: string[],
    new_hooks?: { script: string, caption?: string, filming_notes?: string, hook_type?: string, other_wordings?: string[] }[], new_ctas?: { script: string, mode?: 'sync', other_wordings?: string[] }[], organisation?: string
  }, org, db) => {
    const bundle = await loadShoot(db, input.shoot)
    requireDraft(bundle, 'its shot list')
    if (!bundle.people.length) return failure(`Add people to ${bundle.shoot.code} first (update_shoot people): everyone on it films the shot list.`)
    const productId = bundle.shoot.product_id
    const fits = (row: { product_id: string | null, shoot_id: string | null }) => (row.product_id === null || row.product_id === productId) && (row.shoot_id === null || row.shoot_id === bundle.shoot.id)
    const hooks: Row<'hook_templates'>[] = input.hook_ids?.length ? list(await db.from('hook_templates').select('*').in('id', input.hook_ids)) : []
    const ctas: Row<'cta_templates'>[] = input.cta_ids?.length ? list(await db.from('cta_templates').select('*').in('id', input.cta_ids)) : []
    const vos: Row<'body_templates'>[] = input.vo_ids?.length ? list(await db.from('body_templates').select('*').in('id', input.vo_ids)) : []
    const missing = [
      ...(input.hook_ids ?? []).filter(id => !hooks.some(row => row.id === id && fits(row))).map(id => `hook ${id}`),
      ...(input.cta_ids ?? []).filter(id => !ctas.some(row => row.id === id && fits(row))).map(id => `CTA ${id}`),
      ...(input.vo_ids ?? []).filter(id => !vos.some(row => row.id === id && row.product_id === productId)).map(id => `VO ${id}`)
    ]
    if (missing.length) return failure(`These aren't for ${bundle.product.name} (or don't exist): ${missing.join(', ')}.`)

    const wps = await pace(db)
    if (input.new_hooks?.length) {
      const types = list(await db.from('angles').select('id, name').eq('archived', false))
      hooks.push(...list(await db.from('hook_templates').insert(input.new_hooks.map(hook => ({
        script: hook.script.trim(),
        caption: hook.caption?.trim() || null,
        filming_notes: hook.filming_notes?.trim() || null,
        angle_id: hook.hook_type ? types.find(type => same(type.name, hook.hook_type!))?.id ?? null : null,
        est_seconds: estimateSeconds(hook.script, wps) || null,
        shoot_id: bundle.shoot.id
      }))).select('*')))
    }
    if (input.new_ctas?.length) {
      ctas.push(...list(await db.from('cta_templates').insert(input.new_ctas.map(cta => ({
        script: cta.script.trim(),
        mode: 'sync',
        est_seconds: estimateSeconds(cta.script, wps) || null,
        shoot_id: bundle.shoot.id
      }))).select('*')))
    }
    if (!hooks.length && !ctas.length && !vos.length) return failure('Nothing to add: pass ids or new hooks / CTAs.')
    const added = await addToShotList(db, bundle, { hooks, bodies: vos, ctas })
    let after = await loadShoot(db, bundle.shoot.code)
    // new hooks' and CTAs' other wordings, by their line
    const wordings = [
      ...(input.new_hooks ?? []).map(hook => ({ kind: 'hook', script: hook.script.trim(), others: hook.other_wordings ?? [] })),
      ...(input.new_ctas ?? []).map(cta => ({ kind: 'cta', script: cta.script.trim(), others: cta.other_wordings ?? [] }))
    ].filter(entry => entry.others.length)
    for (const entry of wordings) {
      const template = [...hooks, ...ctas].find(row => row.script === entry.script && row.shoot_id === bundle.shoot.id)
      const group = groupShotList(after.items).find(other => other.kind === entry.kind && other.template_id === template?.id)
      if (group) await setAlternates(db, after, group, entry.others)
    }
    if (wordings.length) after = await loadShoot(db, bundle.shoot.code)
    return text({
      added: added.map(entry => ({ code: entry.code, kind: entry.kind === 'body' ? 'vo' : entry.kind })),
      already_on: hooks.length + ctas.length + vos.length > added.length ? 'Some were already on the shot list.' : undefined,
      organisation: org.name,
      shoot: after.shoot.code,
      to_plan: planBlockers(after),
      link: link(paths.shoot(after.shoot.code))
    })
  }))

  server.registerTool('edit_shot_list', {
    title: 'Edit shot list',
    description: 'Change entries on a shoot\'s shot list, by code (H01, V02, C01): where it\'s filmed, its wording for everyone on this shoot, one person\'s own wording, and, for a hook or CTA, its other wordings on a draft (each filmed as its own take, H01-2…, and mixed into extra versions up to the shoot\'s wording mixes), its wording in the Library for good, or keeping one written here for the product\'s later shoots. A VO\'s own wording, channel and alternates change with update_vo.',
    inputSchema: z.object({
      shoot: shootArg,
      entries: z.array(z.object({
        code: z.string().min(2).max(10),
        location: z.string().max(200).nullable().optional().describe('Where it\'s filmed (null clears)'),
        script: z.string().min(1).max(1000).optional().describe('Hooks and CTAs: the line for everyone on this shoot only'),
        other_wordings: wordingsArg.describe('Hooks and CTAs on a draft: every other wording of the line, replacing the ones it has ([] removes them)'),
        beats: z.array(z.object({ beat: z.string().max(60), script: z.string().min(1).max(1000), more: moreArg.describe('Its further sections\' lines, in order (left out: the sections it has keep their lines)') })).max(20).optional().describe('VOs: every beat\'s line for everyone on this shoot only'),
        library_script: z.string().min(1).max(1000).optional().describe('Hooks and CTAs: change the line in the Library itself (every shoot that uses it later)'),
        keep_for_product: z.boolean().optional().describe('A hook or CTA written here: keep it in the Library for this product\'s later shoots'),
        person_wording: z.array(z.object({
          person: z.string().max(120),
          channel: z.string().max(120).optional().describe('Only on this channel (default all of theirs)'),
          script: z.string().max(1000).nullable().optional().describe('Hooks and CTAs: their own line (null goes back to everyone\'s)'),
          beats: z.array(z.object({ beat: z.string().max(60), script: z.string().min(1).max(1000), more: moreArg.describe('Its further sections\' lines, in order (left out: the sections it has keep their lines)') })).max(20).nullable().optional().describe('VOs: their own beats (null goes back to everyone\'s)')
        })).max(20).optional()
      })).min(1).max(50),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async ({ shoot: code, entries }: {
    shoot: string
    entries: { code: string, location?: string | null, script?: string, other_wordings?: string[], beats?: { beat: string, script: string, more?: string[] }[], library_script?: string, keep_for_product?: boolean,
      person_wording?: { person: string, channel?: string, script?: string | null, beats?: { beat: string, script: string, more?: string[] }[] | null }[] }[]
    organisation?: string
  }, org, db) => {
    const bundle = await loadShoot(db, code)
    requireNotLive(bundle)
    const draft = bundle.shoot.status === 'draft'
    const done: string[] = []
    const ids = (group: ShotGroup) => group.items.map(item => item.id)
    // the lines given; each beat keeps its other wordings, and its sections unless new lines are given
    // for them (a section's other wordings stay with it)
    const beatsFor = (group: ShotGroup, given: { beat: string, script: string, more?: string[] }[]) => {
      const names = group.items[0]!.format?.beats ?? given.map(entry => entry.beat)
      const current = parseBeats(group.items[0]!.script_snapshot)
      return orderedBeats(names, given, group.items[0]!.format?.code ?? 'This VO').map((beat): Beat => {
        const was = current.find(entry => entry.beat === beat.beat)
        const parts = beat.parts ? beat.parts.map((part, index) => ({ ...was?.parts?.[index], ...part })) : was?.parts
        return { ...beat, ...(was?.alternates?.length ? { alternates: was.alternates } : {}), ...(parts?.length ? { parts } : {}) }
      })
    }
    for (const entry of entries) {
      const group = findGroup(bundle, entry.code)
      const isVo = group.kind === 'body'
      const table = group.kind === 'hook' ? 'hook_templates' as const : 'cta_templates' as const
      if (entry.location !== undefined) {
        check(await db.from('shoot_items').update({ location: entry.location?.trim() || null }).in('id', ids(group)))
        done.push(`${group.code}: location`)
      }
      if (entry.script !== undefined || entry.beats !== undefined || entry.person_wording?.length) requireDraft(bundle, `${group.code}'s wording`)
      if (entry.script !== undefined) {
        if (isVo) throw new Error(`${group.code} is a VO: give its beats instead of a script.`)
        check(await db.from('shoot_items').update({ script_snapshot: entry.script.trim() }).in('id', ids(group)))
        done.push(`${group.code}: wording for everyone`)
      }
      if (entry.other_wordings !== undefined) {
        if (isVo) throw new Error(`${group.code} is a VO: its beats' other wordings change with update_vo.`)
        requireDraft(bundle, `${group.code}'s wordings`)
        const fresh = await loadShoot(db, bundle.shoot.code)
        const set = await setAlternates(db, fresh, findGroup(fresh, group.code), entry.other_wordings)
        done.push(`${group.code}: ${set.length ? `${set.length + 1} wordings` : 'one wording'}`)
      }
      if (entry.beats !== undefined) {
        if (!isVo) throw new Error(`${group.code} is a ${KIND_WORDS[group.kind]}: give a script instead of beats.`)
        check(await db.from('shoot_items').update({ script_snapshot: beatsFor(group, entry.beats) as unknown as Json }).in('id', ids(group)))
        done.push(`${group.code}: wording for everyone`)
      }
      if (entry.library_script !== undefined) {
        if (isVo) throw new Error(`${group.code} is a VO: change it with update_vo.`)
        const script = entry.library_script.trim()
        check(await db.from(table).update({ script }).eq('id', group.template_id))
        // this shoot follows: a draft keeps the slots, a planned shoot's copy is frozen with them filled
        if (draft) check(await db.from('shoot_items').update({ script_snapshot: script }).in('id', ids(group)))
        else for (const item of group.items) check(await db.from('shoot_items').update({ script_snapshot: renderScript(script, itemSlotContext(bundle, item.channel_id)).text }).eq('id', item.id))
        done.push(`${group.code}: Library wording`)
      }
      if (entry.keep_for_product) {
        if (isVo) throw new Error(`${group.code} is a VO: VOs are always kept for the product.`)
        if (group.items[0]!.home !== 'shoot') throw new Error(`${group.code} isn't one written on this shoot: it's already in the Library.`)
        const current = group.items[0]!.script_snapshot
        check(await db.from(table).update({ shoot_id: null, product_id: bundle.shoot.product_id, ...(draft && typeof current === 'string' ? { script: current } : {}) }).eq('id', group.template_id))
        done.push(`${group.code}: kept for ${bundle.product.name}`)
      }
      for (const wording of entry.person_wording ?? []) {
        const [person] = byNames(bundle.people, [wording.person], `person on ${bundle.shoot.code}`)
        const channel = wording.channel ? byNames(bundle.channels, [wording.channel], `channel on ${bundle.shoot.code}`)[0] : null
        const items = group.items.filter(item => item.person_id === person!.id && (!channel || item.channel_id === channel.id))
        if (!items.length) throw new Error(`${person!.name} doesn't film ${group.code}${channel ? ` on ${channel.name}` : ''}.`)
        const value = isVo
          ? (wording.beats === null ? null : wording.beats ? beatsFor(group, wording.beats) : undefined)
          : (wording.script === null ? null : wording.script?.trim())
        if (value === undefined) throw new Error(`Give ${person!.name}'s ${isVo ? 'beats' : 'script'} for ${group.code}, or null to go back to everyone's.`)
        check(await db.from('shoot_items').update({ script_override: value as unknown as Json }).in('id', items.map(item => item.id)))
        done.push(`${group.code}: ${person!.name}'s wording ${value === null ? 'cleared' : 'set'}`)
      }
    }
    if (!done.length) return failure('Nothing to change: give each entry something to change.')
    return text({ changed: done, organisation: org.name, shoot: bundle.shoot.code, link: link(paths.shoot(bundle.shoot.code)) })
  }))

  server.registerTool('remove_from_shot_list', {
    title: 'Remove from shot list',
    description: 'Take hooks, VOs or CTAs off a draft shoot\'s shot list, by code, for everyone filming them (with any per-person wording). One written on this shoot that no other shoot uses is deleted; Library ones stay in the Library. Confirm with the person first.',
    inputSchema: z.object({ shoot: shootArg, codes: z.array(z.string().min(2).max(10)).min(1).max(100), organisation: organisationArg }),
    annotations: { readOnlyHint: false, destructiveHint: true }
  }, guarded(async ({ shoot: code, codes }: { shoot: string, codes: string[], organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, code)
    requireDraft(bundle, 'its shot list')
    const groups = codes.map(entry => findGroup(bundle, entry))
    await removeFromShotList(db, bundle, groups)
    return text({ removed: groups.map(group => group.code), organisation: org.name, shoot: bundle.shoot.code, link: link(paths.shoot(bundle.shoot.code)) })
  }))

  // --- VOs ------------------------------------------------------------------------------------------
  server.registerTool('update_vo', {
    title: 'Update VO',
    description: 'Change a VO on a shoot: its beats (with alternate wordings), title, feature, notes, source link and channel (one its writer is on: everyone on the shoot who is on it reads the VO, there only; with none, everyone on each of the writer\'s channels reads it there), and put it on the shot list. Only its writer or the team can. A VO on the shot list of a draft keeps its lines in step.',
    inputSchema: z.object({
      shoot: shootArg,
      vo: z.string().min(2).max(60).describe('The VO\'s code on the shot list (e.g. V02) or its id (from add_vo)'),
      beats: z.array(beatInput).min(1).max(20).optional().describe('Every beat of its format, in order'),
      title: z.string().max(120).nullable().optional(),
      feature: z.string().max(120).nullable().optional().describe('The product feature it\'s about, by name (null: the product as a whole)'),
      channel: z.string().max(120).nullable().optional().describe('The channel it\'s for, by name: one its writer is on, and everyone on it reads it (null: each of the writer\'s channels)'),
      notes: z.string().max(4000).nullable().optional(),
      source_url: z.string().url().max(500).nullable().optional().describe('A reference video'),
      on_plan: z.boolean().optional().describe('true: put it on the shot list (a draft VO from add_vo isn\'t on it yet)'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async (input: {
    shoot: string, vo: string, beats?: BeatInput[], title?: string | null, feature?: string | null, channel?: string | null,
    notes?: string | null, source_url?: string | null, on_plan?: boolean, organisation?: string
  }, org, db) => {
    let bundle = await loadShoot(db, input.shoot)
    requireNotLive(bundle)
    const byCode = groupShotList(bundle.items).find(group => group.kind === 'body' && same(group.code, input.vo))
    const voId = byCode?.template_id ?? input.vo.trim()
    if (!/^[0-9a-f-]{36}$/i.test(voId)) return failure(`There's no VO ${input.vo} on ${bundle.shoot.code}'s shot list.`)
    const vo = check(await db.from('body_templates').select('*, format:formats(code, beats)').eq('id', voId).maybeSingle())
    if (!vo || vo.product_id !== bundle.shoot.product_id) return failure(`That VO isn't for ${bundle.product.name}.`)
    const onList = groupShotList(bundle.items).some(group => group.template_id === vo.id)
    if (onList || input.on_plan) requireDraft(bundle, 'its VOs')

    const patch: Update<'body_templates'> = {}
    if (input.beats) {
      const format = vo.format as { code: string, beats: string[] } | null
      const beats = orderedBeats(format?.beats ?? input.beats.map(beat => beat.beat), input.beats, format?.code ?? 'Its format')
      patch.beats = beats as unknown as Json
      patch.est_seconds = estimateSeconds(firstWordingsScript(beats), await pace(db)) || null
    }
    if (input.title !== undefined) patch.title = input.title?.trim() || null
    if (input.notes !== undefined) patch.notes = input.notes?.trim() || null
    if (input.source_url !== undefined) patch.source_url = input.source_url
    if (input.feature !== undefined) {
      if (input.feature === null) patch.feature_id = null
      else {
        const feature = check(await db.from('product_features').select('id').eq('product_id', vo.product_id).ilike('name', input.feature.trim()).maybeSingle())
        if (!feature) return failure(`${bundle.product.name} has no feature called "${input.feature}" (list_brands shows its features).`)
        patch.feature_id = feature.id
      }
    }
    // its channel: one its writer is on; everyone on it reads the VO
    if (input.channel !== undefined) {
      if (input.channel === null) patch.cast_channel_id = null
      else {
        const channelId = byNames(bundle.channels, [input.channel], `channel on ${bundle.shoot.code}`)[0]!.id
        if (!vo.person_id || !(bundle.channelPeople?.[channelId] ?? []).includes(vo.person_id)) {
          return failure(`Its writer isn't on ${input.channel}: pick one of their channels.`)
        }
        patch.cast_channel_id = channelId
      }
    }
    const saved = (Object.keys(patch).length
      ? check(await db.from('body_templates').update(patch).eq('id', vo.id).select('*').single())
      : check(await db.from('body_templates').select('*').eq('id', vo.id).single()))!
    let code = groupShotList(bundle.items).find(group => group.template_id === vo.id)?.code ?? null
    if (onList || input.on_plan) {
      const added = await syncVoOnPlan(db, bundle, saved)
      code = code ?? added[0]?.code ?? null
      bundle = await loadShoot(db, bundle.shoot.code)
    }
    return text({
      updated: 'VO',
      organisation: org.name,
      shoot: bundle.shoot.code,
      code,
      on_shot_list: !!code,
      changed: Object.keys(patch),
      link: link(paths.vo(bundle.shoot.code, vo.id))
    })
  }))

  // --- b-roll -------------------------------------------------------------------------------------------
  /** A b-roll section: a format on the plan (its b-roll beats); "general" names older shots with no format (none are added any more). */
  function sectionOf(bundle: LoadedShoot, section: string, adding = false) {
    // b-roll is only ever a format beat's (Joe, 2026-12-02): "general" names older shots, never new ones
    if (same(section, 'general') && adding) throw new Error(`B-roll goes under a format's beat, never in "general": product shots there would fill gaps in any beat. Use one of ${bundle.shoot.code}'s formats (${planFormats(bundle).map(entry => entry.code).join(', ') || 'none yet'}); a format can have a beat for product shots.`)
    if (same(section, 'general')) return { formatId: null as string | null, code: 'general', beats: null as string[] | null }
    const format = planFormats(bundle).find(entry => same(entry.code, section))
    if (!format) throw new Error(`${section.toUpperCase()} isn't on ${bundle.shoot.code}'s plan. Sections are its formats (${planFormats(bundle).map(entry => entry.code).join(', ') || 'none yet'}) and "general".`)
    return {
      formatId: format.id,
      code: format.code,
      beats: brollBeats(format)
    }
  }

  /** b-roll under the VOs: a draft, or a shoot whose b-roll is written under its VOs already */
  const underVos = (bundle: LoadedShoot) => bundle.shoot.status === 'draft' || bundle.broll.some(shot => !!shot.body_template_id)
  /** A VO's beat (and section) on the shoot that's filmed over b-roll, by the VO's code. */
  function voPlace(bundle: LoadedShoot, vo: string, beat: string | undefined, part = 1) {
    const group = groupShotList(bundle.items).find(entry => entry.kind === 'body' && same(entry.code, vo))
    if (!group) throw new Error(`There's no VO ${vo.toUpperCase()} on ${bundle.shoot.code}: its VOs are ${groupShotList(bundle.items).filter(entry => entry.kind === 'body').map(entry => entry.code).join(', ') || 'none yet'}.`)
    const item = group.items[0]!
    const beats = item.format ? brollBeats(item.format) : []
    const name = beats.find(entry => same(entry, beat ?? ''))
    if (!name) throw new Error(`${group.code}'s beats shown over b-roll are ${beats.join(', ') || 'none'}${beat ? `, not "${beat}"` : ': say which'}.`)
    const sections = allSections(parseBeats(item.script_snapshot)).filter(section => section.beat === name).length || 1
    if (part > sections) throw new Error(`${group.code}'s ${name} beat has ${sections === 1 ? 'one section' : `${sections} sections`}, so there's no part ${part}.`)
    return { templateId: group.template_id, code: group.code, beat: name, part }
  }
  /** The next place and number under a VO's beat (section). */
  const nextUnder = (shots: LoadedShoot['broll'], place: { templateId: string, beat: string, part: number }) => {
    const under = voBeatShots(shots, place.templateId, place.beat, place.part)
    return { position: Math.max(0, ...under.map(shot => shot.position ?? 0)) + 1, shot_number: Math.max(0, ...under.map(shot => shot.shot_number ?? 0)) + 1 }
  }
  /** Put a shot at `order` (from 1) under its beat: the others there are numbered around it. */
  async function placeAt(db: ConnectorDb, bundle: LoadedShoot, shotId: string, order: number) {
    const shot = bundle.broll.find(entry => entry.id === shotId)!
    const under = voBeatShots(bundle.broll, shot.body_template_id!, shot.beat, shot.part ?? 1).filter(entry => entry.id !== shotId)
    under.splice(Math.max(0, Math.min(under.length, order - 1)), 0, shot)
    for (const [index, entry] of under.entries()) {
      if (entry.position === index + 1) continue
      check(await db.from('broll_shots').update({ position: index + 1 }).eq('id', entry.id))
      entry.position = index + 1
    }
  }

  server.registerTool('add_broll', {
    title: 'Add b-roll',
    description: 'Add b-roll shots to a shoot: under a VO\'s beat (vo, beat, and part for a beat\'s further section), at the end of its shots or at `order`. same_as puts another VO\'s shot here too (one shot, filmed together; a library shot\'s clip is used here too). ' + BROLL_UNDER_VOS + ' For an older shoot past draft: section (a format code) and beat, and optionally a feature. ' + BROLL_SHARING,
    inputSchema: z.object({
      shoot: shootArg,
      shots: z.array(z.object({
        vo: z.string().max(20).optional().describe('The VO code whose beat it goes under, e.g. V03'),
        part: z.number().int().min(1).max(10).optional().describe('The beat\'s section (a beat with more to say: 2, 3…); default 1'),
        order: z.number().int().min(1).max(50).optional().describe('Its place in the beat\'s order (from 1); default the end'),
        same_as: z.string().uuid().optional().describe('Another VO\'s shot (an id) to use here too: filmed together, one clip for both; description is then optional'),
        section: z.string().max(20).optional().describe('Older shoots past draft only: a format code on the plan'),
        beat: z.string().max(60).optional().describe('The beat it goes under'),
        description: z.string().min(1).max(500).optional().describe('What to film'),
        feature: z.string().max(120).optional().describe('Older shoots only: the product feature it shows, by name')
      })).min(1).max(50),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async ({ shoot: code, shots }: {
    shoot: string, shots: { vo?: string, part?: number, order?: number, same_as?: string, section?: string, beat?: string, description?: string, feature?: string }[], organisation?: string
  }, org, db) => {
    const bundle = await loadShoot(db, code)
    requireNotLive(bundle)
    if (underVos(bundle)) {
      let order = Math.max(0, ...bundle.broll.map(shot => shot.sort_order))
      const added: { id: string, vo: string, beat: string, part?: number, order: number, description: string, filmed_with?: string }[] = []
      for (const shot of shots) {
        if (!shot.vo) throw new Error(`B-roll on ${bundle.shoot.code} goes under a VO's beat: say which VO (vo) and beat.`)
        if (shot.section || shot.feature) throw new Error('B-roll under the VOs has no sections or features: give vo, beat (and part).')
        const place = voPlace(bundle, shot.vo, shot.beat, shot.part ?? 1)
        const other = shot.same_as ? bundle.broll.find(entry => entry.id === shot.same_as) : undefined
        if (shot.same_as && (!other || !other.body_template_id)) throw new Error(`There's no VO b-roll shot ${shot.same_as} on ${bundle.shoot.code}.`)
        if (!other && !shot.description?.trim()) throw new Error('Say what to film (description), or give same_as.')
        const group = other && !other.from_library ? other.film_group ?? crypto.randomUUID() : null
        if (other && group && !other.film_group) {
          check(await db.from('broll_shots').update({ film_group: group }).eq('id', other.id))
          other.film_group = group
        }
        const row = check(await db.from('broll_shots').insert({
          shoot_id: bundle.shoot.id, channel_id: null, body_template_id: place.templateId, beat: place.beat, part: place.part,
          ...nextUnder(bundle.broll, place),
          description: shot.description?.trim() || other!.description,
          product_visible: other?.product_visible ?? true,
          from_library: other?.from_library ?? false,
          film_group: group,
          sort_order: ++order
        }).select('*').single())!
        for (const tick of other?.from_library ? (bundle.libraryBroll ?? []).filter(entry => entry.shot_id === other.id) : []) {
          check(await db.from('shoot_library_broll').insert({ shoot_id: bundle.shoot.id, shot_id: row.id, library_clip_id: tick.clip.id }))
        }
        bundle.broll.push({ ...row, feature: null })
        if (shot.order) await placeAt(db, bundle, row.id, shot.order)
        const placed = bundle.broll.find(entry => entry.id === row.id)!
        added.push({
          id: row.id, vo: place.code, beat: place.beat, part: place.part > 1 ? place.part : undefined, order: placed.position ?? 1, description: placed.description,
          filmed_with: other ? `${voOfShot(bundle.items, other)?.code ?? ''} ${other.beat}`.trim() : undefined
        })
      }
      return text({ added, organisation: org.name, shoot: bundle.shoot.code, link: link(`${paths.shoot(bundle.shoot.code)}?tab=vos`) })
    }
    const features = list(await db.from('product_features').select('id, name').eq('product_id', bundle.shoot.product_id))
    let order = Math.max(0, ...bundle.broll.map(shot => shot.sort_order))
    const rows: { shoot_id: string, channel_id: null, format_id: string | null, beat: string, description: string, feature_id: string | null, sort_order: number }[] = []
    const beatIn = (section: ReturnType<typeof sectionOf>, beat: string | undefined) => {
      if (!section.beats) return beat?.trim() || 'product'
      const name = section.beats.find(entry => same(entry, beat ?? ''))
      if (!name) throw new Error(`${section.code}'s beats shown over b-roll are ${section.beats.join(', ') || 'none'}${beat ? `, not "${beat}"` : ': say which'}.`)
      return name
    }
    for (const shot of shots) {
      if (!shot.section || !shot.description) throw new Error(`${bundle.shoot.code}'s b-roll is by format: give section (a format code), beat and description.`)
      const section = sectionOf(bundle, shot.section, true)
      const beat = beatIn(section, shot.beat)
      let featureId: string | null = null
      if (shot.feature) {
        requireDraft(bundle, 'a b-roll shot\'s feature')
        featureId = byNames(features, [shot.feature], `feature of ${bundle.product.name}`)[0]!.id
      }
      rows.push({ shoot_id: bundle.shoot.id, channel_id: null, format_id: section.formatId, beat, description: shot.description.trim(), feature_id: featureId, sort_order: ++order })
    }
    const added = list(await db.from('broll_shots').insert(rows).select('id, format_id, beat, description'))
    const codeOf = (formatId: string | null) => planFormats(bundle).find(format => format.id === formatId)?.code ?? 'general'
    return text({
      added: added.map(shot => ({ id: shot.id, section: codeOf(shot.format_id), beat: shot.beat, description: shot.description })),
      organisation: org.name,
      shoot: bundle.shoot.code,
      link: link(`${paths.shoot(bundle.shoot.code)}?tab=${underVos(bundle) ? 'vos' : 'broll'}`)
    })
  }))

  server.registerTool('update_broll', {
    title: 'Update b-roll',
    description: 'Change b-roll shots on a shoot, by id (get_shoot lists them): what to film, its place in its beat\'s order (order), or the beat (and part) of its VO it goes under; an older shoot\'s shot: the beat it goes under, or (while it\'s a draft) the product feature it\'s for. A library shot (a library clip on the list as a shot of its own) takes its clip\'s description (change the clip with update_library_clip); its feature (the VOs it plays under: library clips have no features of their own) can change until the shoot goes to editing, as long as the clip never plays twice in one video. film_with films a shot together with other shots (they stay their own shots, but the checklist shows them as one card and one clip fills them all): only shots filmed the same way, structured videos\' shots together, text videos\' shots together, stills only with stills, never a library shot; [] films it on its own again. ' + BROLL_SHARING,
    inputSchema: z.object({
      shoot: shootArg,
      shots: z.array(z.object({
        id: z.string().uuid(),
        description: z.string().min(1).max(500).optional(),
        beat: z.string().max(60).optional(),
        part: z.number().int().min(1).max(10).optional().describe('A VO shot: the beat\'s section it goes under (with beat, or on its own for the same beat)'),
        order: z.number().int().min(1).max(50).optional().describe('A VO shot: its place in its beat\'s order, from 1'),
        feature: z.string().max(120).nullable().optional().describe('Older shoots only: the feature it shows, by name; null: generic'),
        film_with: z.array(z.string().uuid()).max(50).optional().describe('The shots it\'s filmed together with (exactly these; [] for on its own)')
      })).min(1).max(50),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async ({ shoot: code, shots }: { shoot: string, shots: { id: string, description?: string, beat?: string, part?: number, order?: number, feature?: string | null, film_with?: string[] }[], organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, code)
    requireNotLive(bundle)
    const features = list(await db.from('product_features').select('id, name').eq('product_id', bundle.shoot.product_id))
    const formats = planFormats(bundle)
    const changed: string[] = []
    for (const change of shots) {
      const shot = bundle.broll.find(entry => entry.id === change.id)
      if (!shot) throw new Error(`There's no b-roll shot ${change.id} on ${bundle.shoot.code}.`)
      const clip = shot.from_library ? (bundle.libraryBroll ?? []).find(tick => tick.shot_id === shot.id)?.clip : undefined
      const patch: Update<'broll_shots'> = {}
      if (change.description !== undefined) {
        if (shot.from_library) throw new Error(`"${shot.description}" is a library shot: it takes its clip's description. Change the clip with update_library_clip.`)
        patch.description = change.description.trim()
      }
      if (shot.body_template_id) {
        if (change.feature !== undefined) throw new Error('B-roll under the VOs has no feature tags: the VO says what it\'s about.')
        if (change.beat !== undefined || change.part !== undefined) {
          // another beat (or section) of its VO: a new folder, so only while it's a draft
          requireDraft(bundle, 'which beat a b-roll shot goes under')
          const place = voPlace(bundle, voOfShot(bundle.items, shot)?.code ?? '', change.beat ?? shot.beat, change.part ?? 1)
          if (place.beat !== shot.beat || place.part !== (shot.part ?? 1)) {
            const at = nextUnder(bundle.broll, place)
            check(await db.from('broll_shots').update({ beat: place.beat, part: place.part, ...at }).eq('id', shot.id))
            Object.assign(shot, { beat: place.beat, part: place.part, ...at })
            if (!changed.includes(shot.id)) changed.push(shot.id)
          }
        }
        if (change.order !== undefined) {
          await placeAt(db, bundle, shot.id, change.order)
          if (!changed.includes(shot.id)) changed.push(shot.id)
        }
      } else if (change.order !== undefined || change.part !== undefined) {
        throw new Error(`"${shot.description}" isn't under a VO: only VO shots have an order and part.`)
      }
      if (change.beat !== undefined && !shot.body_template_id) {
        const format = formats.find(entry => entry.id === shot.format_id)
        const section = sectionOf(bundle, format?.code ?? 'general')
        patch.beat = section.beats ? section.beats.find(beat => same(beat, change.beat!)) ?? (() => { throw new Error(`${section.code}'s b-roll beats are ${section.beats!.join(', ')}.`) })() : change.beat.trim()
      }
      if (change.feature !== undefined) {
        const featureId = change.feature === null ? null : byNames(features, [change.feature], `feature of ${bundle.product.name}`)[0]!.id
        if (shot.from_library && clip) {
          // nobody films a library shot, so no folder hangs on its feature: it can change until editing
          if (['editing', 'edited'].includes(bundle.shoot.status)) throw new Error(`${bundle.shoot.code} has gone to editing: its library b-roll is set.`)
          if (!libraryClipFits(libraryPlaces(bundle, shot.id).get(clip.id) ?? [], { format_id: shot.format_id, text_format_id: null, feature_id: featureId })) {
            throw new Error(`Library clip "${clip.description}" would play twice in one video with that feature: it's on this format already.`)
          }
        } else {
          requireDraft(bundle, 'a b-roll shot\'s feature')
        }
        patch.feature_id = featureId
      }
      if (change.film_with !== undefined) {
        // filmed together: one card on the checklist, one clip for them all (filmGroups.ts)
        for (const id of change.film_with) {
          const other = bundle.broll.find(entry => entry.id === id)
          if (!other) throw new Error(`There's no b-roll shot ${id} on ${bundle.shoot.code}.`)
          if (!canFilmTogether(shot, other)) throw new Error(`"${shot.description}" and "${other.description}" can't be filmed together: only shots filmed the same way (structured videos' shots together, text videos' shots together, stills only with stills, never a library shot).`)
        }
        const groups = filmTogether(bundle.broll, shot, change.film_with, () => crypto.randomUUID())
        for (const [id, group] of [...groups].sort(([, a], [, b]) => Number(a !== null) - Number(b !== null))) {
          check(await db.from('broll_shots').update({ film_group: group }).eq('id', id))
          bundle.broll.find(entry => entry.id === id)!.film_group = group
          if (!changed.includes(id)) changed.push(id)
        }
      }
      if (!Object.keys(patch).length) continue
      check(await db.from('broll_shots').update(patch).eq('id', shot.id))
      if (!changed.includes(shot.id)) changed.push(shot.id)
    }
    if (!changed.length) return failure('Nothing to change.')
    return text({
      updated: changed.length,
      organisation: org.name,
      shoot: bundle.shoot.code,
      link: link(`${paths.shoot(bundle.shoot.code)}?tab=${underVos(bundle) ? 'vos' : 'broll'}`)
    })
  }))

  server.registerTool('remove_broll', {
    title: 'Remove b-roll',
    description: 'Take b-roll shots off a draft shoot\'s list, by id (get_shoot lists them), or every shot in a section. Confirm with the person first.',
    inputSchema: z.object({
      shoot: shootArg,
      ids: z.array(z.string().uuid()).max(200).optional(),
      section: z.string().max(20).optional().describe('Every shot in this section: a VO code (its b-roll), a format code (an older shoot\'s), "general", or "all"'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: true }
  }, guarded(async ({ shoot: code, ids, section }: { shoot: string, ids?: string[], section?: string, organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, code)
    requireDraft(bundle, 'its b-roll list')
    let targets = bundle.broll.filter(shot => ids?.includes(shot.id))
    const unknown = (ids ?? []).filter(id => !bundle.broll.some(shot => shot.id === id))
    if (unknown.length) return failure(`These aren't b-roll shots on ${bundle.shoot.code}: ${unknown.join(', ')}.`)
    const textShots = targets.filter(shot => shot.text_format_id)
    if (textShots.length) return failure(`${textShots.map(shot => `${shot.text_format?.code ?? 'A text video format'} shot ${shot.position}`).join(', ')} come with their text video format: take the format off the shoot instead.`)
    if (section) {
      const formatIds = planFormats(bundle).map(format => format.id)
      const structured = bundle.broll.filter(shot => !shot.text_format_id)
      const vo = groupShotList(bundle.items).find(entry => entry.kind === 'body' && same(entry.code, section))
      const inSection = same(section, 'all')
        ? structured
        : vo
          ? structured.filter(shot => shot.body_template_id === vo.template_id)
          : same(section, 'general')
            ? structured.filter(shot => !shot.body_template_id && (!shot.format_id || !formatIds.includes(shot.format_id)))
            : structured.filter(shot => shot.format_id === sectionOf(bundle, section).formatId)
      targets = [...new Map([...targets, ...inSection].map(shot => [shot.id, shot])).values()]
    }
    if (!targets.length) return failure('Nothing to remove.')
    for (let i = 0; i < targets.length; i += 200) check(await db.from('broll_shots').delete().in('id', targets.slice(i, i + 200).map(shot => shot.id)))
    return text({ removed: targets.length, organisation: org.name, shoot: bundle.shoot.code, link: link(`${paths.shoot(bundle.shoot.code)}?tab=${underVos(bundle) ? 'vos' : 'broll'}`) })
  }))

  // --- the b-roll libraries -----------------------------------------------------------------------------
  server.registerTool('get_broll_library', {
    title: 'Get b-roll library',
    description: 'B-roll earlier shoots filmed that this shoot can use instead of filming it again (B-roll libraries: the product\'s library, and the general one for clips without the product in them). For each of the shoot\'s b-roll shots, the library clips that fit it, best first: the most alike description, then this product\'s before general ones; `good` ones are worth suggesting, `on_shoot` ones are on the shoot already. Library clips have no beats or features: a shoot puts one under whatever beat suits it. Library shots (a library clip on the list as a shot of its own) say so, with the VO and beat they play under (an older shoot\'s: their feature) and the clip\'s channels. Add clips with use_library_broll; list_broll_library shows the whole library.',
    inputSchema: z.object({ shoot: shootArg, organisation: organisationArg }),
    annotations: { readOnlyHint: true }
  }, guarded(async ({ shoot: code }: { shoot: string, organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, code)
    const clips = list(await db.from('broll_library').select('*').eq('archived', false).or(`product_id.eq.${bundle.product.id},product_id.is.null`))
    const fit = { productId: bundle.product.id, channelIds: bundle.channels.map(channel => channel.id) }
    const channelName = (id: string | null) => bundle.channels.find(channel => channel.id === id)?.name ?? null
    const onShoot = new Set((bundle.libraryBroll ?? []).map(tick => tick.clip.id))
    const features = list(await db.from('product_features').select('id, name').eq('product_id', bundle.shoot.product_id))
    const channelsOf = (clip: { channel_ids: string[] }) => clip.channel_ids.length ? clip.channel_ids.map(id => channelName(id) ?? 'another channel') : 'every'
    const libraryShot = (shot: (typeof bundle.broll)[number]) => {
      const clip = (bundle.libraryBroll ?? []).find(tick => tick.shot_id === shot.id)?.clip
      return {
        id: shot.id,
        beat: shot.beat,
        description: shot.description,
        library_shot: true,
        ...(shot.body_template_id
          ? { vo: voOfShot(bundle.items, shot)?.code ?? null, part: (shot.part ?? 1) > 1 ? shot.part : undefined }
          : { feature: features.find(feature => feature.id === shot.feature_id)?.name ?? 'generic' }),
        clip_id: clip?.id,
        channels: clip ? channelsOf(clip) : undefined
      }
    }
    return text({
      organisation: org.name,
      shoot: bundle.shoot.code,
      library_clips: clips.length,
      shots: bundle.broll.filter(shot => shot.status !== 'skipped').map(shot => shot.from_library ? libraryShot(shot) : {
        id: shot.id,
        beat: shot.beat,
        description: shot.description,
        ticked: (bundle.libraryBroll ?? []).filter(tick => tick.shot_id === shot.id).map(tick => tick.clip.id),
        fits: libraryMatches(clips, shot, fit).slice(0, 8).map(match => ({
          on_shoot: onShoot.has(match.clip.id) || undefined,
          clip_id: match.clip.id,
          description: match.clip.description,
          library: match.clip.product_id ? 'product' : 'general',
          channels: channelsOf(match.clip),
          likeness: Math.round(match.likeness * 100) / 100,
          good: match.good
        }))
      }),
      link: link(`${paths.shoot(bundle.shoot.code)}?tab=${underVos(bundle) ? 'vos' : 'broll'}`)
    })
  }))

  server.registerTool('list_broll_library', {
    title: 'List b-roll library',
    description: 'The organisation\'s whole b-roll library, as Library → B-roll lists it: every clip earlier shoots filmed (copied in when a shoot goes Live), uploaded or brought in, in its product\'s library or the general one (no product in it, usable for any product). Each clip has its id, description, library, the channels it\'s for ("every" when it\'s for none in particular), the channel that filmed it, where it came from, its length, whether it\'s archived, whether Klip has edited it yet, and the shoots that use it. Filter by library, channel, a search of the descriptions, the shoot it came from, or ids; archived clips only when asked. A page at a time (offset, limit). Clips have no beats or features. Change clips with update_library_clip; use them on a shoot with use_library_broll.',
    inputSchema: z.object({
      library: z.string().max(120).optional().describe('"general", or a product\'s name; leave out for every library'),
      channel: z.string().max(120).optional().describe('A channel\'s name or handle: the clips for it, and those for every channel'),
      search: z.string().max(200).optional().describe('Words that must all be in the description'),
      from_shoot: z.string().max(20).optional().describe('A shoot code: the clips it filmed'),
      ids: z.array(z.string().uuid()).max(200).optional(),
      archived: z.enum(['no', 'yes', 'only']).optional().describe('no (default): leave archived clips out; yes: include them; only: just them'),
      unused: z.boolean().optional().describe('true: only clips no shoot uses yet'),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(200).optional().describe('Default 50'),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: true }
  }, guarded(async (args: { library?: string, channel?: string, search?: string, from_shoot?: string, ids?: string[], archived?: 'no' | 'yes' | 'only', unused?: boolean, offset?: number, limit?: number, organisation?: string }, org, db) => {
    const [clips, channels, products, shoots] = await Promise.all([
      db.from('broll_library').select('*').order('created_at', { ascending: false }),
      db.from('channels').select('id, name, slug'),
      db.from('products').select('id, name, brand:brands(name)'),
      db.from('shoots').select('id, code')
    ]).then(results => results.map(result => list(result as { data: unknown[] | null, error: { message: string } | null }))) as [
      Row<'broll_library'>[], { id: string, name: string, slug: string }[], { id: string, name: string, brand: { name: string } | null }[], { id: string, code: string }[]
    ]
    const uses = new Map<string, string[]>()
    for (let i = 0; i < clips.length; i += 200) {
      const ids = clips.slice(i, i + 200).map(clip => clip.id)
      const rows = list(await db.from('shoot_library_broll').select('library_clip_id, shoot_id').in('library_clip_id', ids))
      for (const row of rows) {
        const code = shoots.find(shoot => shoot.id === row.shoot_id)?.code ?? 'a shoot'
        uses.set(row.library_clip_id, [...new Set([...(uses.get(row.library_clip_id) ?? []), code])])
      }
    }
    const channelOf = (name: string) => channels.find(channel => same(channel.name, name) || same(channel.slug, name.replace(/^@/, '')))
      ?? (() => { throw new Error(`No channel called "${name}". There's ${channels.map(channel => channel.name).join(', ') || 'none'}.`) })()
    const channelName = (id: string | null) => channels.find(channel => channel.id === id)?.name ?? null
    const productName = (id: string | null) => {
      const product = products.find(entry => entry.id === id)
      return product ? `${product.brand?.name ? `${product.brand.name} — ` : ''}${product.name}` : 'a removed product'
    }
    let wantedProduct: string | null | undefined
    if (args.library?.trim()) {
      if (same(args.library, 'general')) wantedProduct = null
      else {
        const product = products.find(entry => same(entry.name, args.library!) || same(productName(entry.id), args.library!))
        if (!product) throw new Error(`No library called "${args.library}". There's general, ${products.map(entry => entry.name).join(', ') || 'and no products'}.`)
        wantedProduct = product.id
      }
    }
    const channel = args.channel?.trim() ? channelOf(args.channel) : null
    const shoot = args.from_shoot?.trim() ? shoots.find(entry => same(entry.code, args.from_shoot!)) ?? (() => { throw new Error(`There's no shoot ${args.from_shoot}.`) })() : null
    const words = (args.search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const archived = args.archived ?? 'no'
    const matching = clips.filter(clip =>
      (archived === 'yes' || (archived === 'only' ? clip.archived : !clip.archived))
      && (wantedProduct === undefined || clip.product_id === wantedProduct)
      && (!channel || !clip.channel_ids.length || clip.channel_ids.includes(channel.id))
      && (!shoot || clip.source_shoot_id === shoot.id)
      && (!args.ids?.length || args.ids.includes(clip.id))
      && (!args.unused || !uses.has(clip.id))
      && words.every(word => clip.description.toLowerCase().includes(word)))
    const offset = args.offset ?? 0
    const limit = args.limit ?? 50
    const page = matching.slice(offset, offset + limit)
    const libraries = new Map<string, number>()
    for (const clip of clips.filter(entry => !entry.archived)) {
      const name = clip.product_id ? productName(clip.product_id) : 'general'
      libraries.set(name, (libraries.get(name) ?? 0) + 1)
    }
    return text({
      organisation: org.name,
      in_the_library: Object.fromEntries(libraries),
      archived: clips.filter(clip => clip.archived).length,
      matching: matching.length,
      showing: page.length ? `${offset + 1}–${offset + page.length} of ${matching.length}` : `none of ${matching.length}`,
      ...(offset + page.length < matching.length ? { next_offset: offset + page.length } : {}),
      clips: page.map(clip => ({
        id: clip.id,
        description: clip.description,
        library: clip.product_id ? productName(clip.product_id) : 'general',
        channels: clip.channel_ids.length ? clip.channel_ids.map(id => channelName(id) ?? 'another channel') : 'every',
        filmed_on: channelName(clip.channel_id) ?? 'no channel in particular',
        from: clip.source_shoot_id ? shoots.find(entry => entry.id === clip.source_shoot_id)?.code ?? 'a shoot' : 'uploaded or brought in',
        seconds: clip.duration === null ? null : Math.round(Number(clip.duration) * 10) / 10,
        edited: !!clip.source_shoot_id || !!clip.edit_version,
        used_on: uses.get(clip.id) ?? [],
        ...(clip.archived ? { archived: true } : {})
      })),
      link: link('/library?tab=broll')
    })
  }))

  server.registerTool('update_library_clip', {
    title: 'Update library clip',
    description: 'Change b-roll library clips (the organisation\'s admins only), as Library → B-roll does: the channels whose videos may use one (an empty list: every channel, only when nothing gives the channel away, e.g. hands only), its description (later shoots find clips by it, so say what\'s in the shot), and archiving it (later shoots can\'t use it; it stays in Dropbox for recipes that already play it) or restoring it. Library clips have no beats or features: a library shot\'s beat and feature are set on the shoot (update_broll). Library shots on shoots that aren\'t Live take a new description. Clip ids come from list_broll_library or get_broll_library. Confirm archiving with the person first.',
    inputSchema: z.object({
      clips: z.array(z.object({
        id: z.string().uuid(),
        description: z.string().min(1).max(500).optional(),
        channels: z.array(z.string().max(120)).max(50).optional().describe('Channel names or handles; [] for every channel'),
        archived: z.boolean().optional().describe('true archives it, false restores it')
      })).min(1).max(100),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async ({ clips: changes }: { clips: { id: string, description?: string, channels?: string[], archived?: boolean }[], organisation?: string }, org, db) => {
    const clips = list(await db.from('broll_library').select('*').in('id', changes.map(change => change.id)))
    const channels = list(await db.from('channels').select('id, name, slug'))
    const channelOf = (name: string) => channels.find(channel => same(channel.name, name) || same(channel.slug, name.replace(/^@/, '')))
      ?? (() => { throw new Error(`No channel called "${name}". There's ${channels.map(channel => channel.name).join(', ') || 'none'}.`) })()
    const updated: { id: string, description: string, channels: string[] | 'every', archived: boolean }[] = []
    for (const change of changes) {
      const clip = clips.find(entry => entry.id === change.id)
      if (!clip) throw new Error(`There's no library clip ${change.id}: list_broll_library lists them.`)
      const patch: Update<'broll_library'> = {}
      if (change.description !== undefined) patch.description = change.description.trim()
      if (change.channels !== undefined) patch.channel_ids = [...new Set(change.channels.map(name => channelOf(name).id))]
      if (change.archived !== undefined && change.archived !== clip.archived) patch.archived = change.archived
      if (!Object.keys(patch).length) continue
      const rows = list(await db.from('broll_library').update(patch).eq('id', clip.id).select('*'))
      if (!rows.length) throw new Error('Only the organisation\'s admins can change library clips.')
      const row = rows[0]!
      // its library shots on shoots not yet Live take its new description
      if (patch.description) {
        const ticks = list(await db.from('shoot_library_broll').select('shot_id, shoot:shoots(status)').eq('library_clip_id', clip.id)) as unknown as { shot_id: string, shoot: { status: string } | null }[]
        const open = ticks.filter(tick => tick.shoot && tick.shoot.status !== 'edited').map(tick => tick.shot_id)
        if (open.length) check(await db.from('broll_shots').update({ description: patch.description }).in('id', open).eq('from_library', true))
      }
      updated.push({
        id: row.id,
        description: row.description,
        channels: row.channel_ids.length ? row.channel_ids.map(id => channels.find(channel => channel.id === id)?.name ?? 'another channel') : 'every',
        archived: row.archived
      })
    }
    if (!updated.length) return failure('Nothing to change.')
    return text({ updated, organisation: org.name, link: link('/library?tab=broll') })
  }))

  server.registerTool('use_library_broll', {
    title: 'Use library b-roll',
    description: 'Use library clips on a shoot instead of filming them again, or take them off (until the shoot goes to editing). A clip added for a structured video\'s b-roll becomes a library shot of its own, at the end of the VO beat of the shot you name (or the vo, beat and part you give; an older shoot: the section and beat), with the clip\'s description: nobody films it, and it\'s used on the channels it\'s for, or every channel when it\'s for none in particular. A clip added for a text video format\'s shot (a fixed place in the format) fills that shot. A library shot is for the named shot\'s feature unless you give one (feature: a name, or null for generic): it then only plays under VOs about that feature (library clips have no features of their own). A clip never plays twice in one video: it can go on another format, or another feature\'s shots in the same format, but not twice in one format otherwise. Use clip ids from get_broll_library, and say what you added.',
    inputSchema: z.object({
      shoot: shootArg,
      ticks: z.array(z.object({
        clip_id: z.string().uuid(),
        shot_id: z.string().uuid().optional().describe('Adding: a shot whose beat the library shot goes under (a text video format\'s shot: the shot it fills). Taking off: the library shot, or the shot the clip fills'),
        vo: z.string().max(20).optional().describe('Adding without shot_id: the VO whose beat it goes under (b-roll under the VOs)'),
        part: z.number().int().min(1).max(10).optional().describe('Adding with vo: the beat\'s section; default 1'),
        section: z.string().max(20).optional().describe('Adding without shot_id, an older shoot past draft: a format code on the plan'),
        beat: z.string().max(60).optional().describe('Adding without shot_id: the beat it goes under'),
        feature: z.string().max(120).nullable().optional().describe('Adding a library shot: the product feature it\'s for (it only plays under VOs about it), by name; null for generic. Defaults to the named shot\'s'),
        use: z.boolean().describe('true adds it, false takes it off')
      })).min(1).max(100),
      organisation: organisationArg
    }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async ({ shoot: code, ticks }: { shoot: string, ticks: { clip_id: string, shot_id?: string, vo?: string, part?: number, section?: string, beat?: string, feature?: string | null, use: boolean }[], organisation?: string }, org, db) => {
    const bundle = await loadShoot(db, code)
    if (['editing', 'edited'].includes(bundle.shoot.status)) return failure(`${bundle.shoot.code} has gone to editing: its library b-roll is set.`)
    const clips = list(await db.from('broll_library').select('*').in('id', [...new Set(ticks.map(tick => tick.clip_id))]))
    const fit = { productId: bundle.product.id, channelIds: bundle.channels.map(channel => channel.id) }
    // where each clip plays already: never twice in one video (libraryClipFits)
    const placesOf = libraryPlaces(bundle)
    const features = ticks.some(tick => tick.feature) ? list(await db.from('product_features').select('id, name').eq('product_id', bundle.shoot.product_id)) : []
    const twice = (clip: { id: string, description: string }, place: LibraryPlaceRow) => {
      if (!libraryClipFits(placesOf.get(clip.id) ?? [], place)) throw new Error(`Library clip "${clip.description}" would play twice in one video: it's ${place.body_template_id ? 'under this VO' : 'on this format'} already (another ${place.body_template_id ? 'VO' : 'format, or another feature\'s shots,'} ${place.body_template_id ? 'is' : 'are'} fine).`)
      placesOf.set(clip.id, [...(placesOf.get(clip.id) ?? []), place])
    }
    let order = Math.max(0, ...bundle.broll.map(shot => shot.sort_order))
    const added: { shot_id: string, clip: string, section: string, beat: string }[] = []
    let filled = 0
    let removed = 0
    for (const tick of ticks) {
      const shot = tick.shot_id ? bundle.broll.find(entry => entry.id === tick.shot_id) : undefined
      if (tick.shot_id && !shot) throw new Error(`There's no b-roll shot ${tick.shot_id} on ${bundle.shoot.code}.`)
      if (!tick.use) {
        if (!shot) throw new Error('Say which shot to take the clip off (shot_id).')
        // a library shot goes; a clip filling a shot comes off it
        if (shot.from_library) check(await db.from('broll_shots').delete().eq('id', shot.id))
        else check(await db.from('shoot_library_broll').delete().eq('shot_id', shot.id).eq('library_clip_id', tick.clip_id))
        removed++
        continue
      }
      const clip = clips.find(entry => entry.id === tick.clip_id)
      if (!clip) throw new Error(`There's no library clip ${tick.clip_id}: get_broll_library lists them.`)
      // a text video format's shot is a fixed place in the format: the clip fills it
      if (shot?.text_format_id) {
        if (!libraryFits(clip, shot, fit)) throw new Error(`Library clip "${clip.description}" doesn't fit "${shot.description}": it has to be this product's or general, and for one of the shoot's channels (or for every channel).`)
        twice(clip, { format_id: null, text_format_id: shot.text_format_id, feature_id: null })
        check(await db.from('shoot_library_broll').insert({ shoot_id: bundle.shoot.id, shot_id: shot.id, library_clip_id: clip.id }))
        filled++
        continue
      }
      // under the VOs: a library shot of its own under the named shot's VO beat, or the VO and beat given
      if ((shot && shot.body_template_id) || (!shot && tick.vo)) {
        const place = shot
          ? { templateId: shot.body_template_id!, code: voOfShot(bundle.items, shot)?.code ?? '', beat: shot.beat, part: shot.part ?? 1 }
          : voPlace(bundle, tick.vo!, tick.beat, tick.part ?? 1)
        if (!libraryFits(clip, { id: '', description: clip.description, beat: place.beat, format_id: null, feature_id: null }, fit)) {
          throw new Error(`Library clip "${clip.description}" doesn't fit this shoot: it has to be this product's or general, and for one of the shoot's channels (or for every channel).`)
        }
        twice(clip, { format_id: null, text_format_id: null, feature_id: null, body_template_id: place.templateId })
        const row = check(await db.from('broll_shots').insert({
          shoot_id: bundle.shoot.id, channel_id: null, body_template_id: place.templateId, beat: place.beat, part: place.part, ...nextUnder(bundle.broll, place),
          description: clip.description, product_visible: clip.product_visible, from_library: true, sort_order: ++order
        }).select('*').single())!
        bundle.broll.push({ ...row, feature: null })
        check(await db.from('shoot_library_broll').insert({ shoot_id: bundle.shoot.id, shot_id: row.id, library_clip_id: clip.id }))
        added.push({ shot_id: row.id, clip: clip.description, section: place.code, beat: place.beat })
        continue
      }
      // otherwise (an older shoot) a library shot of its own, under the named shot's beat or the section and beat given
      let formatId: string | null
      let beat: string
      // a named shot for one feature: the library shot is for it too (only under VOs about it)
      const featureId = tick.feature !== undefined
        ? tick.feature === null ? null : byNames(features, [tick.feature], `feature of ${bundle.product.name}`)[0]!.id
        : shot?.feature_id ?? null
      if (shot) {
        formatId = shot.format_id
        beat = shot.beat
      } else {
        if (!tick.section) throw new Error('Say where the library shot goes: a shot_id whose beat it joins, or a section (format code) and beat.')
        const section = sectionOf(bundle, tick.section, true)
        const name = section.beats?.find(entry => same(entry, tick.beat ?? ''))
        if (!name) throw new Error(`${section.code}'s beats shown over b-roll are ${section.beats?.join(', ') || 'none'}${tick.beat ? `, not "${tick.beat}"` : ': say which'}.`)
        formatId = section.formatId
        beat = name
      }
      if (!libraryFits(clip, { id: '', description: clip.description, beat, format_id: formatId, feature_id: featureId }, fit)) {
        throw new Error(`Library clip "${clip.description}" doesn't fit this shoot: it has to be this product's or general, and for one of the shoot's channels (or for every channel).`)
      }
      twice(clip, { format_id: formatId, text_format_id: null, feature_id: featureId })
      const row = check(await db.from('broll_shots').insert({
        shoot_id: bundle.shoot.id, channel_id: null, format_id: formatId, beat, feature_id: featureId, description: clip.description,
        product_visible: clip.product_visible, from_library: true, sort_order: ++order
      }).select('id').single())!
      check(await db.from('shoot_library_broll').insert({ shoot_id: bundle.shoot.id, shot_id: row.id, library_clip_id: clip.id }))
      added.push({ shot_id: row.id, clip: clip.description, section: planFormats(bundle).find(format => format.id === formatId)?.code ?? 'general', beat })
    }
    return text({
      organisation: org.name,
      shoot: bundle.shoot.code,
      ...(added.length ? { library_shots_added: added } : {}),
      ...(filled ? { text_shots_filled: filled } : {}),
      ...(removed ? { removed } : {}),
      link: link(`${paths.shoot(bundle.shoot.code)}?tab=${underVos(bundle) ? 'vos' : 'broll'}`)
    })
  }))

  // --- status ---------------------------------------------------------------------------------------
  server.registerTool('set_shoot_status', {
    title: 'Set shoot status',
    description: 'Move a shoot along (the team only): "planned" freezes a ready draft\'s scripts (get_shoot\'s to_plan must be empty); "draft" takes a planned shoot (not yet started) back to editing; "shooting" starts filming a planned shoot, or resumes a filmed one; "filmed" ends filming (Dropbox must be connected: the clips then upload from each phone); "stale" archives a shoot from the shoots list, "not_stale" brings it back. Uploads, editing, going Live and making batches happen in Kreate and Klip. Confirm with the person first, and before ending say how many shots are still to film (get_shoot).',
    inputSchema: z.object({ shoot: shootArg, status: z.enum(['planned', 'draft', 'shooting', 'filmed', 'stale', 'not_stale']), organisation: organisationArg }),
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, guarded(async ({ shoot: code, status }: { shoot: string, status: 'planned' | 'draft' | 'shooting' | 'filmed' | 'stale' | 'not_stale', organisation?: string }, org, db) => {
    if (!isTeamRole(org.role)) return failure('Only the team can change a shoot\'s status.')
    const bundle = await loadShoot(db, code)
    const { shoot } = bundle
    if (status === 'planned') {
      if (shoot.status !== 'draft') return failure(`${shoot.code} is ${STATUS_WORDS[shoot.status] ?? shoot.status}, not a draft.`)
      await planShoot(db, bundle)
    } else if (status === 'draft') {
      if (shoot.status !== 'planned') return failure(`Only a planned shoot that hasn't started goes back to draft; ${shoot.code} is ${STATUS_WORDS[shoot.status] ?? shoot.status}.`)
      check(await db.from('shoots').update({ status: 'draft' }).eq('id', shoot.id).eq('status', 'planned'))
    } else if (status === 'shooting') {
      if (shoot.status !== 'planned' && shoot.status !== 'filmed') return failure(`Only a planned shoot starts filming, or a filmed one resumes; ${shoot.code} is ${STATUS_WORDS[shoot.status] ?? shoot.status}.`)
      check(await db.from('shoots').update({ status: 'shooting' }).eq('id', shoot.id).eq('status', shoot.status))
    } else if (status === 'filmed') {
      if (shoot.status !== 'shooting') return failure(`Only a shoot being filmed can end; ${shoot.code} is ${STATUS_WORDS[shoot.status] ?? shoot.status}.`)
      check(await db.from('shoots').update({ status: 'filmed' }).eq('id', shoot.id).eq('status', 'shooting'))
    } else {
      const { data: claims } = await db.auth.getClaims()
      const stale = status === 'stale'
      check(await db.from('shoots').update({ stale_at: stale ? new Date().toISOString() : null, stale_by: stale ? claims?.claims.sub ?? null : null }).eq('id', shoot.id))
    }
    return text({
      shoot: shoot.code,
      organisation: org.name,
      now: status,
      ...(status === 'planned' ? { next: 'Its exports are ready in Kreate. Open the shoot and use Export → Create folders in Dropbox if its Dropbox folders aren\'t made yet.' } : {}),
      ...(status === 'shooting' || status === 'filmed' ? { still_to_film: [...bundle.items, ...bundle.broll].filter(entry => entry.status === 'planned').length } : {}),
      ...(status === 'filmed' ? { next: 'Clips upload to Dropbox from each phone. Then the team sends it for editing in Kreate.' } : {}),
      link: link(paths.shoot(shoot.code))
    })
  }))
}
