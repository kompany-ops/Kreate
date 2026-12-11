<script setup lang="ts">
import type { ClipPatch } from '~/components/library/ClipEditor.vue'
import type { Row } from '#shared/types/models'
import type { ShotLibrary } from '~/composables/useShotLibrary'

// Library clips that fit a shot, best first, to tick instead of filming it again (useShotLibrary).
// A search (description and beats) and filters (library, channel, same beat, ticked) narrow a long
// list; they reset each time the picker opens for another shot. The team can fix a clip's tags here
// (Edit), as in Library → B-roll. Ticking only chooses: the choice is added to the shot (and what was
// unticked taken off) with the footer's button, and the shot lists its library clips in its section.
const props = defineProps<{
  library: ShotLibrary
  /** library clips can be ticked until the shoot goes to editing (Klip is given them then) */
  libraryOpen: boolean
}>()
const { channels } = useRefData()
const { isAdmin } = useAccess()
const editing = ref<Row<'broll_library'> | null>(null)
function edited(patch: ClipPatch) {
  if (editing.value) props.library.updateClip(editing.value.id, patch)
}
const picking = computed(() => props.library.picking.value)
/** choosing clips to add as shots of their own under a beat (the B-roll tab), not for one shot */
const asShots = computed(() => props.library.adding.value)
/** a clip that would play twice in one video can't be added (another format, or another feature's shots, are fine) */
const taken = (id: string) => !!picking.value && !props.library.canAdd(id, picking.value) && !onShot.value.has(id)
const open = computed({ get: () => !!picking.value, set: (value: boolean) => { if (!value) props.library.picking.value = null } })
const channelNameOf = (id: string | null) => channels.value.find(entry => entry.id === id)?.name ?? null

// --- search and filters ------------------------------------------------------------------------
const search = ref('')
const source = ref<'all' | 'product' | 'general'>('all')
const channel = ref('all')
const sameBeat = ref(false)
const tickedOnly = ref(false)
// the clips chosen for the shot: what it has now, changed here, saved with "Add to the shot"
const chosen = ref(new Set<string>())
watch(() => picking.value?.id, () => {
  chosen.value = new Set(picking.value ? props.library.tickedFor(picking.value).map(tick => tick.clip.id) : [])
  search.value = ''
  source.value = 'all'
  channel.value = 'all'
  sameBeat.value = false
  tickedOnly.value = false
})

