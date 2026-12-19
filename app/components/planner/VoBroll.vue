<script setup lang="ts">
import type { Row, Update } from '#shared/types/models'
import type { LoadedShoot, BrollShot } from '#shared/utils/loadShoot'
import type { ShotGroup } from '#shared/utils/shootsheet'
import type { ShotLibrary } from '~/composables/useShotLibrary'
import { beatShotRange, brollBeats, brollChannelIds, voBeatShots, voOfShot } from '#shared/utils/shootsheet'

// A VO's b-roll, written under it (Joe, 2026-12-18): each beat filmed over b-roll (and each further
// section of one) lists its shots in the order they play, so the VO reads as the video it makes.
// A shot is filmed on every channel with this VO, into b-roll/<VO>/<beat>[-pN]/<NN> (NN never
// changes, so moving a shot only changes the order). "Use one from another VO" puts the same shot
// here too: one shot filmed together (Film with…), one clip for both. Library clips are shots of
// their own, never filmed. Each beat says how many shots its length wants: Klip holds a clip 0.8
// to 1.6 s, so fewer leave the speaker showing, more are dropped from the end.
const props = defineProps<{
  group: ShotGroup
  bundle: LoadedShoot
  library: ShotLibrary
  draft: boolean
  /** a Live shoot's: read only */
  locked: boolean
  /** library clips can be added until the shoot goes to editing */
  libraryOpen: boolean
}>()
const emit = defineEmits<{ changed: [] }>()

const db = useDb()
const run = useAction()
const { settings } = useRefData()
const { isAdmin } = useAccess()
const primary = computed(() => props.group.items[0]!)
const templateId = computed(() => props.group.template_id)
/** the team writes b-roll (cast tick it off on set) */
const editable = computed(() => isAdmin.value && !props.locked)
const pace = computed(() => Number(settings.value?.words_per_second) || DEFAULT_WORDS_PER_SECOND)

/** the VO's beats filmed over b-roll, each section on its own: its words, length and shots */
const sections = computed(() => {
  const format = primary.value.format
  if (!format) return []
  const under = brollBeats(format)
  return allSections(parseBeats(primary.value.script_snapshot))
    .filter(section => under.includes(section.beat))
    .map((section) => {
      const seconds = estimateSeconds(section.script, pace.value)
      const shots = voBeatShots(props.bundle.broll, templateId.value, section.beat, section.part)
      return {
        key: `${section.beat}#${section.part}`,
        beat: section.beat,
        part: section.part,
        label: section.part > 1 ? `${section.beat}, part ${section.part}` : section.beat,
        script: section.script,
        seconds,
        range: beatShotRange(seconds),
        shots,
        playing: shots.filter(shot => shot.status !== 'skipped').length
      }
    })
})
/** this VO's shots under a beat or section it no longer has (a section taken off): listed to remove */
const strays = computed(() => props.bundle.broll.filter(shot => shot.body_template_id === templateId.value
  && !sections.value.some(section => section.beat === shot.beat && section.part === (shot.part ?? 1))))
const total = computed(() => props.bundle.broll.filter(shot => shot.body_template_id === templateId.value && shot.status !== 'skipped').length)
const open = ref(true)

type Section = (typeof sections.value)[number]
const nextOrder = () => Math.max(0, ...props.bundle.broll.map(shot => shot.sort_order)) + 1
const next = (section: Section) => ({
  position: Math.max(0, ...section.shots.map(shot => shot.position ?? 0)) + 1,
  shot_number: Math.max(0, ...section.shots.map(shot => shot.shot_number ?? 0)) + 1
})

async function add(section: Section) {
  await run(async () => {
    must(await db.from('broll_shots').insert({
      shoot_id: props.bundle.shoot.id!,
      channel_id: null,
      body_template_id: templateId.value,
      beat: section.beat,
      part: section.part,
      ...next(section),
      description: '',
      sort_order: nextOrder()
    }))
    emit('changed')
  })
}

