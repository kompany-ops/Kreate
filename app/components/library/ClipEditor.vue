<script setup lang="ts">
import type { Row } from '#shared/types/models'

// Fixing a library clip's tags (spec "B-roll libraries"): its channels, description and beats (sections: a format
// beat's slug, or "general" for product shots), which later shoots match it on
// (libraryMatches), so a vague or wrong tag hides it. Opened from Library → B-roll and from a shot's
// library picker in the planner. Set `clip` to open it; `saved` gives the changed fields.
type Clip = Row<'broll_library'>
const clip = defineModel<Clip | null>('clip', { default: null })
const props = defineProps<{
  /** beats already used in the library, offered with the formats' beats */
  knownSections?: string[]
}>()
export type ClipPatch = Pick<Clip, 'description' | 'sections' | 'channel_ids'>
const emit = defineEmits<{ saved: [patch: ClipPatch] }>()

const db = useDb()
const run = useAction()
const toast = useToast()
const { formats, channelOptions } = useRefData()

// channel_ids: the organisation's channels it may be used on; none for every channel (hands only, a neutral shot)
const draft = reactive({ description: '', sections: [] as string[], channel_ids: [] as string[] })
watch(clip, (row) => {
  if (row) Object.assign(draft, { description: row.description, sections: [...row.sections], channel_ids: [...row.channel_ids] })
}, { immediate: true })

const sectionOptions = computed(() => [...new Set([
  'general',
  ...formats.value.flatMap(format => format.beats.map(beat => slugify(beat))),
  ...(props.knownSections ?? []),
  ...draft.sections
].filter(Boolean))].sort((a, b) => a.localeCompare(b)))
function setSections(value: string[]) {
  draft.sections = [...new Set(value.map(entry => slugify(entry)).filter(Boolean))]
}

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
  const patch: ClipPatch = { description, sections: draft.sections, channel_ids: draft.channel_ids }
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
    description="Later shoots find a clip by these: the channels it's for, its description and the beats it suits."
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
        <UFormField label="Beats" help="The format beats it suits (problem, solution…), or general for product shots. Type to add one.">
          <UInputMenu
            :model-value="draft.sections"
            :items="sectionOptions"
            multiple
            create-item
            placeholder="Add beats…"
            class="w-full"
            @update:model-value="setSections"
            @create="setSections([...draft.sections, $event])"
          />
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
