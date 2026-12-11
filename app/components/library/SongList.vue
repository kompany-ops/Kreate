<script setup lang="ts">
import type { Row } from '#shared/types/models'
import { trackLength } from '#shared/utils/textVideos'

// The songs picked for a text video format, in order, under the song picker: each can be played
// in place to review it (one at a time, streamed from Dropbox) and taken off.
const props = defineProps<{
  /** the picked songs' ids, in order */
  ids: string[]
  tracks: Map<string, Row<'music_tracks'>>
  /** songs can be taken off */
  removable?: boolean
}>()
const emit = defineEmits<{ remove: [id: string] }>()

const picked = computed(() => props.ids.map(id => props.tracks.get(id)).filter((track): track is Row<'music_tracks'> => !!track))
const { playing, loading, toggle, stop } = useSongPlayer()
function remove(id: string) {
  if (playing.value === id) stop()
  emit('remove', id)
}
// stop when a song comes off the list (useSongPlayer stops when the list goes away)
watch(() => props.ids, (ids) => {
  if (playing.value && !ids.includes(playing.value)) stop()
})
</script>

<template>
  <ol v-if="picked.length" class="divide-y divide-default rounded-md border border-default">
    <li v-for="(track, index) in picked" :key="track.id" class="flex items-center gap-2 px-2 py-1.5 text-sm">
      <UButton
        :icon="playing === track.id ? 'i-lucide-pause' : 'i-lucide-play'"
        :loading="loading === track.id"
        size="xs"
        :color="playing === track.id ? 'primary' : 'neutral'"
        variant="soft"
        :aria-label="playing === track.id ? `Pause ${track.title}` : `Play ${track.title}`"
        @click="toggle(track)"
      />
      <span class="w-4 shrink-0 text-xs text-dimmed tabular-nums">{{ index + 1 }}.</span>
      <span class="min-w-0 flex-1 truncate">
        <span class="text-highlighted">{{ track.title }}</span>
        <span v-if="track.artist" class="text-muted"> · {{ track.artist }}</span>
      </span>
      <UBadge v-if="track.archived" label="Archived" color="neutral" variant="subtle" size="sm" />
      <span class="shrink-0 text-xs text-muted tabular-nums">{{ trackLength(Number(track.duration)) }}</span>
      <UButton
        v-if="props.removable"
        icon="i-lucide-x"
        size="xs"
        color="neutral"
        variant="ghost"
        :aria-label="`Take ${track.title} off`"
        @click="remove(track.id)"
      />
    </li>
  </ol>
</template>
