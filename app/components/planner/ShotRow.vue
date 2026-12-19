<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { BundleItem, ShotGroup } from '#shared/utils/shootsheet'
import type { Beat } from '#shared/utils/slots'
import type { ShotLibrary } from '~/composables/useShotLibrary'

// One entry on the shared shot list: a hook, VO or CTA that everyone on the shoot films.
// Code, channel and location are shared; each person can still have their own reworded
// version (per-person override) and their own filmed/skipped status. "Edit for everyone"
// rewrites the shoot's own copy of the line (every person's snapshot): this shoot only, never
// the library, and own versions stay on top of it. "Permanently" (hooks and CTAs) edits the
// Library template itself, for later shoots, and updates this shoot's copy to match. A VO's
// "The VO" opens it in the VO editor (it's written in the shoot). A hook or CTA can have more
// wordings on a draft (for everyone, each filmed as its own take: H01-2…), as a VO's beats can.
const props = defineProps<{
  group: ShotGroup
  bundle: LoadedShoot
  draft: boolean
  productId: string
  /** a VO's b-roll, written under it (when something on the shoot plays b-roll) */
  broll?: { library: ShotLibrary, locked: boolean, libraryOpen: boolean } | null
}>()
const emit = defineEmits<{
  updateGroup: [patch: { channel_id?: string | null, location?: string | null, script_snapshot?: string | Beat[], alternates?: string[] }]
  remove: []
  updateItem: [item: BundleItem, patch: { channel_id?: string | null, location?: string | null, script_override?: string | Beat[] | null, script_snapshot?: string | Beat[] }]
  editVo: []
  /** its b-roll changed */
  changed: []
}>()

const primary = computed(() => props.group.items[0]!)
const { canEditVo } = useMe()
// one line for every channel it's filmed for: a channel slot reads "my Vizsla / our two dogs", and on
// a planned shoot (channel values already filled in) the channels' versions are merged the same way
const context = computed(() => groupSlotContext(props.bundle, props.group.items.map(item => item.channel_id)))
const beats = computed(() => {
  if (primary.value.kind !== 'body') return []
  const versions = props.group.items.map(item => parseBeats(item.script_snapshot))
  // the first beat's text merged across channels, and each further section's the same way; the
  // rest (other wordings) as the first channel has it, so editing the lines keeps it
  return versions[0]!.map((beat, index): Beat => ({
    ...beat,
    script: mergeVariants(versions.map(version => version[index]?.script ?? '')),
    ...(beat.parts?.length ? { parts: beat.parts.map((part, at) => ({ ...part, script: mergeVariants(versions.map(version => version[index]?.parts?.[at]?.script ?? '')) })) } : {})
  }))
})
const text = computed(() => mergeVariants(props.group.items.map(item => typeof item.script_snapshot === 'string' ? item.script_snapshot : '')))
/** a hook or CTA's other wordings, for everyone (wording 2, 3…) */
const alternates = computed(() => primary.value.kind === 'body' ? [] : primary.value.alternates ?? [])
const MAX_WORDINGS = MAX_ALTERNATES + 1
/** a VO's lines to show: every wording of each beat (alternates are their own takes), with hook types */
const wordingLines = computed(() => {
  if (primary.value.kind !== 'body') return []
  const versions = props.group.items.map(item => parseBeats(item.script_snapshot))
  return versions[0]!.flatMap((beat, index) => beatSections(beat).flatMap(section => beatWordings(section).map(wording => ({
    key: takeKey(beat.beat, wording.option, section.part),
    label: takeLabel(takeKey(beat.beat, wording.option, section.part)),
    hook_type: wording.hook_type,
    script: mergeVariants(versions.map((version) => {
      const same = version[index] ? beatSection(version[index]!, section.part) : undefined
      return same ? beatWordings(same)[wording.option - 1]?.script ?? '' : ''
    }))
  }))))
})

/** VOs: the codes of the hooks / CTAs it only goes with (null = any) */
const linkedHooks = computed(() => primary.value.kind === 'body' ? linkedCodes(props.bundle, primary.value, 'hook') : null)
const linkedCtas = computed(() => primary.value.kind === 'body' ? linkedCodes(props.bundle, primary.value, 'cta') : null)

