<script setup lang="ts">
import type { Row } from '#shared/types/models'

// Fixing a library clip's tags (spec "B-roll libraries"): its channels and description, which later
// shoots match it on (libraryMatches), so a vague description hides it. Clips have no beats (Joe,
// 2026-12-12): a shoot puts one under whatever beat it suits. Opened from Library → B-roll and from
// a shot's library picker in the planner. Set `clip` to open it; `saved` gives the changed fields.
type Clip = Row<'broll_library'>
const clip = defineModel<Clip | null>('clip', { default: null })
export type ClipPatch = Pick<Clip, 'description' | 'channel_ids'>
const emit = defineEmits<{ saved: [patch: ClipPatch] }>()

const db = useDb()
const run = useAction()
const toast = useToast()
const { channelOptions } = useRefData()

// channel_ids: the organisation's channels it may be used on; none for every channel (hands only, a neutral shot)
const draft = reactive({ description: '', channel_ids: [] as string[] })
watch(clip, (row) => {
  if (row) Object.assign(draft, { description: row.description, channel_ids: [...row.channel_ids] })
}, { immediate: true })

const saving = ref(false)
async function save() {
  const row = clip.value
  if (!row) return
  const description = draft.description.trim()
  if (!description) {
    toast.add({ title: 'Describe the clip', description: 'Later shoots match clips on their description.', color: 'warning' })
    return
  }
  // the channel that filmed it (channel_id, its folder) stays as it is
  const patch: ClipPatch = { description, channel_ids: draft.channel_ids }
  saving.value = true
  const ok = await run(async () => {
    must(await db.from('broll_library').update(patch).eq('id', row.id))
  })
  saving.value = false
  if (ok) {
    emit('saved', patch)
    clip.value = null
  }
}
</script>

<template>
  <UModal
    :open="!!clip"
    title="Edit clip tags"
    description="Later shoots find a clip by these: the channels it's for and its description."
    @update:open="!$event && (clip = null)"
  >
    <template #body>
      <div class="space-y-4">
        <UFormField label="Channels" help="The channels whose videos may use it. Leave it empty for every channel, only when nothing gives it away: hands only, a neutral shot.">
          <USelectMenu v-model="draft.channel_ids" :items="channelOptions" value-key="value" multiple placeholder="Every channel" class="w-full" />
        </UFormField>
        <UFormField label="Description" required>
          <UTextarea v-model="draft.description" :rows="2" autoresize class="w-full" placeholder="What the clip shows, e.g. pouring the powder into a glass of water" />
        </UFormField>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton label="Cancel" color="neutral" variant="ghost" @click="clip = null" />
        <UButton label="Save" :loading="saving" @click="save" />
      </div>
    </template>
  </UModal>
</template>
