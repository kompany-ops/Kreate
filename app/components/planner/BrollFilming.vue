<script setup lang="ts">
import type { BrollShot, LoadedShoot } from '#shared/utils/loadShoot'
import type { ShotLibrary } from '~/composables/useShotLibrary'
import { brollBeats, brollChannelIds, groupShotList, voBeatShots, voOfShot } from '#shared/utils/shootsheet'

// The B-roll tab under the VOs (Joe, 2026-12-18): what to film, read only. B-roll is written and
// ordered under each VO in the VOs tab; here every VO's shots are listed by beat, in the order they
// play, so the list can be checked before the shoot. A shot used under several VOs (filmed
// together) is filmed once: it's listed under the first VO, and the others point to it. Library
// clips are listed but never filmed. Older format-beat shots no VO took (a draft's from before) are
// listed to remove.
const props = defineProps<{
  bundle: LoadedShoot
  draft: boolean
  library: ShotLibrary
}>()
const emit = defineEmits<{ changed: [] }>()

const db = useDb()
const run = useAction()
const { isAdmin } = useAccess()
const channelName = (id: string | null) => props.bundle.channels.find(channel => channel.id === id)?.name ?? 'the shoot'
const codeOf = (shot: Pick<BrollShot, 'body_template_id'>) => voOfShot(props.bundle.items, shot)?.code ?? 'VO'
const placeOf = (shot: BrollShot) => `${codeOf(shot)} ${shot.beat}${(shot.part ?? 1) > 1 ? `, part ${shot.part}` : ''}`

/** each VO with its beats (sections) filmed over b-roll and their shots, in order */
const vos = computed(() => groupShotList(props.bundle.items.filter(item => item.kind === 'body')).flatMap((group) => {
  const item = group.items[0]!
  if (!item.format) return []
  const under = brollBeats(item.format)
  const sections = allSections(parseBeats(item.script_snapshot))
    .filter(section => under.includes(section.beat))
    .map(section => ({
      key: `${section.beat}#${section.part}`,
      label: section.part > 1 ? `${section.beat}, part ${section.part}` : section.beat,
      shots: voBeatShots(props.bundle.broll, group.template_id, section.beat, section.part)
    }))
  return [{ code: group.code, title: item.title, sections }]
}))

/** the shot a filmed-together shot is filmed as: the group's first by VO, beat and order */
const leadOf = computed(() => {
  const leads = new Map<string, string>()
  for (const vo of vos.value) for (const section of vo.sections) for (const shot of section.shots) {
    if (shot.film_group && !leads.has(shot.film_group)) leads.set(shot.film_group, shot.id)
  }
  return leads
})
const isLead = (shot: BrollShot) => !shot.film_group || leadOf.value.get(shot.film_group) === shot.id
const leadPlace = (shot: BrollShot) => {
  const lead = props.bundle.broll.find(other => other.id === leadOf.value.get(shot.film_group ?? ''))
  return lead ? placeOf(lead) : null
}
const alsoUnder = (shot: BrollShot) => shot.film_group
  ? props.bundle.broll.filter(other => other.film_group === shot.film_group && other.id !== shot.id && other.body_template_id).map(placeOf)
  : []

/** shots to film: VO shots that aren't library clips, each filmed-together group once */
const toFilm = computed(() => props.bundle.broll.filter(shot => shot.body_template_id && !shot.from_library && shot.status !== 'skipped' && isLead(shot)).length)
/** older format-beat shots, and general ones, no VO took */
const strays = computed(() => props.bundle.broll.filter(shot => !shot.text_format_id && !shot.body_template_id))
const filmedOn = (shot: BrollShot) => brollChannelIds(props.bundle, shot)
const libraryClipOf = (shot: BrollShot) => props.library.tickedFor(shot)[0]?.clip ?? null

