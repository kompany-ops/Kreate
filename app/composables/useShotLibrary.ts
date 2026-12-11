import type { Row } from '#shared/types/models'
import type { LibraryTick } from '#shared/utils/brollLibrary'
import { libraryMatches } from '#shared/utils/brollLibrary'
import { slugify } from '#shared/utils/slots'

// B-roll libraries, step 2: clips earlier shoots filmed (this product's, or general ones without the
// product in them) can be ticked for a shot instead of filming it again. A ticked clip fills the
// shot on the channel that filmed it, or on every channel when it's marked for any channel; the
// checklist and the calculator leave out what the library covers. Shared by the B-roll tab
// (structured b-roll) and Text videos → Formats (a text format's shots); the picker is
// <PlannerLibraryPicker>.
export function useShotLibrary(options: {
  shootId: () => string
  productId: () => string
  channelIds: () => string[]
  ticks: () => LibraryTick[]
  changed: () => void
}) {
  const db = useDb()
  const run = useAction()
  const toast = useToast()
  const clips = ref<Row<'broll_library'>[]>([])
  async function load() {
    const { data } = await db.from('broll_library').select('*').eq('archived', false)
      .or(`product_id.eq.${options.productId()},product_id.is.null`)
    clips.value = data ?? []
  }
  onMounted(load)
  const fitFor = { get productId() { return options.productId() }, get channelIds() { return options.channelIds() } }
  const matchesFor = (shot: Row<'broll_shots'>) => libraryMatches(clips.value, shot, fitFor, slugify)
  const tickedFor = (shot: Row<'broll_shots'>) => options.ticks().filter(tick => tick.shot_id === shot.id)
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
  const picking = ref<Row<'broll_shots'> | null>(null)
  async function setTicked(shot: Row<'broll_shots'>, clipId: string, on: boolean) {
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
  async function setTicks(shot: Row<'broll_shots'>, clipIds: string[]) {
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
  /** beats already used in the library, offered when editing a clip */
  const knownSections = computed(() => [...new Set(clips.value.flatMap(clip => clip.sections))])
  return { matchesFor, tickedFor, isTicked, suggestedFor, labelFor, offers, picking, setTicked, setTicks, viewing, viewClip, updateClip, knownSections }
}
export type ShotLibrary = ReturnType<typeof useShotLibrary>