const personName = (id: string) => props.bundle.people.find(person => person.id === id)?.name ?? 'Unknown'
/** a VO's writer */
const writer = computed(() => primary.value.writer_id ? personName(primary.value.writer_id) : null)
/** everyone who reads a VO: the people on its channel (or on each of its writer's) */
const performers = computed(() => primary.value.writer_id ? [...new Set(props.group.items.map(item => item.person_id))].map(personName) : [])
const overrides = computed(() => props.group.items.filter(item => item.script_override !== null && item.script_override !== undefined).length)
const done = computed(() => props.group.items.filter(item => item.status !== 'planned').length)
const unfilled = computed(() => {
  const slots = new Set<string>()
  for (const item of props.group.items) for (const slot of resolveItemScript(props.bundle, item).unfilled) slots.add(slot)
  return [...slots]
})

const channelName = (id: string | null) => props.bundle.channels.find(channel => channel.id === id)?.name ?? 'no channel'

const expanded = ref(false)

const location = ref(primary.value.location ?? '')
watch(() => primary.value.location, value => location.value = value ?? '')
function saveLocation() {
  const value = location.value.trim() || null
  if (value !== primary.value.location) emit('updateGroup', { location: value })
}

// --- edit for everyone (this shoot only) -----------------------------------------
const editingAll = ref(false)
const allText = ref('')
const allBeats = ref<Beat[]>([])
const allAlternates = ref<string[]>([])

function startEditAll(addWording = false) {
  allText.value = text.value
  allBeats.value = beats.value.map(beat => ({ ...beat, ...(beat.parts ? { parts: beat.parts.map(part => ({ ...part })) } : {}) }))
  allAlternates.value = [...alternates.value, ...(addWording ? [''] : [])]
  editingLibrary.value = false
  editingAll.value = true
}

const canSaveAll = computed(() => primary.value.kind === 'body'
  ? allBeats.value.every(beat => beatSections(beat).every(section => section.script.trim()))
  : !!allText.value.trim())

function saveAll() {
  if (primary.value.kind === 'body') {
    // every section's first wording as edited; other wordings kept as they are
    emit('updateGroup', { script_snapshot: allBeats.value.map(beat => ({
      ...beat,
      script: beat.script.trim(),
      ...(beat.parts?.length ? { parts: beat.parts.map(part => ({ ...part, script: part.script.trim() })) } : {})
    })) })
  } else {
    const line = allText.value.trim()
    // wordings are frozen once planned; empty and repeated ones are dropped
    const others = [...new Set(allAlternates.value.map(wording => wording.trim()).filter(wording => wording && wording !== line))]
    emit('updateGroup', { script_snapshot: line, ...(props.draft ? { alternates: others } : {}) })
  }
  editingAll.value = false
}

// --- permanently: the Library template (hooks and CTAs) ------------------------
const db = useDb()
const run = useAction()
const editingLibrary = ref(false)
const libraryText = ref('')
const loadingLibrary = ref(false)
const libraryTable = computed(() => primary.value.kind === 'hook' ? 'hook_templates' as const : 'cta_templates' as const)

async function startEditLibrary() {
  loadingLibrary.value = true
  await run(async () => {
    if (libraryTable.value === 'hook_templates') {
      const row = mustOne(await db.from('hook_templates').select('script').eq('id', primary.value.template_id).single())
      libraryText.value = row.script
    } else {
      const row = mustOne(await db.from('cta_templates').select('script').eq('id', primary.value.template_id).single())
      libraryText.value = row.script
    }
    editingAll.value = false
    editingLibrary.value = true
  })
  loadingLibrary.value = false
}

const canSaveLibrary = computed(() => !!libraryText.value.trim())

const savingLibrary = ref(false)
async function saveLibrary() {
  const script = libraryText.value.trim()
  savingLibrary.value = true
  const ok = await run(async () => {
    must(await db.from(libraryTable.value).update({ script }).eq('id', primary.value.template_id))
  }, 'Saved to the Library')
  savingLibrary.value = false
  if (!ok) return
  // this shoot follows: a draft keeps the slots, a planned shoot's copy is frozen with them filled
  if (props.draft) emit('updateGroup', { script_snapshot: script })
  else for (const item of props.group.items) emit('updateItem', item, { script_snapshot: renderScript(script, itemSlotContext(props.bundle, item.channel_id)).text })
  editingLibrary.value = false
}

