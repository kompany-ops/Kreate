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
  const viewing = ref<string | null>(null)
  async function viewClip(clip: Row<'broll_library'>) {
    viewing.value = clip.id
    try {
      window.open(await dropboxViewLink(`${await dropboxRoot()}/${clip.edited_path}`), '_blank', 'noopener')
    } catch {
      toast.add({ title: 'Couldn\'t open it in Dropbox', color: 'warning' })
    } finally {
      viewing.value = null
    }
  }
  return { matchesFor, tickedFor, isTicked, suggestedFor, labelFor, offers, picking, setTicked, viewing, viewClip }
}
export type ShotLibrary = ReturnType<typeof useShotLibrary>
