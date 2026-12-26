<script setup lang="ts">
import type { BrollShot } from '#shared/utils/loadShoot'
import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { BundleItem, ShotGroup } from '#shared/utils/shootsheet'
import type { Beat } from '#shared/utils/slots'
import { PRODUCT_STILL_OWNER, brollChannelIds, brollWanted, clipSpotInfo, stillFolder, voOfShot } from '#shared/utils/shootsheet'
import { libraryCoveredChannels } from '#shared/utils/brollLibrary'
import type { Row } from '#shared/types/models'

// On-set shot sheet (spec §10a): phone-first, big tap targets, saves on every tap.
definePageMeta({ layout: 'plain' })

const route = useRoute()
const router = useRouter()
const db = useDb()
const run = useAction()
const toast = useToast()
const code = route.params.code as string

const data = ref<LoadedShoot | null>(null)
async function refresh() {
  data.value = await loadShootBundle(db, code)
}
await refresh()
if (!data.value) throw createError({ statusCode: 404, statusMessage: `Shoot ${code} not found`, fatal: true })

const bundle = computed(() => data.value!)
const shoot = computed(() => bundle.value.shoot)

// Everyone sees only what they film; admins see everyone's and can filter by person.
const { access, isAdmin } = useAccess()
/** the signed-in user's person on this shoot */
const mine = computed(() => bundle.value.people.find(p => p.user_id && p.user_id === access.value?.id) ?? null)
/** not an admin, and not on this shoot's cast: nothing to film here */
const notOnShoot = computed(() => !isAdmin.value && !mine.value)
/** only an admin starts a shoot: until then a member can read their shots but not film them */
const waitingToStart = computed(() => !isAdmin.value && ['draft', 'planned'].includes(shoot.value.status))

// Filters live in the URL: ?person=[slug] (or everyone; admins only) and ?show=hook|cta|body|broll (or everything).
const person = computed(() => isAdmin.value ? bundle.value.people.find(p => p.slug === route.query.person) ?? null : mine.value)
type Show = 'all' | 'hook' | 'cta' | 'body' | 'broll' | 'stills'
const show = computed<Show>(() => (['hook', 'cta', 'body', 'broll', 'stills'] as const).find(value => value === route.query.show) ?? 'all')
/** only what's still to film (or skip): ?left=1 */
const notDone = computed(() => route.query.left === '1')
function setFilter(next: { person?: string | null, show?: Show, left?: boolean }) {
  const query: Record<string, string> = {}
  const slug = next.person === undefined ? person.value?.slug : next.person
  const kind = next.show ?? show.value
  if (slug) query.person = slug
  if (kind !== 'all') query.show = kind
  if (next.left ?? notDone.value) query.left = '1'
  router.replace({ query })
}
const setPerson = (slug: string | null) => setFilter({ person: slug })
const showOptions = computed(() => [
  { value: 'all' as const, label: 'Everything' },
  { value: 'hook' as const, label: 'Hooks', count: shotListFor('hook') },
  { value: 'cta' as const, label: 'CTAs', count: shotListFor('cta') },
  { value: 'body' as const, label: 'VOs', count: shotListFor('body') },
  ...(visibleBroll.value.length ? [{ value: 'broll' as const, label: 'B-roll', count: visibleBroll.value.length }] : []),
  // stills for static ads, when the shoot has any
  ...(visibleStills.value.length ? [{ value: 'stills' as const, label: 'Stills', count: visibleStills.value.length }] : [])
])

// An admin on the cast opens on their own shots.
onMounted(() => {
  if (!isAdmin.value || route.query.person) return
  if (mine.value) setPerson(mine.value.slug)
})

const personName = (id: string) => bundle.value.people.find(p => p.id === id)?.name ?? ''
const channelName = (id: string | null) => bundle.value.channels.find(c => c.id === id)?.name ?? null


// Everyone films the same shot list: one entry per thing to film (a hook, a CTA, or one wording of
// one VO beat), with each person's takes underneath. Hooks and CTAs only show where a recipe uses
// them: they go with modular VOs, so a shoot of standalone VOs alone films none.
const personItems = computed(() => notOnShoot.value
  ? []
  : bundle.value.items
      .filter(item => !person.value || item.person_id === person.value.id)
      .filter(item => usedByRecipes(item, bundle.value.items)))

// A standalone VO opens and closes itself: its hook beat is filmed with the hooks and its CTA beat
// with the CTAs, and only there; its other beats stay with the VOs.
type Section = 'hook' | 'cta' | 'body'
const partOfBeat = (beat: string | null) => {
  const name = beat ? parseTakeKey(beat).beat : null
  return name === STANDALONE_HOOK_BEAT ? 'hook' : name === STANDALONE_CTA_BEAT ? 'cta' : 'middle'
}
const sectionOf = (item: BundleItem, take: string | null): Section => {
  if (item.kind !== 'body') return item.kind as Section
  if (!isStandalone(item)) return 'body'
  const part = partOfBeat(take)
  return part === 'middle' ? 'body' : part
}

/** One thing to film: a hook or CTA (`take` null), or one wording of one VO beat. */
interface Shot { key: string, section: Section, group: ShotGroup, take: string | null }
const allShots = computed<Shot[]>(() => groupShotList(personItems.value).flatMap(group =>
  itemBeats(group.items[0]!)
    // a VO with nothing filmed (every beat on screen) has nothing to shoot
    .filter(take => take !== null || group.kind !== 'body')
    .map(take => ({ key: `${group.key}|${take ?? ''}`, section: sectionOf(group.items[0]!, take), group, take }))))

/** how many shots this person (or everyone) has in a section, for the filter buttons */
const shotListFor = (section: Section) => allShots.value.filter(shot => shot.section === section).length
const visibleShots = computed(() => show.value === 'broll' ? [] : allShots.value.filter(shot => show.value === 'all' || shot.section === show.value))
/** the items behind what's showing, for the overall progress */
const visibleItems = computed(() => [...new Set(visibleShots.value.flatMap(shot => shot.group.items))])
const showBroll = computed(() => show.value === 'all' || show.value === 'broll')


/** A take is done once its clip is saved for every channel it fills (or the person skipped it). */
const takeDone = (take: Recording) => take.items.every(item => item.status === 'skipped' || taken(clipTarget.item(item.id, take.beat)))

/** Each person on a shot, with their takes of it (one per channel, or one for all of them). */
const peopleRows = (shot: Shot) => {
  const ids = [...new Set(shot.group.items.map(item => item.person_id))]
  return ids.map((personId) => {
    const items = shot.group.items.filter(item => item.person_id === personId)
    const takes = recordingsOf(items, bundle.value.channelSlots)
      .filter(take => take.beat === shot.take)
      .sort((a, b) => (a.items[0]?.channel_id ?? '').localeCompare(b.items[0]?.channel_id ?? ''))
    const skipped = items.every(item => item.status === 'skipped')
    return { person: personId, items, takes, skipped, filmed: !skipped && takes.every(takeDone) }
  })
}
const shotDone = (shot: Shot) => peopleRows(shot).every(row => row.skipped || row.filmed)

/** Hooks, then CTAs, then VOs (recorded off set). */
const sections = computed(() => ([
  { section: 'hook' as const, title: 'Hooks', hint: 'Used for every channel' },
  { section: 'cta' as const, title: 'CTAs', hint: '' },
  { section: 'body' as const, title: 'VOs', hint: 'One beat at a time' }
])
  .map(entry => ({ ...entry, all: visibleShots.value.filter(shot => shot.section === entry.section) }))
  .map(entry => ({ ...entry, shots: entry.all.filter(shot => stillToDo(shot.key, shotDone(shot))) }))
  .filter(entry => entry.shots.length)
  .map(entry => ({ ...entry, done: entry.all.filter(shotDone).length, total: entry.all.length })))