// --- a hook or CTA written in this shoot: keep it for the product ----------------
const savingToProduct = ref(false)
async function saveToProduct() {
  // on a draft, the shoot's copy is the latest wording (slots unfilled); a planned shoot's copy is
  // frozen with slots filled in, so the line keeps the wording it was written with
  const script = props.draft && typeof primary.value.script_snapshot === 'string' ? primary.value.script_snapshot : null
  savingToProduct.value = true
  const ok = await run(async () => {
    must(await db.from(libraryTable.value)
      .update({ shoot_id: null, product_id: props.productId, ...(script ? { script } : {}) })
      .eq('id', primary.value.template_id))
    for (const item of props.group.items) item.home = 'product'
  }, `Saved to ${props.bundle.product.name}: it's in the Library for its later shoots`)
  savingToProduct.value = false
  return ok
}

/**
 * Hooks and CTAs: one Edit menu to change the line for everyone here, permanently in the Library,
 * or per person. (A VO's Edit button opens the VO editor instead: it's its writer's.)
 */
const editItems = computed<DropdownMenuItem[]>(() => [
  ...(primary.value.home === 'shoot'
    ? [{ label: `Save to ${props.bundle.product.name}`, description: 'Keep it in the Library for this product\'s later shoots', icon: 'i-lucide-bookmark-plus', onSelect: saveToProduct }]
    : []),
  { label: 'For everyone', icon: 'i-lucide-pencil', onSelect: () => startEditAll() },
  ...(props.draft && alternates.value.length < MAX_ALTERNATES
    ? [{ label: 'Add a wording', description: 'Another way to say it, filmed as its own take', icon: 'i-lucide-list-plus', onSelect: () => startEditAll(true) }]
    : []),
  {
    label: expanded.value ? 'Hide per person' : 'Per person',
    icon: 'i-lucide-users',
    suffix: overrides.value ? `${overrides.value} own` : undefined,
    onSelect: () => (expanded.value = !expanded.value)
  },
  { label: 'Permanently', description: 'In the Library, for later shoots', icon: 'i-lucide-book-marked', onSelect: startEditLibrary }
])

</script>