async function update(shot: Row<'broll_shots'>, patch: Update<'broll_shots'>) {
  await run(async () => {
    must(await db.from('broll_shots').update(patch).eq('id', shot.id))
    emit('changed')
  })
}

async function remove(shot: Row<'broll_shots'>) {
  await run(async () => {
    must(await db.from('broll_shots').delete().eq('id', shot.id))
    emit('changed')
  })
}

/** Move a shot up or down the order: the beat's shots are numbered 1, 2… again in their new order. */
async function move(section: Section, shot: BrollShot, by: -1 | 1) {
  const order = [...section.shots]
  const from = order.findIndex(entry => entry.id === shot.id)
  const to = from + by
  if (from < 0 || to < 0 || to >= order.length) return
  order.splice(to, 0, ...order.splice(from, 1))
  await run(async () => {
    for (const [index, entry] of order.entries()) {
      if (entry.position !== index + 1) must(await db.from('broll_shots').update({ position: index + 1 }).eq('id', entry.id))
    }
    emit('changed')
  })
}

// --- the same shot under another VO's beat -----------------------------------------------------
const codeOf = (shot: Pick<BrollShot, 'body_template_id'>) => voOfShot(props.bundle.items, shot)?.code ?? 'VO'
const shotLabel = (shot: Pick<BrollShot, 'body_template_id' | 'beat' | 'part' | 'description'>) =>
  `${codeOf(shot)} · ${shot.beat}${(shot.part ?? 1) > 1 ? `, part ${shot.part}` : ''}: ${shot.description || 'Untitled shot'}`
/** other VOs' shots (filmed ones and library ones), to put the same shot under this beat too */
function otherShots(section: Section) {
  const here = new Set(section.shots.flatMap(shot => [shot.id, shot.film_group]).filter(Boolean))
  return props.bundle.broll
    .filter(shot => shot.body_template_id && shot.body_template_id !== templateId.value && !here.has(shot.id) && !(shot.film_group && here.has(shot.film_group)))
    .sort((a, b) => codeOf(a).localeCompare(codeOf(b), 'en', { numeric: true }) || a.beat.localeCompare(b.beat) || (a.position ?? 0) - (b.position ?? 0))
    .map(shot => ({ label: shotLabel(shot), value: shot.id }))
}
/**
 * The same shot under this beat: filmed together with the other VO's (one clip for both). A library
 * shot isn't filmed, so its clip is ticked on a library shot of its own here.
 */
async function useFrom(section: Section, id: string) {
  const other = props.bundle.broll.find(shot => shot.id === id)
  if (!other) return
  await run(async () => {
    const group = other.from_library ? null : other.film_group ?? crypto.randomUUID()
    if (group && !other.film_group) must(await db.from('broll_shots').update({ film_group: group }).eq('id', other.id))
    const shot = must(await db.from('broll_shots').insert({
      shoot_id: props.bundle.shoot.id!,
      channel_id: null,
      body_template_id: templateId.value,
      beat: section.beat,
      part: section.part,
      ...next(section),
      description: other.description,
      product_visible: other.product_visible,
      from_library: other.from_library,
      film_group: group,
      sort_order: nextOrder()
    }).select('id').single())!
    for (const tick of other.from_library ? props.library.tickedFor(other) : []) {
      must(await db.from('shoot_library_broll').insert({ shoot_id: props.bundle.shoot.id!, shot_id: shot.id, library_clip_id: tick.clip.id }))
    }
    emit('changed')
  }, other.from_library ? 'Library clip added here too' : `Filmed together with ${codeOf(other)}'s shot`)
}
/** the other VOs' beats a shot is also under (filmed together) */
const alsoUnder = (shot: BrollShot) => shot.film_group
  ? props.bundle.broll.filter(other => other.film_group === shot.film_group && other.id !== shot.id).map(other => `${codeOf(other)} ${other.beat}${(other.part ?? 1) > 1 ? ` part ${other.part}` : ''}`)
  : []