/**
 * Every channel films its own clips of a b-roll shot: a shared shot (no channel) is filmed for
 * each of the shoot's channels, a channel's own shot only for that channel, and a product feature's
 * only for channels with a VO about it (brollChannelIds). Filtered to a person, only the channels
 * they're linked to show.
 */
const brollChannels = (shot: Row<'broll_shots'>): { id: string | null, name: string | null }[] =>
  allChannelIds(shot)
    .map(id => ({ id, name: bundle.value.channels.find(channel => channel.id === id)?.name ?? null }))
    .filter(channel => !person.value || !channel.id || bundle.value.channelPeople?.[channel.id]?.includes(person.value.id))
/**
 * A shot is on the checklist when it's filmed (brollWanted): a structured format's b-roll when
 * something on the shoot plays it, a text video format's always.
 */
const wanted = (shot: Row<'broll_shots'>) => brollWanted(bundle.value, shot)
// one card per shot (shots are never linked: a clip that fits several is ticked for each, the b-roll bin)
const visibleBroll = computed(() => notOnShoot.value ? [] : bundle.value.broll.filter(shot => wanted(shot) && brollChannels(shot).length))

// "Not done" hides what's finished. A shot worked on while it's on stays until it's switched
// again, so a clip just added (or a skip) doesn't vanish before you've seen it.
const workedOn = ref(new Set<string>())
watch(notDone, () => { workedOn.value = new Set() })
const keep = (key: string) => { if (notDone.value) workedOn.value.add(key) }
const stillToDo = (key: string, done: boolean) => !notDone.value || !done || workedOn.value.has(key)

/**
 * A b-roll card: one shot, or shots filmed together (the planner's Film with…, Joe 2026-12-12). They
 * stay their own shots, but show as one card under the first one's heading, and a clip added on it
 * fills every one of them on that channel (one file, as the b-roll bin ticks it).
 */
interface BrollCard { key: string, shots: Row<'broll_shots'>[] }
const cardShots = (shot: Row<'broll_shots'>) => filmGroupOf(visibleBroll.value, shot)
const cardDone = (card: BrollCard) => card.shots.every(shot => shot.status === 'skipped' || brollDoneInView(shot))
const cardSkipped = (card: BrollCard) => card.shots.every(shot => shot.status === 'skipped')

/**
 * B-roll by VO and beat, in the order it plays (b-roll under the VOs; an older shoot's by beat),
 * then each text video format's shots in order; shots filmed together are one card, under the first.
 */
const brollGroups = computed(() => {
  const voCode = (shot: Row<'broll_shots'>) => voOfShot(bundle.value.items, shot)?.code ?? 'VO'
  const groupOfShot = (shot: Row<'broll_shots'>) => shot.text_format_id
    ?? (shot.body_template_id ? `vo:${voCode(shot)}:${shot.beat}:${shot.part ?? 1}` : `beat:${shot.beat}`)
  // a VO's beats in its format's order
  const beatIndex = (shot: Row<'broll_shots'>) => voOfShot(bundle.value.items, shot)?.format?.beats.indexOf(shot.beat) ?? 0
  const rank = (key: string) => key.startsWith('vo:') ? 0 : key.startsWith('beat:') ? 1 : 2
  const firstOf = new Map(visibleBroll.value.map(shot => [groupOfShot(shot), shot]))
  const keys = [...firstOf.keys()].sort((a, b) => rank(a) - rank(b) || (rank(a) === 0
    ? voCode(firstOf.get(a)!).localeCompare(voCode(firstOf.get(b)!), 'en', { numeric: true })
      || beatIndex(firstOf.get(a)!) - beatIndex(firstOf.get(b)!)
      || (firstOf.get(a)!.part ?? 1) - (firstOf.get(b)!.part ?? 1)
    : 0))
  const placed = new Set<string>()
  return keys.map((key) => {
    const format = bundle.value.text?.formats.find(entry => entry.id === key)
    const shots = visibleBroll.value
      .filter(shot => groupOfShot(shot) === key)
      .sort((a, b) => format || key.startsWith('vo:') ? (a.position ?? 0) - (b.position ?? 0) || (a.shot_number ?? 0) - (b.shot_number ?? 0) : a.sort_order - b.sort_order)
    const cards: BrollCard[] = []
    for (const shot of shots) {
      if (shot.film_group && placed.has(shot.film_group)) continue
      if (shot.film_group) placed.add(shot.film_group)
      const card = { key: shot.film_group ?? shot.id, shots: cardShots(shot) }
      if (stillToDo(card.key, cardDone(card))) cards.push(card)
    }
    const vo = key.startsWith('vo:') ? firstOf.get(key)! : null
    return {
      title: format ? `${format.code} · ${format.name} (text video)`
        : vo ? `${voCode(vo)} · ${vo.beat}${(vo.part ?? 1) > 1 ? `, part ${vo.part}` : ''}`
          : key.slice(5),
      cards
    }
  }).filter(group => group.cards.length)
})

/** Ticked off out of what's showing (b-roll counts when it's on screen). */
const progress = computed(() => {
  const entries = [...visibleItems.value, ...(showBroll.value ? visibleBroll.value : []), ...(showStills.value ? visibleStills.value : [])]
  return { done: entries.filter(entry => entry.status !== 'planned').length, total: entries.length }
})

/** Lines where someone has their own wording, for the everyone view. */
const ownVersions = (group: ShotGroup) => group.items.filter(item => item.script_override !== null && item.script_override !== undefined)
/** own wordings are of a hook or CTA's first wording: its other wordings are everyone's */
const ownVersionsOf = (shot: Shot) => shot.take && !parseTakeKey(shot.take).beat ? [] : ownVersions(shot.group)
const script = (item: BundleItem) => resolveItemScript(bundle.value, item)
/** A shot's line across every channel it's filmed for: a channel slot reads "my Vizsla / our two dogs". */
function shotLine(shot: Shot) {
  const versions = shot.group.items.map(item => script({ ...item, script_override: null }))
  if (shot.take === null) return { text: mergeVariants(versions.map(version => version.text ?? '')), show: null, hookType: shot.group.items[0]!.hook_type }
  const { beat: name, option } = parseTakeKey(shot.take)
  // a hook or CTA's other wording
  if (!name) return { text: mergeVariants(versions.map(version => version.alternates[option - 2] ?? '')), show: null, hookType: shot.group.items[0]!.hook_type }
  const wording = (beats: Beat[] | null | undefined) => takeWording(beats, shot.take!)
  return {
    text: mergeVariants(versions.map(version => wording(version.beats)?.script ?? '')),
    // a voice note is filmed and played as audio
    show: beatShow(shot.group.items[0]!.format, name),
    hookType: wording(versions[0]?.beats)?.hook_type ?? null
  }
}
/** Someone's own wording of a shot, if they have one. */
function ownLine(item: BundleItem, take: string | null) {
  const resolved = script(item)
  if (take === null) return resolved.text ?? ''
  const { beat: name, option } = parseTakeKey(take)
  // a hook or CTA's other wordings are everyone's: own wordings are of the first
  if (!name) return resolved.alternates[option - 2] ?? ''
  return takeWording(resolved.beats, take)?.script ?? ''
}

/** Everything on the shoot (all people) still to film or skip. */
const remaining = computed(() =>
  [...bundle.value.items, ...bundle.value.broll.filter(shot => brollWanted(bundle.value, shot) && !coveredByLibrary(shot))].filter(entry => entry.status === 'planned').length
)
const controls = useTemplateRef<{ start: () => Promise<void>, end: () => void }>('controls')

/**
 * After an admin's tick: the first shot filmed on a planned shoot starts it, and once nothing is
 * left we offer to end it (ending is always a person's call).
 */
async function afterTick(next: string) {
  if (!isAdmin.value) return
  if (shoot.value.status === 'planned' && next === 'filmed') {
    await controls.value?.start()
  } else if (shoot.value.status === 'shooting' && remaining.value === 0) {
    toast.add({
      title: 'Everything is ticked off',
      description: 'End the shoot when you\'re wrapped.',
      color: 'success',
      icon: 'i-lucide-party-popper',
      actions: [{ label: 'End shoot', color: 'error', onClick: () => controls.value?.end() }]
    })
  }
}

