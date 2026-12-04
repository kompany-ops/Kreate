<script setup lang="ts">
import type { Row } from '#shared/types/models'
import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { TextLine, TextRole } from '#shared/utils/textVideos'

// A shoot's text videos (docs/contract.md §7b), in two tabs: its text (Library text, the shoot's own
// hooks used as text, or new text written here, which goes into the Library too) and its text video
// formats (the shots behind the text, filmed per channel on the B-roll tab, and their songs). Each
// text goes over each format, so the same words can be tested over different footage. Changed while
// the shoot is a draft, through shared/utils/textVideoPlan.ts; frozen once planned.
const props = defineProps<{ bundle: LoadedShoot, draft: boolean, view: 'text' | 'formats' }>()
const emit = defineEmits<{ changed: [] }>()

const db = useDb()
const run = useAction()
const { isAdmin } = useAccess()
const { confirmDialog } = useConfirm()
const text = computed(() => props.bundle.text ?? { formats: [], texts: [] })
const editable = computed(() => props.draft && isAdmin.value)
const channelItems = computed(() => [{ label: 'Every channel', value: 'all' }, ...props.bundle.channels.map(channel => ({ label: channel.name, value: channel.id }))])

// --- the Library ---------------------------------------------------------------------------------
const libraryTexts = shallowRef<Row<'text_templates'>[]>([])
const libraryFormats = shallowRef<Row<'text_formats'>[]>([])
run(async () => {
  const [texts, formats] = await Promise.all([
    db.from('text_templates').select('*').eq('archived', false).order('code'),
    db.from('text_formats').select('*').eq('archived', false).order('code')
  ])
  libraryTexts.value = must(texts) ?? []
  libraryFormats.value = must(formats) ?? []
})

// --- formats ---------------------------------------------------------------------------------------
const addableFormats = computed(() => libraryFormats.value
  .filter(format => !text.value.formats.some(entry => entry.id === format.id))
  .map(format => ({ label: `${format.code} · ${format.name}`, value: format.id, description: `${parseTextShots(format.shots).length} shots` })))
const pickedFormats = ref<string[]>([])
async function addFormats() {
  const ids = pickedFormats.value
  if (!ids.length) return
  if (await run(() => addShootTextFormats(db, props.bundle, ids), `Added ${ids.length} format${ids.length === 1 ? '' : 's'}: film their shots on the B-roll tab`)) {
    pickedFormats.value = []
    emit('changed')
  }
}
async function removeFormat(format: { id: string, code: string }) {
  if (!(await confirmDialog({
    title: `Take ${format.code} off the shoot?`,
    description: 'Its shots come off the B-roll tab too.',
    confirmLabel: 'Take it off',
    danger: true
  }))) return
  if (await run(() => removeShootTextFormat(db, props.bundle, format.id), `${format.code} taken off`)) emit('changed')
}
const shotsOf = (formatId: string) => props.bundle.broll.filter(shot => shot.text_format_id === formatId).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))

// --- text ------------------------------------------------------------------------------------------
const hooks = computed(() => shootHooks(props.bundle))
const addableTexts = computed(() => [
  ...libraryTexts.value
    .filter(entry => !text.value.texts.some(item => item.source === 'text' && item.template_id === entry.id))
    .map(entry => ({ label: `${entry.code} · ${textPreview(parseTextLines(entry.lines))}`, value: `text:${entry.id}` })),
  ...hooks.value
    .filter(hook => !text.value.texts.some(item => item.source === 'hook' && item.template_id === hook.template_id))
    .map(hook => ({ label: `${hook.code} (hook) · ${hook.script}`, value: `hook:${hook.template_id}` }))
])
const pickedTexts = ref<string[]>([])
async function addTexts() {
  const picked = pickedTexts.value
  if (!picked.length) return
  const ok = await run(async () => {
    const texts = picked.filter(value => value.startsWith('text:')).map(value => value.slice(5))
    const hookIds = picked.filter(value => value.startsWith('hook:')).map(value => value.slice(5))
    if (texts.length) await addShootTexts(db, props.bundle, texts)
    if (hookIds.length) await addShootHookTexts(db, props.bundle, hookIds)
  }, `Added ${picked.length} text${picked.length === 1 ? '' : 's'}`)
  if (ok) {
    pickedTexts.value = []
    emit('changed')
  }
}
async function removeText(id: string) {
  if (await run(() => removeShootText(db, props.bundle, id), 'Taken off the shoot (it stays in the Library)')) emit('changed')
}
async function setChannel(id: string, value: string) {
  if (await run(() => setShootTextChannel(db, props.bundle, id, value === 'all' ? null : value))) emit('changed')
}
const roleLabel = (role?: TextRole) => role === 'cta' ? 'CTA' : role ?? ''

