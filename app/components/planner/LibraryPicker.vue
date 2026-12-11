<script setup lang="ts">
import type { ShotLibrary } from '~/composables/useShotLibrary'

// Library clips that fit a shot, to tick instead of filming it again (useShotLibrary).
const props = defineProps<{
  library: ShotLibrary
  /** library clips can be ticked until the shoot goes to editing (Klip is given them then) */
  libraryOpen: boolean
}>()
const { channels } = useRefData()
const picking = computed(() => props.library.picking.value)
const open = computed({ get: () => !!picking.value, set: (value: boolean) => { if (!value) props.library.picking.value = null } })
const channelNameOf = (id: string | null) => channels.value.find(entry => entry.id === id)?.name ?? null
</script>

<template>
  <UModal v-model:open="open" :title="picking ? `From the library: ${picking.description || 'this shot'}` : 'From the library'" description="Clips earlier shoots filmed that fit this shot, best first. Each one ticked fills it on the channel that filmed it (or every channel, for one marked for any channel), so those channels don't film it again." :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <ul v-if="picking" class="divide-y divide-default">
        <li v-for="match in props.library.matchesFor(picking)" :key="match.clip.id" class="flex items-start gap-3 py-2">
          <UCheckbox
            :model-value="props.library.isTicked(picking, match.clip.id)"
            :disabled="!props.libraryOpen"
            :aria-label="`Use ${match.clip.description || 'this clip'}`"
            class="mt-0.5"
            @update:model-value="props.library.setTicked(picking!, match.clip.id, !!$event)"
          />
          <div class="min-w-0 flex-1 space-y-1">
            <p class="text-sm text-highlighted">
              {{ match.clip.description || 'No description' }}
            </p>
            <div class="flex flex-wrap items-center gap-1.5">
              <UBadge v-if="match.sameSection" label="Same beat" color="primary" variant="subtle" size="sm" />
              <UBadge v-else-if="match.likeness >= 0.34" label="Similar" color="primary" variant="subtle" size="sm" />
              <UBadge :label="match.clip.product_id ? 'This product' : 'General'" color="neutral" variant="subtle" size="sm" />
              <UBadge :label="match.clip.any_channel ? 'Any channel' : channelNameOf(match.clip.channel_id) ?? 'Its channel'" color="neutral" variant="outline" size="sm" />
              <span class="text-xs text-muted">{{ match.clip.sections.join(', ') }}<template v-if="match.clip.duration"> · {{ Math.round(Number(match.clip.duration) * 10) / 10 }}s</template></span>
            </div>
          </div>
          <UButton icon="i-lucide-play" size="xs" color="neutral" variant="ghost" aria-label="View in Dropbox" :loading="props.library.viewing.value === match.clip.id" @click="props.library.viewClip(match.clip)" />
        </li>
      </ul>
      <p v-if="picking && !props.library.matchesFor(picking).length" class="text-sm text-muted">
        Nothing in the library fits this shot.
      </p>
      <p v-if="!props.libraryOpen" class="mt-3 text-xs text-muted">
        The shoot has gone to editing, so its library clips are set.
      </p>
    </template>
  </UModal>
</template>
