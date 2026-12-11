import type { Row } from '#shared/types/models'
import type { LibraryTick } from '#shared/utils/brollLibrary'
import { libraryClipFits, libraryMatches } from '#shared/utils/brollLibrary'
import { slugify } from '#shared/utils/slots'

// B-roll libraries, step 2: clips earlier shoots filmed (this product's, or general ones without the
// product in them) can be ticked for a shot instead of filming it again. A ticked clip fills the
// shot on the channels it's for, or on every channel when it's for none in particular; the
// checklist and the calculator leave out what the library covers. Shared by the B-roll tab
// (structured b-roll) and Text videos → Formats (a text format's shots); the picker is
// <PlannerLibraryPicker>. In the B-roll tab library clips are shots of their own (Joe, 2026-12-11):
// the picker opens for a beat (pickNew) and adds one shot per chosen clip there, `from_library`, with
// the clip ticked on it; a text format's shot (a fixed place in its order) has clips ticked on it
// instead (pickFor).
/** What the picker is choosing clips for: a shot, or a beat to add library shots under (id "new:…"). */
export type PickTarget = Pick<Row<'broll_shots'>, 'id' | 'description' | 'beat' | 'format_id' | 'feature_id' | 'still'>
export function useShotLibrary(options: {
  shootId: () => string
  productId: () => string
  channelIds: () => string[]
  ticks: () => LibraryTick[]
  changed: () => void
  /** the next b-roll sort order, for shots added from the library */
  nextOrder?: () => number
  /** the shoot's b-roll shots: where each clip already plays */
  shots?: () => Pick<Row<'broll_shots'>, 'id' | 'format_id' | 'text_format_id' | 'feature_id'>[]
}) {
  const db = useDb()
  const run = useAction()
  const toast = useToast()
  const { isAdmin } = useAccess()
  const clips = ref<Row<'broll_library'>[]>([])
  async function load() {
    const { data } = await db.from('broll_library').select('*').eq('archived', false)
      .or(`product_id.eq.${options.productId()},product_id.is.null`)
    clips.value = data ?? []
  }
  onMounted(load)
  const fitFor = { get productId() { return options.productId() }, get channelIds() { return options.channelIds() } }
  const matchesFor = (shot: PickTarget) => libraryMatches(clips.value, shot, fitFor, slugify)
  const tickedFor = (shot: Pick<Row<'broll_shots'>, 'id'>) => options.ticks().filter(tick => tick.shot_id === shot.id)
  const isTicked = (shot: Row<'broll_shots'>, clipId: string) => tickedFor(shot).some(tick => tick.clip.id === clipId)
  /** good library matches not ticked yet: worth a look before filming it */
  const suggestedFor = (shot: Row<'broll_shots'>) => matchesFor(shot).filter(match => match.good && !isTicked(shot, match.clip.id)).length
  /** the button's label: what's ticked, or what's worth a look */
  const labelFor = (shot: Row<'broll_shots'>) => {
    const ticked = tickedFor(shot).length
    if (ticked) return `${ticked} from the library`
    const suggested = suggestedFor(shot)
    return suggested ? `${suggested} in the library` : 'Library'
  }
  /** a shot has a library button when something fits it or is ticked (never a still: it's a photo) */
  const offers = (shot: Row<'broll_shots'>) => !shot.still && (tickedFor(shot).length > 0 || matchesFor(shot).length > 0)
  const picking = ref<PickTarget | null>(null)
  /** true: the chosen clips are added as shots of their own under picking's beat */
  const adding = ref(false)
  function pickFor(shot: PickTarget) {
    adding.value = false
    picking.value = shot
  }
  function pickNew(target: Pick<PickTarget, 'beat' | 'format_id'> & Partial<Pick<PickTarget, 'description' | 'feature_id'>>) {
    adding.value = true
    picking.value = { id: `new:${target.format_id ?? ''}:${target.beat}`, description: target.description ?? '', beat: target.beat, format_id: target.format_id, feature_id: target.feature_id ?? null, still: false }
  }
  /** every library clip already on the shoot (on any shot) */
  const onShoot = computed(() => new Set(options.ticks().map(tick => tick.clip.id)))
  /**
   * Can a clip go on this target too? Never twice in one video (libraryClipFits): any other format,
   * or another feature's shots in the same one.
   */
  function canAdd(clipId: string, target: PickTarget & { text_format_id?: string | null }, exceptShotId?: string) {
    const shots = options.shots?.() ?? []
    const places = options.ticks().filter(tick => tick.clip.id === clipId && tick.shot_id !== exceptShotId).map(tick => shots.find(shot => shot.id === tick.shot_id)).filter(shot => !!shot)
    return libraryClipFits(places, { format_id: target.format_id, text_format_id: target.text_format_id ?? null, feature_id: target.feature_id })
  }
  /**
   * Add each chosen clip as a shot of its own under the target's beat (as if added to the list by
   * hand), with the clip's description, and the clip ticked on it. Returns how many were added.
   */
  async function addShots(target: PickTarget, clipIds: string[]) {
    const chosen = clipIds.map(id => clips.value.find(clip => clip.id === id)).filter((clip): clip is Row<'broll_library'> => !!clip)
    if (!chosen.length) return 0
    let order = options.nextOrder?.() ?? 0
    const ok = await run(async () => {
      for (const clip of chosen) {
        const shot = must(await db.from('broll_shots').insert({
          shoot_id: options.shootId(),
          channel_id: null,
          format_id: target.format_id,
          beat: target.beat,
          // for the target's feature (a shot for one): only under VOs about it
          feature_id: target.feature_id,
          description: clip.description,
          product_visible: clip.product_visible,
          from_library: true,
          sort_order: order++
        }).select('id').single())!
        must(await db.from('shoot_library_broll').insert({ shoot_id: options.shootId(), shot_id: shot.id, library_clip_id: clip.id }))
      }
      options.changed()
    }, `Added ${chosen.length} library shot${chosen.length === 1 ? '' : 's'}`)
    // clips not tagged for the beat they went under: offer to tag them, so later shoots find them there
    const untagged = chosen.filter(clip => missingBeat(clip, target.beat))
    if (ok && untagged.length && isAdmin.value) {
      toast.add({
        title: `${untagged.length === 1 ? 'That clip isn\'t' : `${untagged.length} of those clips aren't`} tagged for ${target.beat}`,
        description: `Add ${target.beat} to ${untagged.length === 1 ? 'its' : 'their'} beats, so later shoots find ${untagged.length === 1 ? 'it' : 'them'} there?`,
        color: 'info',
        duration: 12000,
        actions: [{ label: `Add ${target.beat}`, color: 'primary', variant: 'solid', onClick: () => { addBeat(untagged.map(clip => clip.id), target.beat) } }]
      })
    }
    return ok ? chosen.length : null
  }
  /** a clip used under a beat that isn't one of its beats (its sections) */
  const missingBeat = (clip: Pick<Row<'broll_library'>, 'sections'>, beat: string) => !!slugify(beat) && !clip.sections.includes(slugify(beat))
  /** tag clips with a beat they're used under */
  async function addBeat(clipIds: string[], beat: string) {
    const section = slugify(beat)
    await run(async () => {
      for (const id of clipIds) {
        const sections = [...new Set([...(clipById(id)?.sections ?? options.ticks().find(tick => tick.clip.id === id)?.clip.sections ?? []), section])]
        must(await db.from('broll_library').update({ sections }).eq('id', id))
        updateClip(id, { sections })
      }
      options.changed()
    }, `Tagged for ${beat}`)
  }
  /**
   * A library shot's feature (the VOs it plays under; clips have no features of their own): a clip
   * never plays twice in one video (canAdd, leaving this shot out). Returns why not, or null.
   */
  function featureProblem(shot: PickTarget & { text_format_id?: string | null }, clip: Pick<Row<'broll_library'>, 'id'>, featureId: string | null) {
    if (!canAdd(clip.id, { ...shot, feature_id: featureId }, shot.id)) return 'The clip would play twice in one video'
    return null
  }
  async function setFeature(shot: PickTarget & { text_format_id?: string | null }, featureId: string | null) {
    const clip = tickedFor(shot)[0]?.clip
    if (!clip) return
    const problem = featureProblem(shot, clip, featureId)
    if (problem) {
      toast.add({ title: problem, description: featureId ? 'It stays as it was.' : 'It stays as it was: a generic shot goes under every VO of its format.', color: 'warning' })
      return
    }
    await run(async () => {
      must(await db.from('broll_shots').update({ feature_id: featureId }).eq('id', shot.id))
      options.changed()
    })
  }
  async function setTicked(shot: Pick<Row<'broll_shots'>, 'id'>, clipId: string, on: boolean) {
    await run(async () => {
      if (on) must(await db.from('shoot_library_broll').insert({ shoot_id: options.shootId(), shot_id: shot.id, library_clip_id: clipId }))
      else must(await db.from('shoot_library_broll').delete().eq('shot_id', shot.id).eq('library_clip_id', clipId))
      options.changed()
    })
  }
  /**
   * The picker's choice for a shot, saved in one go: clips chosen and not on it yet are added, clips
   * on it and no longer chosen come off. Returns how many were added and removed.
   */
  async function setTicks(shot: PickTarget, clipIds: string[]) {
    const now = new Set(tickedFor(shot).map(tick => tick.clip.id))
    const wanted = new Set(clipIds)
    const adding = [...wanted].filter(id => !now.has(id))
    const removing = [...now].filter(id => !wanted.has(id))
    if (!adding.length && !removing.length) return { added: 0, removed: 0 }
    const ok = await run(async () => {
      if (adding.length) must(await db.from('shoot_library_broll').insert(adding.map(id => ({ shoot_id: options.shootId(), shot_id: shot.id, library_clip_id: id }))))
      if (removing.length) must(await db.from('shoot_library_broll').delete().eq('shot_id', shot.id).in('library_clip_id', removing))
      options.changed()
    })
    return ok ? { added: adding.length, removed: removing.length } : null
  }
  const viewing = ref<string | null>(null)
  type Viewable = Pick<Row<'broll_library'>, 'id' | 'edited_path' | 'raw_path'> & { source_shoot_id?: string | null, edit_version?: string | null }
  async function viewClip(clip: Viewable) {
    viewing.value = clip.id
    try {
      const root = await dropboxRoot()
      // a clip from a shoot (or one Klip has edited) has its edit; one uploaded or brought in has
      // only its raw file until a shoot uses it
      const edited = !!clip.source_shoot_id || !!clip.edit_version || !clip.raw_path
      const [first, second] = edited ? [clip.edited_path, clip.raw_path] : [clip.raw_path!, clip.edited_path]
      const url = await dropboxViewLink(`${root}/${first}`).catch((error) => {
        if (!second) throw error
        return dropboxViewLink(`${root}/${second}`)
      })
      window.open(url, '_blank', 'noopener')
    } catch {
      toast.add({ title: 'Couldn\'t open it in Dropbox', color: 'warning' })
    } finally {
      viewing.value = null
    }
  }
  /** a clip's tags changed (the picker's Edit): matches are worked out again from them */
  function updateClip(id: string, patch: Partial<Row<'broll_library'>>) {
    clips.value = clips.value.map(clip => clip.id === id ? { ...clip, ...patch } : clip)
  }
  /** a library clip in full, for editing it (null when it isn't loaded: archived, or another product's) */
  const clipById = (id: string) => clips.value.find(clip => clip.id === id) ?? null
  /** beats already used in the library, offered when editing a clip */
  const knownSections = computed(() => [...new Set(clips.value.flatMap(clip => clip.sections))])
  return { matchesFor, tickedFor, isTicked, suggestedFor, labelFor, offers, picking, adding, pickFor, pickNew, onShoot, addShots, setTicked, setTicks, viewing, viewClip, updateClip, clipById, knownSections, canAdd, missingBeat, addBeat, featureProblem, setFeature }
}
export type ShotLibrary = ReturnType<typeof useShotLibrary>