async function remove(shot: BrollShot) {
  await run(async () => {
    must(await db.from('broll_shots').delete().eq('id', shot.id))
    emit('changed')
  })
}
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-muted">
      {{ toFilm }} shot{{ toFilm === 1 ? '' : 's' }} to film, each on every channel with its VO.
    </p>

    <UAlert
      v-if="!vos.length"
      color="neutral"
      variant="subtle"
      icon="i-lucide-info"
      description="Add VOs in the VOs tab, and write the b-roll under each of their beats there."
    />

    <div v-for="vo in vos" :key="vo.code" class="overflow-hidden rounded-lg border border-default">
      <div class="flex items-baseline gap-2 bg-elevated/40 px-4 py-2">
        <span class="font-mono text-sm font-semibold text-highlighted">{{ vo.code }}</span>
        <span v-if="vo.title" class="truncate text-sm text-muted">{{ vo.title }}</span>
      </div>
      <div class="divide-y divide-default">
        <div v-for="section in vo.sections" :key="section.key" class="px-4 py-2">
          <p class="mb-1 text-xs font-semibold text-highlighted uppercase">
            {{ section.label }}
          </p>
          <ol class="space-y-1">
            <li v-for="(shot, index) in section.shots" :key="shot.id" class="flex flex-wrap items-center gap-2 text-sm">
              <span class="w-5 shrink-0 text-right text-xs text-dimmed tabular-nums">{{ index + 1 }}</span>
              <template v-if="shot.from_library">
                <UIcon name="i-lucide-library" class="size-4 shrink-0 text-primary" />
                <span class="min-w-40 flex-1 text-default">{{ libraryClipOf(shot)?.description || shot.description || 'Library clip' }}</span>
                <UBadge label="Library: not filmed" color="primary" variant="subtle" size="sm" />
              </template>
              <template v-else-if="!isLead(shot)">
                <span class="min-w-40 flex-1 text-muted">{{ shot.description || 'Untitled shot' }}</span>
                <UBadge :label="`Filmed as ${leadPlace(shot)}`" icon="i-lucide-link" color="neutral" variant="subtle" size="sm" />
              </template>
              <template v-else>
                <span class="min-w-40 flex-1" :class="shot.description ? 'text-default' : 'text-warning'">{{ shot.description || 'Not described yet' }}</span>
                <UBadge v-if="alsoUnder(shot).length" :label="`Also ${alsoUnder(shot).join(', ')}`" icon="i-lucide-link" color="secondary" variant="subtle" size="sm" />
                <UBadge v-if="shot.product_visible === false" label="No product" icon="i-lucide-eye-off" color="neutral" variant="subtle" size="sm" />
                <UBadge
                  v-if="props.bundle.channels.length > 1 && filmedOn(shot).length"
                  :label="filmedOn(shot).length >= props.bundle.channels.length ? 'All channels' : filmedOn(shot).map(channelName).join(', ')"
                  color="neutral"
                  variant="outline"
                  size="sm"
                />
              </template>
              <UBadge v-if="shot.status !== 'planned'" :label="shot.status" :color="ITEM_STATUS_COLORS[shot.status]" variant="subtle" size="sm" />
            </li>
          </ol>
          <p v-if="!section.shots.length" class="text-xs text-warning">
            No shots: the speaker shows for this beat.
          </p>
        </div>
        <p v-if="!vo.sections.length" class="px-4 py-2 text-xs text-dimmed">
          No beats filmed over b-roll.
        </p>
      </div>
    </div>

    <div v-if="strays.length" class="space-y-1 rounded-lg border border-warning/40 px-4 py-2">
      <p class="text-xs text-warning">
        Not under a VO: written before b-roll moved under the VOs, for a beat no VO here has. Remove them, or add a shot like it under a VO.
      </p>
      <div v-for="shot in strays" :key="shot.id" class="flex items-center gap-2 text-sm">
        <span class="flex-1 text-default">{{ shot.beat }}: {{ shot.description || 'Untitled shot' }}</span>
        <UButton v-if="props.draft && isAdmin" icon="i-lucide-x" size="xs" color="neutral" variant="ghost" aria-label="Remove shot" @click="remove(shot)" />
      </div>
    </div>
  </div>
</template>