async function saveStatus(item: BundleItem, next: string) {
  const ok = await run(async () => {
    must(await db.from('shoot_items').update({ status: next }).eq('id', item.id))
    item.status = next
  })
  if (ok) await afterTick(next)
}

// --- takes ------------------------------------------------------------------------
// Each person films an item once per channel they're on; a line that uses no channel slot is
// one take for all of them, and a VO is recorded beat by beat. Only saved clips tick an item
// off (once every spot it has, every beat of a VO, has one); by hand you can only skip.

/** "Nix + Whiskey": the channels a take's clip fills (the shot already says what it is). */
const takeButtonLabel = (take: Recording) => take.items.map(item => channelName(item.channel_id)).filter(Boolean).join(' + ') || 'Add clip'

/** After a clip is saved or removed: tick off (or un-tick) each item the take fills. */
function syncTake(take: Recording) {
  for (const item of take.items) {
    if (item.status === 'skipped') continue
    const done = itemBeats(item).every(beat => taken(clipTarget.item(item.id, beat)))
    const next = done ? 'filmed' : 'planned'
    if (next !== item.status) saveStatus(item, next)
  }
}

/** Skip (or unskip) one person's whole entry: every channel and beat of it. */
function toggleSkip(items: BundleItem[]) {
  if (!isAdmin.value) return
  const unskip = items.every(item => item.status === 'skipped')
  for (const item of items) {
    if (item.status === 'filmed') continue
    saveStatus(item, unskip ? 'planned' : 'skipped')
  }
}

/**
 * A shot takes as many clips as you like on each channel (different footage each): they fill
 * numbered slots, and there's always one more free slot to add to. The shot is filmed once every
 * channel has a clip (b-roll variations, which asked for several, are gone: Joe 2026-12-16).
 */
const clipsNeeded = computed(() => 1)
const MAX_BROLL_CLIPS = 40

const rowChannelIds = (shot: Row<'broll_shots'>): (string | null)[] => brollChannelIds(bundle.value, shot as BrollShot)
const rowSlots = (shot: Row<'broll_shots'>, channelId: string | null) =>
  Array.from({ length: MAX_BROLL_CLIPS }, (_, index) => index).filter(index => taken(clipTarget.broll(shot.id, channelId, index)))
/** a shot's next free clip slot on a channel */
const nextBrollSlot = (shot: Row<'broll_shots'>, channelId: string | null) => {
  const used = rowSlots(shot, channelId)
  return Array.from({ length: MAX_BROLL_CLIPS }, (_, index) => index).find(index => !used.includes(index)) ?? null
}
/**
 * every channel a shot is filmed on, less those where library clips ticked for it in planning give
 * it what it needs (B-roll libraries: they aren't filmed again)
 */
const allChannelIds = (shot: Row<'broll_shots'>): (string | null)[] => {
  const channels = rowChannelIds(shot)
  const covered = libraryCoveredChannels([shot.id], channels, bundle.value.libraryBroll ?? [])
  return channels.filter(channel => !covered.has(channel))
}
/** library clips ticked for a shot, for the line under it */
const libraryClipsFor = (shot: Row<'broll_shots'>) => (bundle.value.libraryBroll ?? []).filter(tick => tick.shot_id === shot.id).length
/** a shot the library covers on every channel it's filmed for: nothing to film */
const coveredByLibrary = (shot: Row<'broll_shots'>) => libraryClipsFor(shot) > 0 && !allChannelIds(shot).length
/** a shot's clips on a channel */
const brollSlots = (shot: Row<'broll_shots'>, channelId: string | null) => rowSlots(shot, channelId)
const brollDone = (shot: Row<'broll_shots'>) => allChannelIds(shot).every(channelId => brollSlots(shot, channelId).length >= clipsNeeded.value)
/**
 * A b-roll shot is filmed once every channel that uses it has its clips, so a shot can be done for
 * the channels on screen (one person's) and still be waiting on another's: it shows green for what's
 * in view, and names the channels still to film it.
 */
const brollChannelsShort = (shot: Row<'broll_shots'>) => allChannelIds(shot).filter(channelId => brollSlots(shot, channelId).length < clipsNeeded.value)
const brollDoneInView = (shot: Row<'broll_shots'>) => shot.status === 'filmed'
  || (shot.status !== 'skipped' && brollChannels(shot).every(channel => brollSlots(shot, channel.id).length >= clipsNeeded.value))
const brollStillNeeded = (shot: Row<'broll_shots'>) => brollChannelsShort(shot).map(id => channelName(id) ?? 'every channel')
async function saveBroll(shot: Row<'broll_shots'>, patch: { status: string, clips_filmed: number }) {
  const ok = await run(async () => {
    must(await db.from('broll_shots').update(patch).eq('id', shot.id))
    Object.assign(shot, patch)
  })
  if (ok) await afterTick(patch.status)
}

/**
 * After a clip is added or removed: count the shot's clips with footage on any phone (every
 * channel, on screen or not); a shot is filmed once every channel it's filmed on has its clips.
 */
function brollClipChanged(shot: Row<'broll_shots'>) {
  keep(shot.id)
  const channels = rowChannelIds(shot)
  const next = channels.reduce((sum, channelId) => sum + rowSlots(shot, channelId).length, 0)
  const done = channels.every(channelId => rowSlots(shot, channelId).length >= clipsNeeded.value)
  const status = shot.status === 'skipped' ? 'skipped' : done ? 'filmed' : 'planned'
  if (next !== shot.clips_filmed || status !== shot.status) saveBroll(shot, { clips_filmed: next, status })
}

// Clips added on set are saved on the phone; once the shoot is ended, Upload sends them to
// Dropbox (spec §12). There's no test mode: without Dropbox nothing uploads and the clips stay on the phone.
// Clips go to the shoot's raw/ folder, by channel: hooks, VOs (beat by beat) and CTAs as files
// named by code (H01.mov; a VO beat in its beat folder, problem/V01.mov), b-roll loose in its
// beat folder under its own name.
// Editors mirror it under edited/.

// Sanity checks on submitted clips use the presets in Settings -> Defaults.
const { settings, load: loadRefData } = useRefData()
await loadRefData()
const clipRules = computed(() => clipRulesFrom(settings.value))
const brollClipLabel = (shot: Row<'broll_shots'>, channelName: string | null, index: number) =>
  `${channelName ? `${channelName} ` : ''}clip ${index + 1} of ${shot.description || 'this shot'}`
/** Each channel's clips go loose into that channel's b-roll folder (the trailing / keeps their own names). */
const brollClipFolder = (shot: Row<'broll_shots'>, channelId: string | null) =>
  `${brollFolder(bundle.value, shot, channelId)}/`

/** Clips added for a b-roll shot or an everyone-view item, to show their clip cards. */
const { clipFor, taken, load: loadClips, discardBefore, resync, phones, waiting, lost, uploadShoot, uploadRun, brollSpots, assignBroll, brollClips } = useClipUpload()