const matches = computed(() => picking.value ? props.library.matchesFor(picking.value) : [])
const sourceItems = [
  { label: 'Every library', value: 'all' },
  { label: 'This product', value: 'product' },
  { label: 'General', value: 'general' }
]
const channelItems = computed(() => {
  const ids = [...new Set(matches.value.filter(match => !match.clip.any_channel).map(match => match.clip.channel_id).filter((id): id is string => !!id))]
  return [
    { label: 'Every channel', value: 'all' },
    ...(matches.value.some(match => match.clip.any_channel) ? [{ label: 'Any channel', value: 'any' }] : []),
    ...ids.map(id => ({ label: channelNameOf(id) ?? 'A channel', value: id }))
  ]
})
const words = computed(() => search.value.toLowerCase().split(/\s+/).filter(Boolean))
const visible = computed(() => matches.value.filter((match) => {
  const clip = match.clip
  if (source.value === 'product' && !clip.product_id) return false
  if (source.value === 'general' && clip.product_id) return false
  if (channel.value === 'any' && !clip.any_channel) return false
  if (channel.value !== 'all' && channel.value !== 'any' && (clip.any_channel || clip.channel_id !== channel.value)) return false
  if (sameBeat.value && !match.sameSection) return false
  if (tickedOnly.value && !chosen.value.has(clip.id)) return false
  const text = `${clip.description} ${clip.sections.join(' ')}`.toLowerCase()
  return words.value.every(word => text.includes(word))
}))
// a page at a time, as Library → B-roll lists them
const page = ref(1)
const pageSize = 25
const pageMatches = computed(() => visible.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch([search, source, channel, sameBeat, tickedOnly, () => picking.value?.id], () => { page.value = 1 })
const filtered = computed(() => !!words.value.length || source.value !== 'all' || channel.value !== 'all' || sameBeat.value || tickedOnly.value)
function choose(id: string, on: boolean) {
  const next = new Set(chosen.value)
  if (on) next.add(id)
  else next.delete(id)
  chosen.value = next
}
const onShot = computed(() => new Set(picking.value && !asShots.value ? props.library.tickedFor(picking.value).map(tick => tick.clip.id) : []))
const adding = computed(() => [...chosen.value].filter(id => !onShot.value.has(id)).length)
const removing = computed(() => [...onShot.value].filter(id => !chosen.value.has(id)).length)
const saveLabel = computed(() => asShots.value
  ? `Add ${adding.value || ''} as shot${adding.value === 1 ? '' : 's'}`.replace('  ', ' ')
  : adding.value && !removing.value
  ? `Add ${adding.value} clip${adding.value === 1 ? '' : 's'} to the shot`
  : removing.value && !adding.value ? `Take ${removing.value} off the shot` : 'Save')
const saving = ref(false)
async function save() {
  const shot = picking.value
  if (!shot) return
  saving.value = true
  const done = asShots.value
    ? await props.library.addShots(shot, [...chosen.value])
    : await props.library.setTicks(shot, [...chosen.value])
  saving.value = false
  if (done) props.library.picking.value = null
}
function clearFilters() {
  search.value = ''
  source.value = 'all'
  channel.value = 'all'
  sameBeat.value = false
  tickedOnly.value = false
}
</script>

<template>
  <UModal v-model:open="open" :title="'From the library'" :description="asShots ? `New shots under ${picking?.beat}` : picking?.description || 'This shot'" :ui="{ content: 'sm:max-w-2xl', title: 'truncate', description: 'line-clamp-2' }">
    <template #body>
      <p class="mb-3 text-xs text-muted">
        <template v-if="asShots">
          Clips earlier shoots filmed that fit this beat, best first. Choose the ones to use, then add them: each becomes a shot of its own on the list, used on the channel that filmed it (or every channel, for one marked for any channel), and nobody films it.
        </template>
        <template v-else>
          Clips earlier shoots filmed that fit this shot, best first. Choose the ones to use, then add them: each fills the shot on the channel that filmed it (or every channel, for one marked for any channel), so they don't film it again.
        </template>
      </p>
      <div v-if="picking && matches.length" class="mb-3 space-y-2">
        <UInput v-model="search" icon="i-lucide-search" placeholder="Search descriptions and beats" class="w-full" autofocus />
        <div class="flex flex-wrap items-center gap-2">
          <USelect v-model="source" :items="sourceItems" size="sm" class="w-40" aria-label="Library" />
          <USelect v-if="channelItems.length > 2" v-model="channel" :items="channelItems" size="sm" class="w-40" aria-label="Channel" />
          <USwitch v-model="sameBeat" label="Same beat" size="sm" />
          <USwitch v-model="tickedOnly" label="Chosen" size="sm" />
          <span class="ml-auto text-xs text-muted">
            {{ visible.length === matches.length ? `${matches.length} clip${matches.length === 1 ? '' : 's'}` : `${visible.length} of ${matches.length}` }}
          </span>
        </div>
      </div>

      <ul v-if="picking" class="divide-y divide-default">
        <li v-for="match in pageMatches" :key="match.clip.id" class="flex items-start gap-3 py-2">
          <UCheckbox
            :model-value="chosen.has(match.clip.id) || taken(match.clip.id)"
            :disabled="!props.libraryOpen || taken(match.clip.id)"
            :aria-label="`Choose ${match.clip.description || 'this clip'}`"
            class="mt-0.5"
            @update:model-value="choose(match.clip.id, !!$event)"
          />
          <div class="min-w-0 flex-1 space-y-1">
            <p class="text-sm text-highlighted">
              {{ match.clip.description || 'No description' }}
            </p>
            <div class="flex flex-wrap items-center gap-1.5">
              <UBadge v-if="taken(match.clip.id)" label="In these videos already" icon="i-lucide-check" color="success" variant="subtle" size="sm" />
              <UBadge v-if="match.sameSection" label="Same beat" color="primary" variant="subtle" size="sm" />
              <UBadge v-else-if="match.likeness >= 0.34" label="Similar" color="primary" variant="subtle" size="sm" />
              <UBadge :label="match.clip.product_id ? 'This product' : 'General'" color="neutral" variant="subtle" size="sm" />
              <UBadge :label="match.clip.any_channel ? 'Any channel' : channelNameOf(match.clip.channel_id) ?? 'Its channel'" color="neutral" variant="outline" size="sm" />
              <span class="text-xs text-muted">{{ match.clip.sections.join(', ') }}<template v-if="match.clip.duration"> · {{ Math.round(Number(match.clip.duration) * 10) / 10 }}s</template></span>
            </div>
          </div>
          <UButton v-if="isAdmin" icon="i-lucide-tag" size="xs" color="neutral" variant="ghost" aria-label="Edit this clip's tags" title="Fix its description, beats and features" @click="editing = match.clip" />
          <UButton icon="i-lucide-play" size="xs" color="neutral" variant="ghost" aria-label="View in Dropbox" :loading="props.library.viewing.value === match.clip.id" @click="props.library.viewClip(match.clip)" />
        </li>
      </ul>
      <ListPager v-if="picking" v-model:page="page" :total="visible.length" :page-size="pageSize" class="mt-2" />
      <p v-if="picking && !matches.length" class="text-sm text-muted">
        Nothing in the library fits this shot.
      </p>
      <p v-else-if="picking && !visible.length" class="text-sm text-muted">
        Nothing matches.
        <UButton v-if="filtered" label="Clear the search and filters" size="xs" color="neutral" variant="link" @click="clearFilters" />
      </p>
      <p v-if="!props.libraryOpen" class="mt-3 text-xs text-muted">
        The shoot has gone to editing, so its library clips are set.
      </p>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap items-center justify-between gap-2">
        <span class="text-xs text-muted">{{ chosen.size }} chosen</span>
        <div class="flex gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="open = false" />
          <UButton :label="saveLabel" icon="i-lucide-library" :loading="saving" :disabled="!props.libraryOpen || (!adding && !removing)" @click="save" />
        </div>
      </div>
    </template>
  </UModal>
  <LibraryClipEditor v-model:clip="editing" :known-sections="props.library.knownSections.value" @saved="edited" />
</template>
