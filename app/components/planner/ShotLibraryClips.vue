<script setup lang="ts">
import type { Row } from '#shared/types/models'
import type { ShotLibrary } from '~/composables/useShotLibrary'

// The library clips added to a shot (from the picker), listed under it in the shoot's b-roll: each
// fills the shot on the channel that filmed it (or every channel, for one marked for any channel).
// They can be viewed and, until the shoot goes to editing, taken off.
const props = defineProps<{
  shot: Row<'broll_shots'>
  library: ShotLibrary
  /** clips can be taken off until the shoot goes to editing */
  libraryOpen: boolean
}>()
const { channels } = useRefData()
const channelNameOf = (id: string | null) => channels.value.find(entry => entry.id === id)?.name ?? null
const ticks = computed(() => props.library.tickedFor(props.shot))
const seconds = (value: number | null) => value === null ? null : `${Math.round(Number(value) * 10) / 10}s`
</script>

<template>
  <ul v-if="ticks.length" class="ml-1 space-y-1 border-l-2 border-primary/30 pl-3">
    <li v-for="tick in ticks" :key="tick.id" class="flex items-center gap-2 text-xs">
      <UIcon name="i-lucide-library" class="size-3.5 shrink-0 text-primary" />
      <span class="min-w-0 flex-1 truncate text-default" :title="tick.clip.description">{{ tick.clip.description || 'Library clip' }}</span>
      <span class="shrink-0 text-muted">
        {{ tick.clip.any_channel ? 'Any channel' : channelNameOf(tick.clip.channel_id) ?? 'Its channel' }}<template v-if="seconds(tick.clip.duration)"> · {{ seconds(tick.clip.duration) }}</template>
      </span>
      <UButton icon="i-lucide-play" size="xs" color="neutral" variant="ghost" aria-label="View in Dropbox" :loading="props.library.viewing.value === tick.clip.id" @click="props.library.viewClip(tick.clip)" />
      <UButton
        v-if="props.libraryOpen"
        icon="i-lucide-x"
        size="xs"
        color="neutral"
        variant="ghost"
        aria-label="Take this library clip off the shot"
        title="Take it off the shot (it stays in the library)"
        @click="props.library.setTicked(props.shot, tick.clip.id, false)"
      />
    </li>
  </ul>
</template>
