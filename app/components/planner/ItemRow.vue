<script setup lang="ts">
import type { BundleItem } from '#shared/utils/shootsheet'
import type { Beat, SlotContext } from '#shared/utils/slots'

// One thing to film or record: rendered script, per-person override editor, channel and location.
const props = defineProps<{
  item: BundleItem
  context: SlotContext
  /** shoot is a draft: structure can still change */
  draft: boolean
  /** per-person line under a shot-list item: shows the person, hides what's shared by everyone */
  personName?: string
}>()
const emit = defineEmits<{
  update: [patch: { channel_id?: string | null, location?: string | null, script_override?: string | Beat[] | null }]
  remove: []
}>()


const overridden = computed(() => props.item.script_override !== null && props.item.script_override !== undefined)
const source = computed(() => overridden.value ? props.item.script_override : props.item.script_snapshot)
const beats = computed(() => props.item.kind === 'body' ? parseBeats(source.value) : [])
const text = computed(() => typeof source.value === 'string' ? source.value : '')

const unfilled = computed(() => props.item.kind === 'body'
  ? renderBeats(beats.value, props.context).unfilled
  : renderScript(text.value, props.context).unfilled)

const compact = computed(() => !!props.personName)

// --- override editor -------------------------------------------------------
const editing = ref(false)
const draftText = ref('')
const draftBeats = ref<Beat[]>([])

function startEdit() {
  draftText.value = text.value
  draftBeats.value = beats.value.map(beat => ({ ...beat, ...(beat.parts ? { parts: beat.parts.map(part => ({ ...part })) } : {}) }))
  editing.value = true
}

function saveEdit() {
  emit('update', {
    script_override: props.item.kind === 'body'
      // every section's first wording as edited; other wordings kept as they are
      ? draftBeats.value.map(beat => ({
          ...beat,
          script: beat.script.trim(),
          ...(beat.parts?.length ? { parts: beat.parts.map(part => ({ ...part, script: part.script.trim() })) } : {})
        }))
      : draftText.value.trim()
  })
  editing.value = false
}

function resetOverride() {
  emit('update', { script_override: null })
  editing.value = false
}


const location = ref(props.item.location ?? '')
watch(() => props.item.location, value => location.value = value ?? '')
function saveLocation() {
  const value = location.value.trim() || null
  if (value !== props.item.location) emit('update', { location: value })
}
</script>

<template>
  <div class="flex items-start gap-3 px-3 py-2.5">
    <UBadge
      :label="props.personName ?? item.code"
      color="neutral"
      variant="subtle"
      class="mt-0.5 shrink-0"
      :class="compact ? 'w-32 justify-center truncate' : 'font-mono'"
    />

    <div class="min-w-0 flex-1 space-y-1.5">
      <template v-if="!editing">
        <p v-if="item.title" class="text-sm font-medium text-highlighted">
          {{ item.title }}
        </p>
        <template v-if="item.kind === 'body'">
          <template v-for="beat in beats" :key="beat.beat">
            <p v-for="section in beatSections(beat)" :key="section.part" class="text-sm text-highlighted">
              <span class="mr-1 text-xs font-medium text-muted uppercase">{{ beat.beat }}{{ section.part > 1 ? ` · ${section.part}` : '' }}</span>
              <ScriptPreview :text="section.script" :context="context" />
            </p>
          </template>
        </template>
        <p v-else class="text-sm text-highlighted">
          <ScriptPreview :text="text" :context="context" />
        </p>
        <p v-if="item.filming_notes && !compact" class="flex items-start gap-1 text-xs text-muted">
          <UIcon name="i-lucide-video" class="mt-0.5 shrink-0" />{{ item.filming_notes }}
        </p>
        <p v-if="item.caption && !compact" class="flex items-start gap-1 text-xs text-muted">
          <UIcon name="i-lucide-captions" class="mt-0.5 shrink-0" />
          <ScriptPreview :text="item.caption" :context="context" />
        </p>
      </template>

      <div v-else class="space-y-2">
        <template v-if="item.kind === 'body'">
          <template v-for="beat in draftBeats" :key="beat.beat">
            <UFormField :label="beat.parts?.length ? `${beat.beat}, part 1` : beat.beat" size="xs">
              <ScriptEditor v-model="beat.script" />
            </UFormField>
            <UFormField v-for="(part, at) in beat.parts ?? []" :key="at" :label="`${beat.beat}, part ${at + 2}`" size="xs">
              <ScriptEditor v-model="part.script" />
            </UFormField>
          </template>
        </template>
        <ScriptEditor v-else v-model="draftText" />

        <div class="flex flex-wrap gap-2">
          <UButton label="Save override" size="xs" @click="saveEdit" />
          <UButton label="Cancel" size="xs" color="neutral" variant="ghost" @click="editing = false" />
          <UButton
            v-if="overridden"
            label="Reset to template"
            icon="i-lucide-undo-2"
            size="xs"
            color="neutral"
            variant="ghost"
            @click="resetOverride"
          />
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <UBadge v-if="item.hook_type" :label="item.hook_type" color="neutral" variant="subtle" size="sm" />
        <UBadge v-if="item.format" :label="item.format.code" color="info" variant="subtle" size="sm" />
        <UBadge v-if="item.cta_mode" :label="item.cta_mode" color="info" variant="subtle" size="sm" />
        <UBadge v-if="overridden" label="override" color="secondary" variant="subtle" size="sm" />
        <UBadge v-if="item.status !== 'planned'" :label="item.status" :color="ITEM_STATUS_COLORS[item.status]" variant="subtle" size="sm" />
        <UBadge
          v-if="unfilled.length"
          :label="`unfilled: ${unfilled.join(', ')}`"
          color="error"
          variant="subtle"
          size="sm"
          icon="i-lucide-circle-alert"
        />
        <UInput
          v-if="!compact"
          v-model="location"
          size="xs"
          variant="ghost"
          icon="i-lucide-map-pin"
          placeholder="Location"
          class="w-36"
          @blur="saveLocation"
          @keydown.enter="saveLocation"
        />
      </div>
    </div>

    <div class="flex shrink-0 items-center gap-1">
      <UButton
        v-if="!editing"
        icon="i-lucide-pencil"
        size="xs"
        color="neutral"
        variant="ghost"
        aria-label="Edit script for this person"
        @click="startEdit"
      />
      <UButton
        v-if="draft && !compact"
        icon="i-lucide-x"
        size="xs"
        color="neutral"
        variant="ghost"
        aria-label="Remove from shoot"
        @click="emit('remove')"
      />
    </div>
  </div>
</template>
