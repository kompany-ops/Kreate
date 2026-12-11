<script setup lang="ts">
import type { Row } from '#shared/types/models'

// Fixing a library clip's tags (spec "B-roll libraries"): its channel, description, beats (sections: a format
// beat's slug, or "general" for product shots) and features, which later shoots match it on
// (libraryMatches), so a vague or wrong tag hides it. Opened from Library → B-roll and from a shot's
// library picker in the planner. Set `clip` to open it; `saved` gives the changed fields.
type Clip = Row<'broll_library'>
const clip = defineModel<Clip | null>('clip', { default: null })
const props = defineProps<{
  /** beats already used in the library, offered with the formats' beats */
  knownSections?: string[]
}>()
export type ClipPatch = Pick<Clip, 'description' | 'sections' | 'feature_ids' | 'channel_id' | 'any_channel'>
const emit = defineEmits<{ saved: [patch: ClipPatch] }>()

const db = useDb()
const run = useAction()
const toast = useToast()
const { formats, featureOptions, channelOptions } = useRefData()

// channel: one of the organisation's channels (it's only used there), or 'any' (hands only, a neutral shot)
const draft = reactive({ description: '', sections: [] as string[], feature_ids: [] as string[], channel: 'any' })
watch(clip, (row) => {
  if (row) Object.assign(draft, { description: row.description, sections: [...row.sections], feature_ids: [...row.feature_ids], channel: row.any_channel || !row.channel_id ? 'any' : row.channel_id })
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
const channelItems = computed(() => [{ label: 'Any channel (hands only, a neutral shot)', value: 'any' }, ...channelOptions.value])
// features belong to a product: a general clip has none (it plays under generic shots only)
const features = computed(() => clip.value?.product_id ? featureOptions(clip.value.product_id) : [])

const saving = ref(false)
async function save() {
  const row = clip.value
  if (!row) return
  const description = draft.description.trim()
  if (!description) {
    toast.add({ title: 'Describe the clip', description: 'Later shoots match clips on their description.', color: 'warning' })
    return
  }
  // any channel keeps who filmed it; a channel makes it that channel's only
  const channel = draft.channel === 'any' ? { any_channel: true, channel_id: row.channel_id } : { any_channel: false, channel_id: draft.channel }
  const patch: ClipPatch = { description, sections: draft.sections, feature_ids: row.product_id ? draft.feature_ids : [], ...channel }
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
    description="Later shoots find a clip by these: the channel it's for, its description, the beats it suits and the features it shows."
    @update:open="!$event && (clip = null)"
  >
    <template #body>
      <div class="space-y-4">
        <UFormField label="Channel" help="The channel whose videos may use it. Any channel only when nothing gives it away: hands only, a neutral shot.">
          <USelectMenu v-model="draft.channel" :items="channelItems" value-key="value" class="w-full" />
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
        <UFormField v-if="clip?.product_id" label="Features" help="None: a generic clip, usable under any of the product's VOs. With features: only shots for one of them, or generic ones.">
          <USelectMenu v-model="draft.feature_ids" :items="features" value-key="value" multiple placeholder="Generic (no feature)" class="w-full" />
        </UFormField>
        <p v-else class="text-sm text-muted">
          A general clip has no product, so it has no features: it goes under generic shots for any product.
        </p>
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