// --- the b-roll bin: one clip, ticked against every shot it fits ------------------------------
// A b-roll clip is one file in Dropbox (in the folder of the shot it was added for). It can be
// ticked against any other b-roll shots, on any channel: nothing is uploaded again, and the
// manifest lists it under each (useClipUpload, buildManifest).
const binClips = computed(() => brollClips(shoot.value.code))
const binOpen = ref(false)
const spotKey = (shotId: string, channelId: string | null) => `${shotId}|${channelId ?? 'shared'}`
const spotOf = (target: string) => {
  const [, shot, channel] = target.split(':')
  return { shot: shot!, channel: channel === 'shared' ? null : channel! }
}
const spotLabel = (target: string) => (clipSpotInfo(bundle.value, target)?.label ?? 'a shot no longer on the shoot').replace(/^b-roll /, '')
const reuseFrom = ref<string | null>(null)
const reuseTicks = ref(new Set<string>())
const reuseSaving = ref(false)
function openReuse(target: string) {
  reuseFrom.value = target
  reuseTicks.value = new Set(brollSpots(target).map((spot) => {
    const { shot, channel } = spotOf(spot)
    return spotKey(shot, channel)
  }))
}
function toggleReuse(key: string) {
  const next = new Set(reuseTicks.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  reuseTicks.value = next
}
/** every shot a clip can be ticked for: each b-roll shot on each channel that films it, by beat */
const reuseOptions = computed(() => {
  const shots = bundle.value.broll.filter(shot => shot.status !== 'skipped' && !shot.still && wanted(shot))
  return [...new Set(shots.map(shot => shot.beat))].map(beat => ({
    title: beat,
    rows: shots.filter(shot => shot.beat === beat).sort((a, b) => a.sort_order - b.sort_order).flatMap(shot =>
      allChannelIds(shot).map(channelId => ({
        key: spotKey(shot.id, channelId),
        shot,
        channelId,
        label: `${shot.description || 'Untitled shot'}${channelName(channelId) ? ` · ${channelName(channelId)}` : ''}`
      })))
  }))
})
async function saveReuse() {
  const from = reuseFrom.value
  if (!from) return
  // each spot the clip fills, by shot and channel
  const current = new Map<string, string[]>()
  for (const spot of brollSpots(from)) {
    const { shot, channel } = spotOf(spot)
    const key = spotKey(shot, channel)
    current.set(key, [...(current.get(key) ?? []), spot])
  }
  const touched = new Set<string>()
  const add: { target: string, path: string }[] = []
  for (const option of reuseOptions.value.flatMap(group => group.rows)) {
    if (!reuseTicks.value.has(option.key) || current.has(option.key)) continue
    const slot = nextBrollSlot(option.shot, option.channelId)
    if (slot === null) continue
    add.push({ target: clipTarget.broll(option.shot.id, option.channelId, slot), path: brollClipFolder(option.shot, option.channelId) })
    touched.add(option.shot.id)
  }
  const drop = [...current].filter(([key]) => !reuseTicks.value.has(key)).flatMap(([key, spots]) => {
    touched.add(key.split('|')[0]!)
    return spots
  })
  reuseSaving.value = true
  const ok = await run(() => assignBroll(from, add, drop), 'Clip updated')
  reuseSaving.value = false
  if (!ok) return
  reuseFrom.value = null
  for (const id of touched) {
    const shot = bundle.value.broll.find(entry => entry.id === id)
    if (shot) brollClipChanged(shot)
  }
}
/** A clip just added for a shot: offer to use it for more. */
function brollSaved(shot: Row<'broll_shots'>, target: string) {
  brollClipChanged(shot)
  if (shot.still || reuseOptions.value.flatMap(group => group.rows).length < 2) return
  toast.add({
    title: 'Clip added',
    description: 'Does it fit other shots too? Tick them: it isn\'t uploaded again.',
    icon: 'i-lucide-copy-plus',
    actions: [{ label: 'Use for more shots', onClick: () => openReuse(target) }]
  })
}

// --- a card's shots, channel by channel -----------------------------------------------------------
/** every channel any of the card's shots is filmed on (in view) */
const cardChannels = (card: BrollCard) => {
  const seen = new Map<string, { id: string | null, name: string | null }>()
  for (const shot of card.shots) {
    if (shot.status === 'skipped') continue
    for (const channel of brollChannels(shot)) if (!seen.has(channel.id ?? 'shared')) seen.set(channel.id ?? 'shared', channel)
  }
  return [...seen.values()]
}
const cardShotsOn = (card: BrollCard, channelId: string | null) =>
  card.shots.filter(shot => shot.status !== 'skipped' && allChannelIds(shot).includes(channelId))
/** the shot a new clip on this channel is added for; the card's others on the channel get it too */
const cardOwner = (card: BrollCard, channelId: string | null) => cardShotsOn(card, channelId)[0]!
const cardAlso = (card: BrollCard, channelId: string | null) => cardShotsOn(card, channelId).slice(1)
  .map(shot => ({ shot, slot: nextBrollSlot(shot, channelId) }))
  .filter(entry => entry.slot !== null)
  .map(entry => ({ target: clipTarget.broll(entry.shot.id, channelId, entry.slot!), path: brollClipFolder(entry.shot, channelId) }))
/** the card's clips on a channel, each once (one clip fills several of its shots) */
const cardClips = (card: BrollCard, channelId: string | null) => {
  const shown: { shot: Row<'broll_shots'>, index: number, target: string }[] = []
  const covered = new Set<string>()
  for (const shot of cardShotsOn(card, channelId)) {
    for (const index of brollSlots(shot, channelId)) {
      const target = clipTarget.broll(shot.id, channelId, index)
      if (covered.has(target)) continue
      for (const spot of brollSpots(target)) covered.add(spot)
      covered.add(target)
      shown.push({ shot, index, target })
    }
  }
  return shown
}
/** channels where some shot of the card still wants clips */
const cardChannelsShort = (card: BrollCard) => [...new Set(card.shots.filter(shot => shot.status !== 'skipped').flatMap(brollChannelsShort))]
const cardAllChannels = (card: BrollCard) => [...new Set(card.shots.filter(shot => shot.status !== 'skipped').flatMap(allChannelIds))]
/** how a card names its other shots: "F01 · problem: …" or "TF02 shot 3: …" */
function filmShotLabel(shot: Row<'broll_shots'>) {
  const text = bundle.value.text?.formats.find(entry => entry.id === shot.text_format_id)
  const where = text ? `${text.code} shot ${shot.position ?? '?'}` : shot.beat
  return `${where}: ${shot.description || 'Untitled shot'}`
}
function cardChanged(card: BrollCard) {
  keep(card.key)
  for (const shot of card.shots) brollClipChanged(shot)
}
function cardSaved(card: BrollCard, target: string) {
  keep(card.key)
  const [first, ...rest] = card.shots
  for (const shot of rest) brollClipChanged(shot)
  if (first) brollSaved(first, target)
}
function skipCard(card: BrollCard) {
  keep(card.key)
  const skipping = !cardSkipped(card)
  for (const shot of card.shots) if ((shot.status === 'skipped') !== skipping) skipBroll(shot)
}

// The checklist is live on every phone: clips added elsewhere, ticks, skips, b-roll counts,
// starting / ending the shoot and the upload request all reload it. Coming back to the app
// (iOS drops the connection in the background) reloads it too.
let reloadTimer: ReturnType<typeof setTimeout> | undefined
const reloadSoon = () => {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => refresh().then(healTicks).catch(() => {}), 400)
}
const shootRef = () => ({ code: shoot.value.code, id: shoot.value.id, revertedAt: shoot.value.reverted_at })
// reverted (on any phone) while this one has the checklist open: drop the clips saved before
watch(() => shoot.value.reverted_at, revertedAt => discardBefore(shoot.value.code, revertedAt).catch(() => {}))
function onVisible() {
  if (document.visibilityState !== 'visible') return
  reloadSoon()
  resync(shootRef()).catch(() => {})
}
let stopClips: (() => void) | undefined
let live: ReturnType<typeof db.channel> | undefined
onMounted(async () => {
  const id = shoot.value.id
  live = db.channel(`shoot-${id}`)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'shoots', filter: `id=eq.${id}` }, reloadSoon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'shoot_items', filter: `shoot_id=eq.${id}` }, reloadSoon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'broll_shots', filter: `shoot_id=eq.${id}` }, reloadSoon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'still_shots', filter: `shoot_id=eq.${id}` }, reloadSoon)
    .subscribe()
  document.addEventListener('visibilitychange', onVisible)
  stopClips = await loadClips(shootRef(), reloadSoon).catch(() => undefined)
  await healTicks()
})