// writing new text here: it goes into the Library and onto the shoot
const writing = ref(false)
const saving = ref(false)
const draftLines = ref<{ text: string, role: TextRole | 'none' }[]>([])
function startWriting() {
  draftLines.value = [{ text: '', role: 'hook' }, { text: '', role: 'none' }, { text: '', role: 'cta' }]
  writing.value = true
}
const roleItems = [{ label: 'No role', value: 'none' }, { label: 'Hook', value: 'hook' }, { label: 'Body', value: 'body' }, { label: 'CTA', value: 'cta' }]
async function saveWritten() {
  saving.value = true
  const lines: Partial<TextLine>[] = draftLines.value.map(line => ({ text: line.text, role: line.role === 'none' ? undefined : line.role }))
  const ok = await run(() => writeShootText(db, props.bundle, lines), 'Text added: it\'s in the Library too')
  saving.value = false
  if (ok) {
    writing.value = false
    emit('changed')
  }
}

const recipeCount = computed(() => text.value.texts.length * text.value.formats.length)
</script>

<template>
  <div class="space-y-4">
    <UAlert
      v-if="text.texts.length && text.formats.length"
      color="neutral"
      variant="subtle"
      icon="i-lucide-type"
      :description="`Each text goes over each format, on every channel: ${recipeCount} combination${recipeCount === 1 ? '' : 's'} per channel, each with one of its format's songs.`"
    />

    <!-- text -->
    <UCard v-if="props.view === 'text'">
      <template #header>
        <div class="flex flex-wrap items-center gap-2">
          <div class="min-w-0 flex-1">
            <h2 class="font-semibold text-highlighted">
              Text
            </h2>
            <p class="text-sm text-muted">
              The words on screen. The shoot's own hooks can be used as text too: they're scored as that hook.
            </p>
          </div>
          <template v-if="editable">
            <USelectMenu
              v-model="pickedTexts"
              :items="addableTexts"
              value-key="value"
              multiple
              placeholder="Add from the Library"
              :search-input="{ placeholder: 'Search text and hooks' }"
              class="w-64"
              :ui="{ content: 'min-w-96', itemLabel: 'whitespace-normal' }"
            />
            <UButton label="Add" icon="i-lucide-plus" :disabled="!pickedTexts.length" @click="addTexts" />
            <UButton label="Write text" icon="i-lucide-pencil" color="neutral" variant="outline" @click="startWriting" />
          </template>
        </div>
      </template>

      <p v-if="!text.texts.length" class="py-4 text-center text-sm text-muted">
        No text on this shoot yet.
      </p>
      <div class="-my-2 divide-y divide-default">
        <div v-for="entry in text.texts" :key="entry.id" class="flex flex-wrap items-start gap-3 py-3">
          <span class="font-mono text-sm font-semibold text-highlighted">{{ entry.code }}</span>
          <UBadge v-if="entry.source === 'hook'" label="Hook" icon="i-lucide-anchor" color="neutral" variant="subtle" size="sm" />
          <ol class="min-w-0 flex-1 space-y-0.5 text-sm">
            <li v-for="(line, index) in entry.lines" :key="index" class="flex items-baseline gap-2">
              <span class="w-10 shrink-0 text-xs text-dimmed">{{ roleLabel(line.role) }}</span>
              <span>{{ line.text }}</span>
            </li>
          </ol>
          <USelect
            v-if="props.bundle.channels.length > 1"
            :model-value="entry.cast_channel_id ?? 'all'"
            :items="channelItems"
            size="sm"
            class="w-40"
            :disabled="!editable"
            @update:model-value="setChannel(entry.id, $event as string)"
          />
          <UButton v-if="editable" icon="i-lucide-x" color="neutral" variant="ghost" size="sm" aria-label="Take off the shoot" @click="removeText(entry.id)" />
        </div>
      </div>
    </UCard>

    <!-- formats -->
    <UCard v-else>
      <template #header>
        <div class="flex flex-wrap items-center gap-2">
          <div class="min-w-0 flex-1">
            <h2 class="font-semibold text-highlighted">
              Text video formats
            </h2>
            <p class="text-sm text-muted">
              The shots behind the text, in order. Each channel films its own, on the B-roll tab and the checklist.
            </p>
          </div>
          <template v-if="editable">
            <USelectMenu
              v-model="pickedFormats"
              :items="addableFormats"
              value-key="value"
              multiple
              placeholder="Add formats"
              :search-input="{ placeholder: 'Search the Library' }"
              class="w-60"
            />
            <UButton label="Add" icon="i-lucide-plus" :disabled="!pickedFormats.length" @click="addFormats" />
          </template>
        </div>
      </template>

      <p v-if="!text.formats.length" class="py-4 text-center text-sm text-muted">
        No text video formats on this shoot.
        <template v-if="editable && !libraryFormats.length">
          Make some in <NuxtLink to="/library?group=text&tab=text-formats" class="text-primary">Library → Text videos → Formats</NuxtLink> first.
        </template>
      </p>
      <div class="-my-2 divide-y divide-default">
        <section v-for="format in text.formats" :key="format.id" class="space-y-2 py-4">
          <div class="flex flex-wrap items-start gap-2">
            <div class="min-w-0 flex-1">
              <p class="text-highlighted">
                <span class="mr-2 font-mono font-semibold">{{ format.code }}</span>
                <span class="font-medium">{{ format.name }}</span>
              </p>
              <p v-if="format.description" class="text-sm text-muted">
                {{ format.description }}
              </p>
            </div>
            <UButton v-if="editable" icon="i-lucide-x" color="neutral" variant="ghost" size="sm" :aria-label="`Take ${format.code} off`" @click="removeFormat(format)" />
          </div>
          <ol class="space-y-1 text-sm">
            <li v-for="shot in shotsOf(format.id)" :key="shot.id" class="flex items-center gap-2">
              <span class="w-5 text-dimmed">{{ shot.position }}.</span>
              <UIcon :name="shot.still ? 'i-lucide-image' : 'i-lucide-film'" class="size-4 shrink-0 text-muted" />
              <span>{{ shot.description }}</span>
              <UBadge v-if="shot.same_as" label="Same shot as structured b-roll" icon="i-lucide-link" color="primary" variant="subtle" size="sm" />
              <UBadge v-if="shot.status !== 'planned'" :label="shot.status" color="neutral" variant="subtle" size="sm" />
            </li>
          </ol>
          <p class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <UIcon name="i-lucide-music" class="size-3.5" />
            <template v-if="format.tracks.length">
              {{ format.tracks.map(track => `${track.title} (${trackLength(track.duration)})`).join(', ') }}
            </template>
            <span v-else class="text-warning">No songs yet: add some to {{ format.code }} in Library → Text videos → Formats.</span>
          </p>
        </section>
      </div>
    </UCard>

    <UModal v-model:open="writing" title="Write text" description="It goes onto this shoot and into the Library. Short lines, one screen each." :ui="{ content: 'max-w-xl' }">
      <template #body>
        <div class="space-y-2">
          <div v-for="(line, index) in draftLines" :key="index" class="flex items-start gap-2">
            <UTextarea v-model="line.text" :rows="1" autoresize :placeholder="`Line ${index + 1}`" class="min-w-0 flex-1" />
            <USelect v-model="line.role" :items="roleItems" class="w-28" />
            <UButton icon="i-lucide-x" color="neutral" variant="ghost" aria-label="Remove line" :disabled="draftLines.length === 1" @click="draftLines.splice(index, 1)" />
          </div>
          <UButton label="Add a line" icon="i-lucide-plus" color="neutral" variant="outline" size="sm" :disabled="draftLines.length >= 20" @click="draftLines.push({ text: '', role: 'none' })" />
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="writing = false" />
          <UButton label="Add text" :loading="saving" :disabled="!draftLines.some(line => line.text.trim())" @click="saveWritten" />
        </div>
      </template>
    </UModal>
  </div>
</template>