<template>
  <div class="px-3 py-2.5">
    <div class="flex items-start gap-3">
      <UBadge
        :label="group.code"
        color="neutral"
        variant="subtle"
        class="mt-0.5 shrink-0 font-mono"
      />

      <div class="min-w-0 flex-1 space-y-1.5">
        <p v-if="primary.title || primary.kind === 'body'" class="text-sm font-medium text-highlighted">
          {{ primary.title ?? `${bundle.product.name} as a whole` }}
        </p>
        <!-- permanently: the Library template, and this shoot with it -->
        <div v-if="editingLibrary" class="space-y-2 rounded-lg border border-primary/40 p-2.5">
          <ScriptEditor v-model="libraryText" />
          <p class="text-xs text-muted">
            Changes the {{ primary.kind === 'hook' ? 'hook' : 'CTA' }} in the Library for every later shoot, and this shoot's line for everyone.
            Other shoots keep their own copy.<template v-if="overrides">
              {{ overrides }} own version{{ overrides === 1 ? '' : 's' }} here stay{{ overrides === 1 ? 's' : '' }} as {{ overrides === 1 ? 'it is' : 'they are' }}.
            </template>
          </p>
          <div class="flex flex-wrap gap-2">
            <UButton label="Save to Library" icon="i-lucide-book-marked" size="xs" :disabled="!canSaveLibrary" :loading="savingLibrary" @click="saveLibrary" />
            <UButton label="Cancel" size="xs" color="neutral" variant="ghost" @click="editingLibrary = false" />
          </div>
        </div>
        <!-- edit for everyone: this shoot's copy only -->
        <div v-else-if="editingAll" class="space-y-2 rounded-lg border border-default p-2.5">
          <template v-if="group.kind === 'body'">
            <template v-for="beat in allBeats" :key="beat.beat">
              <UFormField :label="beat.parts?.length ? `${beat.beat}, part 1` : beat.beat" size="xs">
                <ScriptEditor v-model="beat.script" />
              </UFormField>
              <UFormField v-for="(part, at) in beat.parts ?? []" :key="at" :label="`${beat.beat}, part ${at + 2}`" size="xs">
                <ScriptEditor v-model="part.script" />
              </UFormField>
            </template>
          </template>
          <template v-else>
            <UFormField :label="alternates.length || allAlternates.length ? 'Wording 1' : undefined" size="xs">
              <ScriptEditor v-model="allText" />
            </UFormField>
            <template v-if="draft">
              <UFormField v-for="(_, index) in allAlternates" :key="index" :label="`Wording ${index + 2}`" size="xs">
                <div class="flex items-start gap-1">
                  <ScriptEditor v-model="allAlternates[index]" class="flex-1" />
                  <UButton icon="i-lucide-x" size="xs" color="neutral" variant="ghost" aria-label="Remove this wording" @click="allAlternates.splice(index, 1)" />
                </div>
              </UFormField>
              <UButton
                v-if="allAlternates.length + 1 < MAX_WORDINGS"
                label="Add a wording"
                icon="i-lucide-plus"
                size="xs"
                color="neutral"
                variant="link"
                @click="allAlternates.push('')"
              />
              <p v-if="allAlternates.length" class="text-xs text-muted">
                Each wording is filmed as its own take ({{ group.code }}-2…) and mixed into extra versions, up to the shoot's Wording mixes.
              </p>
            </template>
          </template>
          <p class="text-xs text-muted">
            Changes this line for everyone on this shoot only; the library isn't touched.<template v-if="overrides">
              {{ overrides }} own version{{ overrides === 1 ? '' : 's' }} stay{{ overrides === 1 ? 's' : '' }} as {{ overrides === 1 ? 'it is' : 'they are' }}.
            </template>
          </p>
          <div class="flex flex-wrap gap-2">
            <UButton label="Save for everyone" size="xs" :disabled="!canSaveAll" @click="saveAll" />
            <UButton label="Cancel" size="xs" color="neutral" variant="ghost" @click="editingAll = false" />
          </div>
        </div>
        <template v-else-if="group.kind === 'body'">
          <p v-for="line in wordingLines" :key="line.key" class="text-sm text-highlighted">
            <span class="mr-1 text-xs font-medium text-muted uppercase">{{ line.label }}</span>
            <ScriptPreview :text="line.script" :context="context" />
            <UBadge v-if="line.hook_type" :label="line.hook_type" color="neutral" variant="subtle" size="sm" class="ml-1 align-middle" />
          </p>
        </template>
        <template v-else>
          <p class="text-sm text-highlighted">
            <span v-if="alternates.length" class="mr-1 text-xs font-medium text-muted uppercase">1</span>
            <ScriptPreview :text="text" :context="context" />
          </p>
          <p v-for="(wording, index) in alternates" :key="index" class="text-sm text-highlighted">
            <span class="mr-1 text-xs font-medium text-muted uppercase">{{ index + 2 }}</span>
            <ScriptPreview :text="wording" :context="context" />
          </p>
        </template>
        <p v-if="primary.filming_notes" class="flex items-start gap-1 text-xs text-muted">
          <UIcon name="i-lucide-video" class="mt-0.5 shrink-0" />{{ primary.filming_notes }}
        </p>
        <p v-if="primary.caption" class="flex items-start gap-1 text-xs text-muted">
          <UIcon name="i-lucide-captions" class="mt-0.5 shrink-0" />
          <ScriptPreview :text="primary.caption" :context="context" />
        </p>

        <div class="flex flex-wrap items-center gap-1.5">
          <UBadge v-if="primary.home === 'shoot'" label="Written here" icon="i-lucide-pen-line" color="warning" variant="subtle" size="sm" />
          <UBadge v-else-if="primary.home === 'product'" :label="`${bundle.product.name} ${primary.kind === 'hook' ? 'hook' : 'CTA'}`" icon="i-lucide-package" color="primary" variant="subtle" size="sm" />
          <UBadge v-if="linkedHooks" :label="linkedHooks.length ? `Only with ${linkedHooks.join(', ')}` : 'Linked hooks not on this shoot'" icon="i-lucide-link" :color="linkedHooks.length ? 'secondary' : 'error'" variant="subtle" size="sm" />
          <UBadge v-if="linkedCtas" :label="linkedCtas.length ? `Only with ${linkedCtas.join(', ')}` : 'Linked CTAs not on this shoot'" icon="i-lucide-link" :color="linkedCtas.length ? 'secondary' : 'error'" variant="subtle" size="sm" />
          <UBadge v-if="primary.hook_type" :label="primary.hook_type" color="neutral" variant="subtle" size="sm" />
          <UBadge v-if="primary.format" :label="primary.format.kind === 'standalone' ? `${primary.format.code} · standalone` : primary.format.code" color="info" variant="subtle" size="sm" />
          <UBadge v-if="writer" :label="primary.cast_channel_id ? `${performers.join(' + ')} · ${channelName(primary.cast_channel_id)}` : performers.join(' + ')" :icon="performers.length > 1 ? 'i-lucide-users' : 'i-lucide-user'" color="primary" variant="subtle" size="sm" />
          <UBadge v-if="primary.cta_mode" :label="primary.cta_mode" color="info" variant="subtle" size="sm" />
          <SourceLink :url="primary.source_url ?? null" />
          <UBadge
            v-if="unfilled.length"
            :label="`unfilled: ${unfilled.join(', ')}`"
            color="error"
            variant="subtle"
            size="sm"
            icon="i-lucide-circle-alert"
          />
          <UBadge
            v-if="overrides"
            :label="`${overrides} own version${overrides === 1 ? '' : 's'}`"
            icon="i-lucide-users"
            color="secondary"
            variant="subtle"
            size="sm"
            class="cursor-pointer"
            @click="expanded = !expanded"
          />
          <UBadge v-if="done" :label="`${done}/${group.items.length} filmed or skipped`" color="success" variant="subtle" size="sm" />
          <!-- VOs are voiceover: no filming location -->
          <UInput
            v-if="primary.kind !== 'body'"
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
        <PlannerVoBroll
          v-if="group.kind === 'body' && props.broll"
          :group="group"
          :bundle="bundle"
          :library="props.broll.library"
          :draft="draft"
          :locked="props.broll.locked"
          :library-open="props.broll.libraryOpen"
          @changed="emit('changed')"
        />
      </div>

      <div class="flex shrink-0 items-center gap-1">
        <!-- a VO is its writer's: Edit opens it straight in the VO editor (writer or admin, drafts only) -->
        <template v-if="primary.kind === 'body'">
          <UButton
            v-if="draft && canEditVo(primary.writer_id)"
            icon="i-lucide-pencil"
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="Edit this VO"
            @click="emit('editVo')"
          >
            <span class="hidden sm:inline">Edit</span>
          </UButton>
        </template>
        <UDropdownMenu v-else-if="!editingAll && !editingLibrary" :items="editItems" :content="{ align: 'end' }">
          <UButton
            :loading="loadingLibrary || savingToProduct"
            icon="i-lucide-pencil"
            trailing-icon="i-lucide-chevron-down"
            size="xs"
            color="neutral"
            :variant="overrides || expanded ? 'soft' : 'ghost'"
            aria-label="Edit this line: for everyone or per person"
          >
            <span class="hidden sm:inline">Edit</span>
          </UButton>
        </UDropdownMenu>
        <UButton
          v-if="draft"
          icon="i-lucide-x"
          size="xs"
          color="neutral"
          variant="ghost"
          aria-label="Remove from the structure"
          @click="emit('remove')"
        />
      </div>
    </div>

    <div v-if="expanded" class="mt-2 divide-y divide-default rounded-lg border border-default sm:ml-12">
      <p class="px-3 py-1.5 text-xs text-muted">
        <template v-if="writer">
          {{ writer }} wrote it{{ primary.cast_channel_id ? ` for ${channelName(primary.cast_channel_id)}` : '' }}.
          <template v-if="performers.length > 1">
            Read by {{ performers.join(', ') }}: everyone on {{ primary.cast_channel_id ? 'that channel' : `${writer}'s channels` }}, and their beats can be mixed.
          </template>
          <template v-else>
            Only {{ writer }} reads it{{ primary.cast_channel_id ? '' : ', on each of their channels' }}.
          </template>
        </template>
        <template v-else>
          Everyone films this, once per channel they're on. Edit someone's line to give them their own wording.
        </template>
      </p>
      <PlannerItemRow
        v-for="item in group.items"
        :key="item.id"
        :item="item"
        :person-name="`${personName(item.person_id)} · ${channelName(item.channel_id)}`"
        :context="itemSlotContext(bundle, item.channel_id)"
        :draft="draft"
        @update="emit('updateItem', item, $event)"
      />
    </div>
  </div>
</template>