/**
 * Ticks that never landed: a clip is saved and shared, then ticking its take off fails (the phone
 * lost its connection in between) and nothing tries again (Joe 2026-12-26: S016's 42 VOs stayed
 * planned with every clip in). Each time the checklist loads, every item with a clip for each of
 * its takes is ticked off: an admin's for everyone, a member's for their own.
 */
let healing = false
async function healTicks() {
  if (healing || !['shooting', 'filmed'].includes(shoot.value.status)) return
  const due = bundle.value.items.filter(item => item.status === 'planned'
    && (isAdmin.value || (!!mine.value && item.person_id === mine.value.id))
    && itemBeats(item).every(beat => taken(clipTarget.item(item.id, beat))))
  if (!due.length) return
  healing = true
  try {
    const { error } = await db.from('shoot_items').update({ status: 'filmed' }).in('id', due.map(item => item.id)).eq('status', 'planned')
    if (!error) for (const item of due) item.status = 'filmed'
  } finally {
    healing = false
  }
}
onBeforeUnmount(() => {
  stopClips?.()
  if (live) db.removeChannel(live)
  document.removeEventListener('visibilitychange', onVisible)
  clearTimeout(reloadTimer)
})

/** Clips on this phone still to go to Dropbox: they go up as they're saved, or once back online. */
const waitingClips = computed(() => waiting(shoot.value.code))
/** clips the old test mode never sent and the phone no longer has: they need adding again */
const lostClips = computed(() => lost(shoot.value.code))
const waitingSize = computed(() => formatFileSize(waitingClips.value.reduce((total, clip) => total + clip.size, 0)))
const shootEnded = computed(() => !['draft', 'planned', 'shooting'].includes(shoot.value.status))
const uploadingThisShoot = computed(() => uploadRun.active && uploadRun.shoot === shoot.value.code)
const uploadClips = () => uploadShoot(shoot.value.code)

// One Upload for the whole shoot: asking once (on any phone) sets it on the shoot, and every
// phone with the checklist open, or that opens it later, uploads its own clips by itself.
const uploadRequested = computed(() => !!shoot.value.upload_requested_at)
const phoneProgress = computed(() => phones(shoot.value.id))
const requesting = ref(false)
async function requestUploadAll() {
  requesting.value = true
  const { data } = await db.auth.getUser()
  const ok = await run(async () => {
    must(await db.from('shoots')
      .update({ upload_requested_at: new Date().toISOString(), upload_requested_by: data.user?.id ?? null })
      .eq('id', shoot.value.id))
    shoot.value.upload_requested_at = new Date().toISOString()
  })
  requesting.value = false
  if (ok) uploadClips()
}
watch(() => [uploadRequested.value, shootEnded.value, waitingClips.value.length] as const, ([requested, ended, count]) => {
  if (requested && ended && count && !uploadRun.active) uploadClips()
})

function skipBroll(shot: Row<'broll_shots'>) {
  if (!isAdmin.value) return
  keep(shot.id)
  const skipped = shot.status === 'skipped'
  const done = rowChannelIds(shot).every(channelId => rowSlots(shot, channelId).length >= clipsNeeded.value)
  saveBroll(shot, { clips_filmed: shot.clips_filmed, status: skipped ? (done ? 'filmed' : 'planned') : 'skipped' })
}

// --- stills (statics spec §5) ----------------------------------------------------------------
// Photos for static ads, one each (Joe, 2026-12-12): a product still once for the whole shoot, by
// anyone; an avatar still on each channel. Like b-roll they go loose into their folder, and the
// still is ticked off once it has its photo (an avatar still, on every channel).
const showStills = computed(() => show.value === 'all' || show.value === 'stills')
/** one photo each */
const STILL_PHOTOS = 1
/** who a still's photo is for: the shoot (product, anyone takes it) or each channel (avatar) */
const stillOwnersAll = (still: Row<'still_shots'>): { id: string, name: string }[] => still.kind === 'product'
  ? [{ id: PRODUCT_STILL_OWNER, name: 'Anyone' }]
  : bundle.value.channels.map(channel => ({ id: channel.id, name: channel.name }))
/** …the ones in view: a product still for everyone, an avatar still on a person's own channels */
const stillOwners = (still: Row<'still_shots'>) => stillOwnersAll(still).filter(owner => !person.value
  || still.kind === 'product' || bundle.value.channelPeople?.[owner.id]?.includes(person.value.id))
const visibleStills = computed(() => notOnShoot.value ? [] : (bundle.value.statics?.stills ?? []).filter(still => stillOwners(still).length))
const MAX_STILL_PHOTOS = 40
const stillSlots = (still: Row<'still_shots'>, ownerId: string) =>
  Array.from({ length: MAX_STILL_PHOTOS }, (_, index) => index).filter(index => taken(clipTarget.still(still.id, ownerId, index)))
const nextStillSlot = (still: Row<'still_shots'>, ownerId: string) => {
  const used = stillSlots(still, ownerId)
  if (used.length >= STILL_PHOTOS) return null
  return Array.from({ length: MAX_STILL_PHOTOS }, (_, index) => index).find(index => !used.includes(index)) ?? null
}
const stillDone = (still: Row<'still_shots'>) => stillOwnersAll(still).every(owner => stillSlots(still, owner.id).length >= STILL_PHOTOS)
const stillDoneInView = (still: Row<'still_shots'>) => still.status === 'filmed'
  || (still.status !== 'skipped' && stillOwners(still).every(owner => stillSlots(still, owner.id).length >= STILL_PHOTOS))
const stillsShort = (still: Row<'still_shots'>) => stillOwnersAll(still).filter(owner => stillSlots(still, owner.id).length < STILL_PHOTOS).map(owner => owner.name)
const stillGroups = computed(() => (['product', 'avatar'] as const).map(kind => ({
  kind,
  title: kind === 'product' ? 'Product' : 'Avatar',
  stills: visibleStills.value.filter(still => still.kind === kind && stillToDo(still.id, still.status === 'skipped' || stillDoneInView(still)))
})).filter(group => group.stills.length))
async function saveStill(still: Row<'still_shots'>, patch: { status: string, photos_filmed: number }) {
  const ok = await run(async () => {
    must(await db.from('still_shots').update(patch).eq('id', still.id))
    Object.assign(still, patch)
  })
  if (ok) await afterTick(patch.status)
}
function stillPhotoChanged(still: Row<'still_shots'>) {
  keep(still.id)
  const total = stillOwnersAll(still).reduce((sum, owner) => sum + stillSlots(still, owner.id).length, 0)
  saveStill(still, { photos_filmed: total, status: still.status === 'skipped' ? 'skipped' : stillDone(still) ? 'filmed' : 'planned' })
}
function skipStill(still: Row<'still_shots'>) {
  if (!isAdmin.value) return
  keep(still.id)
  saveStill(still, {
    photos_filmed: still.photos_filmed,
    status: still.status === 'skipped' ? (stillDone(still) ? 'filmed' : 'planned') : 'skipped'
  })
}
const stillPhotoFolder = (still: Row<'still_shots'>, ownerId: string) => `${stillFolder(bundle.value, still.kind as 'product' | 'avatar', still.kind === 'product' ? null : ownerId)}/`
const stillPhotoLabel = (still: Row<'still_shots'>, owner: string) => `${still.kind === 'product' ? 'The' : `${owner}'s`} photo of ${still.description || 'this still'}`

</script>