const libraryClipOf = (shot: Row<'broll_shots'>) => props.library.tickedFor(shot)[0]?.clip ?? null
const libraryOpenHere = computed(() => props.libraryOpen && !props.locked)
const filmedOn = (shot: BrollShot) => brollChannelIds(props.bundle, shot)

function coverage(section: Section): { text: string, color: 'warning' | 'neutral' | 'success' } | null {
  if (!section.range) return null
  const { min, max } = section.range
  const wants = min === max ? `${min}` : `${min}–${max}`
  const text = `about ${Math.round(section.seconds)}s · ${section.playing} shot${section.playing === 1 ? '' : 's'} · wants ${wants}`
  if (section.playing < min) return { text: `${text}: the speaker shows where they run out`, color: 'warning' }
  if (section.playing > max) return { text: `${text}: the last ${section.playing - max} won't fit`, color: 'warning' }
  return { text, color: 'success' }
}
const productTitle = 'The product is in this shot: its clips go to this product\'s b-roll library when the shoot goes Live. Click if it isn\'t.'
const noProductTitle = 'No product in this shot: its clips go to the general b-roll library, for any product. Click if the product is in it.'
</script>

<template>
  <div v-if="sections.length || strays.length" class="mt-2 rounded-lg border border-default">
    <button
      type="button"
      class="flex w-full items-center gap-2 px-3 py-1.5 text-left"
      :aria-expanded="open"
      @click="open = !open"
    >
      <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-muted transition-transform" :class="{ 'rotate-90': open }" />
      <UIcon name="i-lucide-film" class="size-4 shrink-0 text-muted" />
      <span class="text-xs font-semibold text-highlighted uppercase">B-roll</span>
      <span class="text-xs text-muted tabular-nums">{{ total }} shot{{ total === 1 ? '' : 's' }}</span>
    </button>
    <div v-if="open" class="divide-y divide-default border-t border-default">
      <div v-for="section in sections" :key="section.key" class="space-y-1.5 px-3 py-2">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-semibold text-highlighted uppercase">{{ section.label }}</span>
          <UBadge v-if="coverage(section)" :label="coverage(section)!.text" :color="coverage(section)!.color" variant="subtle" size="sm" />
          <div v-if="editable" class="ml-auto flex flex-wrap gap-1">
            <USelectMenu
              v-if="otherShots(section).length"
              :items="otherShots(section)"
              value-key="value"
              size="xs"
              icon="i-lucide-link"
              placeholder="Use one from another VO"
              class="w-52"
              :ui="{ content: 'min-w-96' }"
              :search-input="{ placeholder: 'Search shots' }"
              @update:model-value="useFrom(section, $event as string)"
            />
            <UButton
              v-if="libraryOpenHere"
              label="From the library"
              icon="i-lucide-library"
              size="xs"
              color="neutral"
              variant="ghost"
              title="Add clips earlier shoots filmed as shots of their own: nobody films them"
              @click="props.library.pickNew({ beat: section.beat, format_id: null, body_template_id: templateId, part: section.part })"
            />
            <UButton label="Add shot" icon="i-lucide-plus" size="xs" color="neutral" variant="subtle" @click="add(section)" />
          </div>
        </div>
        <p class="line-clamp-2 text-xs text-muted italic">
          {{ section.script }}
        </p>

        <ol class="space-y-1">
          <li v-for="(shot, index) in section.shots" :key="shot.id" class="flex flex-wrap items-center gap-1.5">
            <span class="w-5 shrink-0 text-right text-xs text-dimmed tabular-nums">{{ index + 1 }}</span>
            <div v-if="editable" class="flex shrink-0">
              <UButton icon="i-lucide-arrow-up" size="xs" color="neutral" variant="ghost" :disabled="index === 0" aria-label="Play earlier" @click="move(section, shot, -1)" />
              <UButton icon="i-lucide-arrow-down" size="xs" color="neutral" variant="ghost" :disabled="index === section.shots.length - 1" aria-label="Play later" @click="move(section, shot, 1)" />
            </div>
            <!-- a library clip: a shot of its own, never filmed -->
            <template v-if="shot.from_library">
              <UIcon name="i-lucide-library" class="size-4 shrink-0 text-primary" />
              <span class="min-w-40 flex-1 text-sm text-default" :title="shot.description">{{ libraryClipOf(shot)?.description || shot.description || 'Library clip' }}</span>
              <UBadge label="Library" color="primary" variant="subtle" size="sm" title="A clip an earlier shoot filmed: nobody films it" />
              <UButton
                v-if="libraryClipOf(shot)"
                icon="i-lucide-play"
                size="xs"
                color="neutral"
                variant="ghost"
                aria-label="View in Dropbox"
                :loading="props.library.viewing.value === libraryClipOf(shot)!.id"
                @click="props.library.viewClip(libraryClipOf(shot)!)"
              />
            </template>
            <template v-else>
              <UInput
                v-if="editable"
                :model-value="shot.description"
                placeholder="Describe the shot"
                size="sm"
                class="min-w-40 flex-1"
                @change="update(shot, { description: ($event.target as HTMLInputElement).value })"
              />
              <span v-else class="min-w-40 flex-1 text-sm text-default">{{ shot.description || 'Untitled shot' }}</span>
              <UButton
                :icon="shot.product_visible === false ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                :label="shot.product_visible === false ? 'No product' : undefined"
                size="xs"
                :color="shot.product_visible === false ? 'primary' : 'neutral'"
                variant="ghost"
                :disabled="!editable"
                :title="shot.product_visible === false ? noProductTitle : productTitle"
                :aria-label="shot.product_visible === false ? 'Mark the product as in this shot' : 'Mark this shot as having no product in it'"
                @click="update(shot, { product_visible: shot.product_visible === false })"
              />
              <UBadge
                v-if="alsoUnder(shot).length"
                :label="`Also ${alsoUnder(shot).join(', ')}`"
                icon="i-lucide-link"
                color="secondary"
                variant="subtle"
                size="sm"
                title="Filmed together: one clip plays under each"
              />
              <UBadge v-if="!filmedOn(shot).length" label="Nobody films it: the VO is skipped everywhere" icon="i-lucide-triangle-alert" color="warning" variant="subtle" size="sm" />
              <PlannerFilmWith v-if="editable" :shot="shot" :shots="props.bundle.broll" :label-of="(entry) => shotLabel(props.bundle.broll.find(row => row.id === entry.id) ?? { body_template_id: null, beat: '', part: 1, description: '' })" @changed="emit('changed')" />
            </template>
            <UBadge v-if="shot.status !== 'planned'" :label="shot.status" :color="ITEM_STATUS_COLORS[shot.status]" variant="subtle" size="sm" />
            <UButton
              v-if="props.draft && isAdmin && (!shot.from_library || libraryOpenHere)"
              icon="i-lucide-x"
              size="xs"
              color="neutral"
              variant="ghost"
              aria-label="Remove shot"
              @click="remove(shot)"
            />
          </li>
        </ol>
        <p v-if="!section.shots.length" class="text-xs text-dimmed">
          No shots yet.
        </p>
      </div>

      <div v-if="strays.length" class="space-y-1 px-3 py-2">
        <p class="text-xs text-warning">
          Under a beat this VO no longer has: remove them, or move what you need under a beat above.
        </p>
        <div v-for="shot in strays" :key="shot.id" class="flex items-center gap-2 text-sm">
          <span class="flex-1 text-default">{{ shotLabel(shot) }}</span>
          <UButton v-if="props.draft && isAdmin" icon="i-lucide-x" size="xs" color="neutral" variant="ghost" aria-label="Remove shot" @click="remove(shot)" />
        </div>
      </div>
    </div>
  </div>
</template>