<template>
  <div class="mx-auto max-w-3xl px-3 pb-16 sm:px-6">
    <header class="sticky top-0 z-10 -mx-3 border-b border-default bg-default/95 px-3 py-3 backdrop-blur sm:-mx-6 sm:px-6">
      <div class="flex items-center gap-2">
        <UButton
          icon="i-lucide-arrow-left"
          color="neutral"
          variant="ghost"
          :to="`/shoots/${shoot.code}`"
          aria-label="Back to shoot"
        />
        <div class="min-w-0 flex-1">
          <h1 class="truncate font-semibold text-highlighted">
            <span class="font-mono">{{ shoot.code }}</span> · {{ bundle.product.name }}
          </h1>
          <p class="truncate text-xs text-muted">
            {{ bundle.brand.name }} · {{ formatDate(shoot.shoot_date) }}
            <template v-if="shoot.location_notes">
              · {{ shoot.location_notes }}
            </template>
            <template v-if="person">
              · {{ person.name }}
            </template>
          </p>
        </div>
        <ShootElapsed :shoot="shoot" />
        <span class="text-sm font-medium text-highlighted tabular-nums">{{ progress.done }}/{{ progress.total }}</span>
        <div>
          <ShootControls ref="controls" :shoot="shoot" :remaining="remaining" size="sm" @changed="refresh" />
        </div>
      </div>

      <div v-if="isAdmin" class="mt-2 flex gap-1.5 overflow-x-auto">
        <UButton
          label="Everyone"
          size="sm"
          :color="person ? 'neutral' : 'primary'"
          :variant="person ? 'subtle' : 'solid'"
          @click="setPerson(null)"
        />
        <UButton
          v-for="p in bundle.people"
          :key="p.id"
          :label="p.name"
          size="sm"
          :color="person?.id === p.id ? 'primary' : 'neutral'"
          :variant="person?.id === p.id ? 'solid' : 'subtle'"
          @click="setPerson(p.slug)"
        />
      </div>
      <div class="mt-1.5 flex gap-1.5 overflow-x-auto">
        <UButton
          v-for="option in showOptions"
          :key="option.value"
          :label="option.label"
          size="xs"
          :color="show === option.value ? 'primary' : 'neutral'"
          :variant="show === option.value ? 'soft' : 'ghost'"
          @click="setFilter({ show: option.value })"
        >
          <template v-if="option.count !== undefined" #trailing>
            <span class="text-xs tabular-nums opacity-70">{{ option.count }}</span>
          </template>
        </UButton>
        <UButton
          label="Not done"
          icon="i-lucide-list-todo"
          size="xs"
          class="ml-auto shrink-0"
          :color="notDone ? 'primary' : 'neutral'"
          :variant="notDone ? 'soft' : 'ghost'"
          :aria-pressed="notDone"
          @click="setFilter({ left: !notDone })"
        />
      </div>
    </header>

    <UAlert
      v-if="shoot.status === 'draft'"
      class="mt-4"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      title="This shoot is still a draft"
      description="Codes and scripts can still change. Mark the shoot as planned before filming from this sheet."
    />
    <UAlert
      v-else-if="shoot.status === 'planned'"
      class="mt-4"
      color="info"
      variant="subtle"
      icon="i-lucide-clapperboard"
      :title="isAdmin ? 'Ready when you are' : 'Waiting for an admin to start the shoot'"
      :description="isAdmin ? 'Press Start shoot, or just tick off the first shot and the shoot starts automatically.' : 'Your shots are below to read through. You can tick them off and add clips once it starts.'"
    />


    <UAlert
      v-if="lostClips.length"
      class="mt-4"
      color="error"
      variant="subtle"
      icon="i-lucide-file-x"
      :title="`${lostClips.length} clip${lostClips.length === 1 ? ' was' : 's were'} never uploaded and ${lostClips.length === 1 ? 'isn\'t' : 'aren\'t'} on this phone any more`"
      description="They were marked uploaded while Dropbox wasn't connected. Each one is marked below: add it again (from Photos if it's there, or film it again) and it uploads with the rest."
    />

    <!-- clips saved on this phone, and once the shoot is ended, every phone's upload -->
    <div
      v-if="uploadingThisShoot || waitingClips.length || (shootEnded && phoneProgress.length)"
      class="mt-4 space-y-3 rounded-lg border p-3"
      :class="shootEnded ? 'border-primary/40 bg-primary/5' : 'border-default'"
    >
      <div class="flex items-center gap-2">
        <UIcon
          :name="uploadingThisShoot ? 'i-lucide-loader-circle' : shootEnded ? 'i-lucide-cloud-upload' : 'i-lucide-smartphone'"
          class="size-5 shrink-0 text-muted"
          :class="{ 'animate-spin': uploadingThisShoot }"
        />
        <div class="min-w-0 flex-1 text-sm">
          <template v-if="uploadingThisShoot">
            <p class="font-medium text-highlighted">
              This phone: uploading {{ Math.min(uploadRun.done + 1, uploadRun.total) }} of {{ uploadRun.total }} to Dropbox
            </p>
            <p class="text-muted">
              Keep filming: clips go up as you save them. Keep the app open while they do.
            </p>
          </template>
          <template v-else-if="waitingClips.length">
            <p v-if="uploadRun.error && uploadRun.shoot === shoot.code" class="mb-1 font-medium text-error">
              {{ uploadRun.error }}
            </p>
            <p class="font-medium text-highlighted">
              {{ waitingClips.length }} clip{{ waitingClips.length === 1 ? '' : 's' }} saved on this phone · {{ waitingSize }}
            </p>
            <p class="text-muted">
              <template v-if="waitingClips.some(clip => clip.state === 'failed')">
                Some uploads didn't go through. They try again when the phone is back online, or press Try again.
              </template>
              <template v-else>
                Waiting to upload: they go to Dropbox by themselves while the app is open and online.
              </template>
            </p>
          </template>
          <template v-else>
            <p class="font-medium text-highlighted">
              {{ uploadRequested ? 'Uploading from every phone' : 'Clips on everyone\'s phones' }}
            </p>
            <p class="text-muted">
              Nothing left to upload on this phone.
            </p>
          </template>
        </div>
        <UButton
          v-if="!uploadingThisShoot && (waitingClips.length || (shootEnded && !uploadRequested))"
          :label="waitingClips.length ? 'Try again' : 'Upload all phones'"
          icon="i-lucide-cloud-upload"
          size="sm"
          :loading="requesting"
          @click="waitingClips.length ? uploadClips() : requestUploadAll()"
        />
      </div>
      <UProgress v-if="uploadingThisShoot" :model-value="uploadRun.done" :max="uploadRun.total" size="sm" />

      <!-- each phone's progress: whose clips are still to go -->
      <ul v-if="shootEnded && phoneProgress.length" class="space-y-1.5 border-t border-default pt-2 text-sm">
        <li v-for="phone in phoneProgress" :key="phone.name" class="flex items-center gap-2">
          <UIcon
            :name="phone.uploaded === phone.total ? 'i-lucide-circle-check' : 'i-lucide-smartphone'"
            class="size-4 shrink-0"
            :class="phone.uploaded === phone.total ? 'text-success' : 'text-muted'"
          />
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ phone.name }}</span>
          <span class="text-muted tabular-nums">{{ phone.uploaded }}/{{ phone.total }} uploaded</span>
        </li>
        <li v-if="uploadRequested && phoneProgress.some(phone => phone.uploaded < phone.total)" class="text-xs text-muted">
          Anyone still to go just needs to open this checklist and keep the app open.
        </li>
      </ul>
    </div>

    <fieldset :disabled="waitingToStart" class="m-0 min-w-0 border-0 p-0">
    <section v-for="section in sections" :key="section.title" class="mt-6">
      <h2 class="mb-2 flex items-baseline gap-2 text-sm font-semibold text-highlighted uppercase">
        {{ section.title }}
        <span v-if="section.hint" class="text-xs font-normal text-muted normal-case">{{ section.hint }}</span>
        <span class="ml-auto text-xs font-normal text-muted tabular-nums">{{ section.done }}/{{ section.total }}</span>
      </h2>

      <div class="space-y-2">
        <article
          v-for="shot in section.shots"
          :key="shot.key"
          class="space-y-2 rounded-lg border border-default p-3"
          :class="{
            'border-success/40 bg-success/5': shotDone(shot) && !peopleRows(shot).every(row => row.skipped),
            'opacity-60': peopleRows(shot).every(row => row.skipped)
          }"
        >
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-mono text-base font-bold text-highlighted">{{ shot.group.code }}</span>
            <!-- a VO beat: which one, and which wording when it has more than one -->
            <span v-if="shot.take" class="text-sm font-semibold text-highlighted uppercase">{{ takeLabel(shot.take) }}</span>
            <UBadge
              v-if="shot.group.kind === 'body' && shot.section !== 'body'"
              :label="shot.section === 'hook' ? 'Opens a standalone VO' : 'Closes a standalone VO'"
              color="primary"
              variant="subtle"
              size="sm"
            />
            <UBadge v-if="shotLine(shot).hookType" :label="shotLine(shot).hookType!" color="neutral" variant="subtle" size="sm" />
            <UBadge v-if="shot.group.items[0]!.cta_mode" :label="shot.group.items[0]!.cta_mode!" color="info" variant="subtle" size="sm" />
            <UBadge v-if="shotLine(shot).show === 'voice_note'" label="Voice note" color="info" variant="subtle" size="sm" />
            <span v-if="shot.group.items[0]!.location" class="flex items-center gap-0.5 text-xs text-muted">
              <UIcon name="i-lucide-map-pin" />{{ shot.group.items[0]!.location }}
            </span>
            <span class="ml-auto text-xs text-muted tabular-nums">
              {{ peopleRows(shot).filter(row => row.filmed || row.skipped).length }}/{{ peopleRows(shot).length }}
            </span>
          </div>

          <p v-if="shot.group.kind === 'body' && shot.group.items[0]!.title" class="text-xs font-medium text-muted">
            {{ shot.group.items[0]!.title }}
          </p>
          <p class="text-lg leading-snug text-highlighted">
            {{ shotLine(shot).text }}
          </p>
          <p v-if="shot.group.items[0]!.filming_notes" class="flex items-start gap-1.5 rounded-md bg-elevated/60 px-2 py-1.5 text-sm text-default">
            <UIcon name="i-lucide-video" class="mt-0.5 shrink-0 text-muted" />
            <span><span class="font-medium">How to film:</span> {{ shot.group.items[0]!.filming_notes }}</span>
          </p>
          <p v-for="item in person ? [] : ownVersionsOf(shot)" :key="`own-${item.id}`" class="text-sm text-muted">
            <span class="font-medium text-default">{{ personName(item.person_id) }}'s version:</span>
            {{ ownLine(item, shot.take) }}
          </p>

          <!-- each person: their takes of this shot (one per channel, or one for all of them when
               the line uses no channel slot), each ticked by its clip -->
          <div v-for="row in peopleRows(shot)" :key="row.person" class="space-y-2 border-t border-default pt-2">
            <div class="flex flex-wrap items-center gap-2">
              <UIcon
                :name="row.filmed ? 'i-lucide-circle-check' : row.skipped ? 'i-lucide-skip-forward' : 'i-lucide-circle'"
                class="size-5"
                :class="row.filmed ? 'text-success' : 'text-muted'"
              />
              <span class="font-medium text-highlighted" :class="{ 'line-through': row.skipped }">{{ personName(row.person) }}</span>
              <!-- only an admin skips (the database enforces it) -->
              <UButton
                v-if="isAdmin && !row.filmed"
                :label="`${row.skipped ? 'Unskip' : 'Skip'}${shot.group.kind === 'body' ? ` ${shot.group.code}` : ''}`"
                size="xs"
                color="neutral"
                :variant="row.skipped ? 'solid' : 'ghost'"
                class="ml-auto"
                @click="keep(shot.key); toggleSkip(row.items)"
              />
            </div>
            <template v-if="!row.skipped">
              <div class="flex flex-wrap gap-2">
                <ChecklistTake
                  v-for="take in row.takes"
                  :key="take.key"
                  part="actions"
                  :recording="take"
                  :bundle="bundle"
                  :rules="clipRules"
                  :button-label="takeButtonLabel(take)"
                  @saved="keep(shot.key); syncTake(take)"
                  @removed="keep(shot.key); syncTake(take)"
                />
              </div>
              <ChecklistTake
                v-for="take in row.takes"
                :key="`clip-${take.key}`"
                part="clip"
                :recording="take"
                :bundle="bundle"
                @removed="keep(shot.key); syncTake(take)"
              />
            </template>
          </div>
        </article>
      </div>
    </section>

    <p v-if="!person && sections.length" class="mt-3 text-xs text-muted">
      Each take is ticked once its clip is saved. A line that uses no channel slot is filmed once and used on all of a person's channels.
    </p>
    <section v-if="showBroll && brollGroups.length" class="mt-8">
      <h2 class="mb-2 text-sm font-semibold text-highlighted uppercase">
        B-roll
      </h2>
      <!-- the bin: every b-roll clip once, with the shots it's ticked for -->
      <div v-if="binClips.length" class="mb-4 rounded-lg border border-default px-3 py-2">
        <button type="button" class="flex w-full items-center gap-2 text-left" @click="binOpen = !binOpen">
          <UIcon name="i-lucide-chevron-right" class="size-4 text-muted transition-transform" :class="{ 'rotate-90': binOpen }" />
          <span class="flex-1 text-sm font-medium text-highlighted">B-roll clips</span>
          <UBadge :label="String(binClips.length)" color="neutral" variant="subtle" size="sm" />
        </button>
        <p class="mt-1 text-xs text-muted">
          One file per clip, used for every shot it's ticked for, on any channel. Add a clip on a shot below, then tick more shots for it here.
        </p>
        <ul v-if="binOpen" class="mt-2 divide-y divide-default text-sm">
          <li v-for="entry in binClips" :key="entry.target" class="flex items-center gap-2 py-1.5">
            <UIcon name="i-lucide-file-video" class="size-4 shrink-0 text-muted" />
            <div class="min-w-0 flex-1">
              <p class="truncate text-highlighted">
                {{ entry.name }}
              </p>
              <p class="text-xs text-muted">
                {{ entry.spots.map(spotLabel).join('; ') }}<template v-if="entry.by">
                  · on {{ entry.by }}'s phone
                </template>
              </p>
            </div>
            <UButton label="Shots" icon="i-lucide-list-checks" size="xs" color="neutral" variant="soft" @click="openReuse(entry.target)" />
          </li>
        </ul>
      </div>
      <UModal
        :open="!!reuseFrom"
        title="Use this clip for"
        description="Tick every shot it fits, on any channel. It stays one file in Dropbox: nothing is uploaded again."
        @update:open="(value: boolean) => { if (!value) reuseFrom = null }"
      >
        <template #body>
          <div class="space-y-4">
            <div v-for="group in reuseOptions" :key="group.title">
              <h3 class="mb-1 text-xs font-medium text-muted uppercase">
                {{ group.title }}
              </h3>
              <div class="space-y-1.5">
                <UCheckbox
                  v-for="row in group.rows"
                  :key="row.key"
                  :model-value="reuseTicks.has(row.key)"
                  :label="row.label"
                  @update:model-value="toggleReuse(row.key)"
                />
              </div>
            </div>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton label="Cancel" color="neutral" variant="ghost" @click="reuseFrom = null" />
            <UButton label="Save" :loading="reuseSaving" :disabled="!reuseTicks.size" @click="saveReuse" />
          </div>
        </template>
      </UModal>
      <div v-for="group in brollGroups" :key="group.title" class="mb-4">
        <h3 class="mb-1.5 text-xs font-medium text-muted uppercase">
          {{ group.title }}
        </h3>
        <div class="space-y-1.5">
          <div
            v-for="card in group.cards"
            :key="card.key"
            class="rounded-lg border border-default px-3 py-2"
            :class="{
              'border-success/40 bg-success/5': cardDone(card) && !cardSkipped(card),
              'opacity-60': cardSkipped(card)
            }"
          >
            <div class="flex items-start gap-3">
              <div class="min-w-0 flex-1">
                <p class="text-highlighted" :class="{ 'line-through': cardSkipped(card) }">
                  {{ card.shots[0]!.description || 'Untitled shot' }}
                </p>
                <!-- shots filmed together (the planner's Film with…): one clip fills them all -->
                <p v-if="card.shots.length > 1" class="text-xs text-primary">
                  <UIcon name="i-lucide-link" class="mr-0.5 inline size-3 align-[-2px]" />
                  Also for {{ card.shots.slice(1).map(filmShotLabel).join('; ') }}. One clip fills them all.
                </p>
                <p v-if="card.shots.some(libraryClipsFor)" class="text-xs text-primary">
                  {{ card.shots.reduce((sum, shot) => sum + libraryClipsFor(shot), 0) }} clip{{ card.shots.reduce((sum, shot) => sum + libraryClipsFor(shot), 0) === 1 ? '' : 's' }} from the library: only the channels listed still film it
                </p>
                <p class="text-xs text-muted">
                  <template v-if="cardAllChannels(card).length > 1">
                    {{ cardAllChannels(card).length - cardChannelsShort(card).length }}/{{ cardAllChannels(card).length }} channels filmed<template v-if="clipsNeeded > 1">
                      · {{ clipsNeeded }} clips each
                    </template>
                  </template>
                  <template v-else>
                    {{ cardClips(card, cardAllChannels(card)[0] ?? null).length }}/{{ clipsNeeded }} clip{{ clipsNeeded === 1 ? '' : 's' }}
                  </template>
                </p>
                <p
                  v-if="!cardSkipped(card) && cardChannelsShort(card).length && cardChannelsShort(card).length < cardAllChannels(card).length"
                  class="text-xs"
                  :class="cardDone(card) ? 'text-warning' : 'text-muted'"
                >
                  Still needed from {{ cardChannelsShort(card).map(id => channelName(id) ?? 'every channel').join(', ') }}
                </p>
              </div>
              <UButton
                v-if="isAdmin"
                :label="cardSkipped(card) ? 'Unskip' : 'Skip'"
                size="sm"
                color="neutral"
                :variant="cardSkipped(card) ? 'solid' : 'ghost'"
                @click="skipCard(card)"
              />
            </div>
            <!-- per channel: an add-clip button for the next free slot (filling every shot of the card there); each clip shows below once added -->
            <div v-for="channel in cardChannels(card)" :key="channel.id ?? 'shared'" class="mt-2">
              <div class="flex flex-wrap items-center gap-2">
                <UBadge v-if="channel.name" :label="channel.name" color="neutral" variant="outline" size="sm" class="w-20 justify-center" />
                <ClipCapture
                  v-if="nextBrollSlot(cardOwner(card, channel.id), channel.id) !== null"
                  part="actions"
                  :photo="cardOwner(card, channel.id).still"
                  :shoot="shoot.code"
                  :target="clipTarget.broll(cardOwner(card, channel.id).id, channel.id, nextBrollSlot(cardOwner(card, channel.id), channel.id)!)"
                  :path="brollClipFolder(cardOwner(card, channel.id), channel.id)"
                  :also="cardAlso(card, channel.id)"
                  :rules="clipRules"
                  :label="brollClipLabel(cardOwner(card, channel.id), channel.name, nextBrollSlot(cardOwner(card, channel.id), channel.id)!)"
                  :spot-info="(target: string) => clipSpotInfo(bundle, target)"
                  @saved="(target: string) => cardSaved(card, target)"
                  @removed="cardChanged(card)"
                  @library="reloadSoon"
                />
              </div>
              <ClipCapture
                v-for="clip in cardClips(card, channel.id)"
                :key="clip.target"
                part="clip"
                class="mt-2"
                :shoot="shoot.code"
                :target="clip.target"
                :path="brollClipFolder(clip.shot, channel.id)"
                :label="brollClipLabel(clip.shot, channel.name, clip.index)"
                :photo="clip.shot.still"
                :together="card.shots.length > 1 ? card.shots.map(shot => shot.id) : undefined"
                @removed="cardChanged(card)"
                @reuse="(target: string) => clip.shot.still ? undefined : openReuse(target)"
              />
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- stills for static ads: one photo each, for the shoot (product) or on each channel (avatar) -->
    <section v-if="showStills && stillGroups.length" class="mt-8">
      <h2 class="mb-2 text-sm font-semibold text-highlighted uppercase">
        Stills
      </h2>
      <div v-for="group in stillGroups" :key="group.kind" class="mb-4">
        <h3 class="mb-1.5 text-xs font-medium text-muted uppercase">
          {{ group.title }}
        </h3>
        <div class="space-y-1.5">
          <div
            v-for="still in group.stills"
            :key="still.id"
            class="rounded-lg border border-default px-3 py-2"
            :class="{
              'border-success/40 bg-success/5': stillDoneInView(still),
              'opacity-60': still.status === 'skipped'
            }"
          >
            <div class="flex items-start gap-3">
              <div class="min-w-0 flex-1">
                <p class="text-highlighted" :class="{ 'line-through': still.status === 'skipped' }">
                  {{ still.description || 'Untitled still' }}
                </p>
                <p class="text-xs text-muted">
                  <template v-if="still.kind === 'product'">
                    One photo for the whole shoot, by anyone
                  </template>
                  <template v-else>
                    One photo on each channel · {{ stillOwnersAll(still).length - stillsShort(still).length }}/{{ stillOwnersAll(still).length }} done
                  </template>
                </p>
                <p
                  v-if="still.status !== 'skipped' && stillsShort(still).length && stillsShort(still).length < stillOwnersAll(still).length"
                  class="text-xs"
                  :class="stillDoneInView(still) ? 'text-warning' : 'text-muted'"
                >
                  Still needed from {{ stillsShort(still).join(', ') }}
                </p>
              </div>
              <UButton
                v-if="isAdmin"
                :label="still.status === 'skipped' ? 'Unskip' : 'Skip'"
                size="sm"
                color="neutral"
                :variant="still.status === 'skipped' ? 'solid' : 'ghost'"
                @click="skipStill(still)"
              />
            </div>
            <div v-for="owner in stillOwners(still)" :key="owner.id" class="mt-2">
              <div v-if="still.status !== 'skipped'" class="flex flex-wrap items-center gap-2">
                <UBadge v-if="still.kind !== 'product'" :label="owner.name" color="neutral" variant="outline" size="sm" class="w-24 justify-center truncate" />
                <ClipCapture
                  v-if="nextStillSlot(still, owner.id) !== null"
                  part="actions"
                  photo
                  :shoot="shoot.code"
                  :target="clipTarget.still(still.id, owner.id, nextStillSlot(still, owner.id)!)"
                  :path="stillPhotoFolder(still, owner.id)"
                  :label="stillPhotoLabel(still, owner.name)"
                  :spot-info="(target: string) => clipSpotInfo(bundle, target)"
                  @saved="stillPhotoChanged(still)"
                  @removed="stillPhotoChanged(still)"
                />
              </div>
              <ClipCapture
                v-for="index in stillSlots(still, owner.id)"
                :key="index"
                part="clip"
                photo
                class="mt-2"
                :shoot="shoot.code"
                :target="clipTarget.still(still.id, owner.id, index)"
                :path="stillPhotoFolder(still, owner.id)"
                :label="stillPhotoLabel(still, owner.name)"
                @removed="stillPhotoChanged(still)"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
    </fieldset>

    <p v-if="!sections.length && !(showBroll && brollGroups.length) && !(showStills && stillGroups.length)" class="py-16 text-center text-muted">
      <template v-if="notOnShoot">
        You're not on this shoot's cast, so there's nothing for you to film.
      </template>
      <template v-else-if="notDone && progress.total">
        Everything here is done.
        <UButton label="Show it all" variant="link" class="p-0" @click="setFilter({ left: false })" />
      </template>
      <template v-else-if="show === 'all' && (!person || !isAdmin)">
        Nothing to film yet.
      </template>
      <template v-else>
        Nothing here for this filter.
        <UButton label="Show everything" variant="link" class="p-0" @click="setFilter({ person: null, show: 'all', left: false })" />
      </template>
    </p>
  </div>
</template>
