<script setup lang="ts">
import type { Row, Update } from '#shared/types/models'
import type { BrollShot, LoadedShoot } from '#shared/utils/loadShoot'
import type { BundleShootText, TextLine, TextRole } from '#shared/utils/textVideos'

// A shoot's text videos (docs/contract.md §7b), planned like scripting a structured format (Joe,
// 2026-12-09): add text video formats from the Library, then for each pick the text to show from the
// text suggested for it (or write new text, which is suggested for the format too), and leave out
// any of its songs. A text plays only over its own format; its shots are planned here too (Joe,
// 2026-12-11: not on the structured B-roll tab) and filmed per channel on the checklist, where one
// clip can be ticked for structured shots too (shots are never linked). A clip shot can be filled
// from the b-roll library.
// Changed while the shoot is a draft (shared/utils/textVideoPlan.ts),
// frozen once planned. Text from before formats held their text has no format and plays over every
// format on the shoot.
const props = defineProps<{
  bundle: LoadedShoot
  draft: boolean
  /** a Live shoot's: shots read only */
  live?: boolean
}>()
const emit = defineEmits<{ changed: [] }>()

const db = useDb()
const run = useAction()
const { isAdmin } = useAccess()
const { confirmDialog } = useConfirm()
const text = computed(() => props.bundle.text ?? { formats: [], texts: [] })
const editable = computed(() => props.draft && isAdmin.value)
const channelItems = computed(() => [{ label: 'Every channel', value: 'all' }, ...props.bundle.channels.map(channel => ({ label: channel.name, value: channel.id }))])
const roleLabel = (role?: TextRole) => role === 'cta' ? 'CTA' : role ?? ''

// --- the Library -----------------------------------------------------------------------------------
const libraryTexts = shallowRef<Row<'text_templates'>[]>([])
const libraryFormats = shallowRef<Row<'text_formats'>[]>([])
async function loadLibrary() {
  const [texts, formats] = await Promise.all([
    db.from('text_templates').select('*').eq('archived', false).not('text_format_id', 'is', null).order('code'),
    db.from('text_formats').select('*').eq('archived', false).order('code')
  ])
  libraryTexts.value = must(texts) ?? []
  libraryFormats.value = must(formats) ?? []
}
run(loadLibrary)

// --- formats ---------------------------------------------------------------------------------------
const addableFormats = computed(() => libraryFormats.value
  .filter(format => !text.value.formats.some(entry => entry.id === format.id))
  .map((format) => {
    const suggested = libraryTexts.value.filter(entry => entry.text_format_id === format.id).length
    return { label: `${format.code} · ${format.name}`, value: format.id, description: `${parseTextShots(format.shots).length} shots · ${suggested} text${suggested === 1 ? '' : 's'}` }
  }))
const pickedFormats = ref<string[]>([])
async function addFormats() {
  const ids = pickedFormats.value
  if (!ids.length) return
  if (await run(() => addShootTextFormats(db, props.bundle, ids), `Added ${ids.length} format${ids.length === 1 ? '' : 's'}: pick their text below`)) {
    pickedFormats.value = []
    emit('changed')
  }
}
async function removeFormat(format: { id: string, code: string }) {
  if (!(await confirmDialog({
    title: `Take ${format.code} off the shoot?`,
    description: 'Its text and its shots come off too.',
    confirmLabel: 'Take it off',
    danger: true
  }))) return
  if (await run(() => removeShootTextFormat(db, props.bundle, format.id), `${format.code} taken off`)) emit('changed')
}
const shotsOf = (formatId: string) => props.bundle.broll.filter(shot => shot.text_format_id === formatId).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))

// --- shots ------------------------------------------------------------------------------------------
const shotsEditable = computed(() => !props.live && isAdmin.value)
async function updateShot(shot: BrollShot, patch: Update<'broll_shots'>) {
  if (await run(async () => { must(await db.from('broll_shots').update(patch).eq('id', shot.id)) })) emit('changed')
}
const library = useShotLibrary({
  shootId: () => props.bundle.shoot.id,
  productId: () => props.bundle.shoot.product_id,
  channelIds: () => props.bundle.channels.map(channel => channel.id),
  ticks: () => props.bundle.libraryBroll ?? [],
  changed: () => emit('changed'),
  shots: () => props.bundle.broll
})
const libraryOpen = computed(() => !['editing', 'edited'].includes(props.bundle.shoot.status))
/** a text shot in the Film with… list: its format, place and description */
const filmLabel = (shot: { id: string }) => {
  const row = props.bundle.broll.find(entry => entry.id === shot.id)
  if (!row) return 'A shot'
  const code = text.value.formats.find(format => format.id === row.text_format_id)?.code ?? 'A text format'
  return `${code} shot ${row.position ?? '?'}: ${row.description || 'Untitled shot'}`
}
const productTitle = 'The product is in this shot: its clips go to this product\'s b-roll library when the shoot goes Live. Click if it isn\'t.'
const noProductTitle = 'No product in this shot: its clips go to the general b-roll library, for any product. Click if the product is in it.'

// --- songs -----------------------------------------------------------------------------------------
async function toggleSong(formatId: string, trackId: string, on: boolean) {
  const format = text.value.formats.find(entry => entry.id === formatId)
  if (!format) return
  const skipped = format.all_tracks.filter(track => !format.tracks.some(used => used.id === track.id)).map(track => track.id)
  const next = on ? skipped.filter(id => id !== trackId) : [...skipped, trackId]
  if (await run(() => setShootTextFormatSongs(db, props.bundle, formatId, next))) emit('changed')
}
const songOn = (formatId: string, trackId: string) => !!text.value.formats.find(entry => entry.id === formatId)?.tracks.some(track => track.id === trackId)
// songs play here to review them, one at a time (never in a new window)
const player = useSongPlayer()

// --- text ------------------------------------------------------------------------------------------
const textsOn = (formatId: string) => text.value.texts.filter(entry => entry.format_id === formatId)
/** text from before formats held their text: it plays over every format */
const everyFormat = computed(() => text.value.texts.filter(entry => !entry.format_id))
const suggestions = (formatId: string) => libraryTexts.value.filter(entry =>
  entry.text_format_id === formatId && !text.value.texts.some(item => item.source === 'text' && item.template_id === entry.id))

async function addTexts(ids: string[]) {
  if (!ids.length) return
  if (await run(() => addShootTexts(db, props.bundle, ids), `Added ${ids.length} text${ids.length === 1 ? '' : 's'}`)) emit('changed')
}
async function removeText(entry: BundleShootText) {
  if (await run(() => removeShootText(db, props.bundle, entry.id), `${entry.code} taken off (it stays in the Library)`)) emit('changed')
}
async function setChannel(id: string, value: string) {
  if (await run(() => setShootTextChannel(db, props.bundle, id, value === 'all' ? null : value))) emit('changed')
}
async function setFormat(id: string, formatId: string) {
  if (await run(() => setShootTextFormat(db, props.bundle, id, formatId))) emit('changed')
}
const formatItems = computed(() => text.value.formats.map(format => ({ label: `Only over ${format.code}`, value: format.id })))

// writing new text for a format (suggested for it in the Library too), or changing a text's wording on this shoot
const roleItems = [{ label: 'No role', value: 'none' }, { label: 'Hook', value: 'hook' }, { label: 'Body', value: 'body' }, { label: 'CTA', value: 'cta' }]
type DraftLine = Omit<TextLine, 'role'> & { role: TextRole | 'none' }
const writing = ref<{ formatId: string, entry: BundleShootText | null } | null>(null)
const saving = ref(false)
const draftLines = ref<DraftLine[]>([])
function startWriting(formatId: string, entry: BundleShootText | null = null) {
  draftLines.value = entry
    ? entry.lines.map(line => ({ ...line, role: line.role ?? 'none' }))
    : [{ text: '', role: 'hook' }, { text: '', role: 'none' }, { text: '', role: 'cta' }]
  writing.value = { formatId, entry }
}
async function saveWritten() {
  const target = writing.value
  if (!target) return
  saving.value = true
  const lines: Partial<TextLine>[] = draftLines.value.map(line => ({ ...line, role: line.role === 'none' ? undefined : line.role }))
  const ok = target.entry
    ? await run(() => setShootTextLines(db, props.bundle, target.entry!.id, lines), `${target.entry.code} changed for this shoot (the Library keeps its wording)`)
    : await run(async () => {
        await writeShootText(db, props.bundle, target.formatId, lines)
        await loadLibrary()
      }, 'Text added: it\'s suggested for the format in the Library too')
  saving.value = false
  if (ok) {
    writing.value = null
    emit('changed')
  }
}

const recipeCount = computed(() => text.value.formats.reduce((sum, format) => sum + textsFor(text.value, format.id).length, 0))
</script>

<template>
  <div class="space-y-4">
    <UAlert
      v-if="recipeCount"
      color="neutral"
      variant="subtle"
      icon="i-lucide-type"
      :description="`Each text goes over its own format, on every channel: ${recipeCount} combination${recipeCount === 1 ? '' : 's'} per channel, each with one of its format's songs.`"
    />

    <UCard>
      <template #header>
        <div class="flex flex-wrap items-center gap-2">
          <div class="min-w-0 flex-1">
            <h2 class="font-semibold text-highlighted">
              Text video formats
            </h2>
            <p class="text-sm text-muted">
              Add a format, then pick the text to show over it. Each channel films the format's shots, on the checklist.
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
        <section v-for="format in text.formats" :key="format.id" class="space-y-3 py-4">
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

          <!-- shots -->
          <div class="space-y-1.5">
            <p class="flex items-center gap-1.5 text-xs font-medium text-muted">
              <UIcon name="i-lucide-film" class="size-3.5" />
              Shots, in order (filmed on every channel)
            </p>
            <ol class="space-y-1.5 text-sm">
              <li v-for="shot in shotsOf(format.id)" :key="shot.id" class="flex flex-wrap items-center gap-2">
                <span class="w-5 text-dimmed">{{ shot.position }}.</span>
                <UIcon :name="shot.still ? 'i-lucide-image' : 'i-lucide-film'" class="size-4 shrink-0 text-muted" :title="shot.still ? 'A photo' : 'A clip'" />
                <UInput
                  :model-value="shot.description"
                  placeholder="Describe the shot"
                  size="sm"
                  class="min-w-48 flex-1"
                  :disabled="!shotsEditable"
                  @change="updateShot(shot, { description: ($event.target as HTMLInputElement).value })"
                />
                <!-- no product in it: its clips go to the general b-roll library, for any product -->
                <UButton
                  :icon="shot.product_visible === false ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                  :label="shot.product_visible === false ? 'No product' : undefined"
                  size="xs"
                  :color="shot.product_visible === false ? 'primary' : 'neutral'"
                  variant="ghost"
                  :disabled="!shotsEditable"
                  :title="shot.product_visible === false ? noProductTitle : productTitle"
                  :aria-label="shot.product_visible === false ? 'Mark the product as in this shot' : 'Mark this shot as having no product in it'"
                  @click="updateShot(shot, { product_visible: shot.product_visible === false })"
                />
                <UBadge v-if="shot.status !== 'planned'" :label="shot.status" :color="ITEM_STATUS_COLORS[shot.status]" variant="subtle" size="sm" />
                <PlannerFilmWith v-if="shotsEditable" :shot="shot" :shots="props.bundle.broll" :label-of="filmLabel" @changed="emit('changed')" />
                <!-- clips earlier shoots filmed that fit: tick them instead of filming it again -->
                <UButton
                  v-if="library.offers(shot)"
                  :label="library.labelFor(shot)"
                  icon="i-lucide-library"
                  size="xs"
                  :color="library.tickedFor(shot).length || library.suggestedFor(shot) ? 'primary' : 'neutral'"
                  variant="subtle"
                  title="B-roll earlier shoots filmed that fits this shot: tick it instead of filming it again"
                  @click="library.pickFor(shot)"
                />
                <PlannerShotLibraryClips :shot="shot" :library="library" :library-open="libraryOpen && shotsEditable" class="basis-full" />
              </li>
            </ol>
          </div>

          <!-- text -->
          <div class="space-y-2 rounded-lg border border-default p-3">
            <div class="flex flex-wrap items-center gap-2">
              <p class="flex-1 text-sm font-medium text-highlighted">
                Text
              </p>
              <UButton v-if="editable" label="Write text" icon="i-lucide-pencil" size="xs" color="neutral" variant="outline" @click="startWriting(format.id)" />
            </div>
            <p v-if="!textsOn(format.id).length && !everyFormat.length" class="text-sm text-warning">
              No text over {{ format.code }} yet: pick from its suggestions below, or write some.
            </p>
            <div v-for="entry in textsOn(format.id)" :key="entry.id" class="flex flex-wrap items-start gap-3 border-t border-default pt-2 first:border-t-0 first:pt-0">
              <span class="font-mono text-sm font-semibold text-highlighted">{{ entry.code }}</span>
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
              <template v-if="editable">
                <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="sm" :aria-label="`Change ${entry.code}'s wording for this shoot`" title="Change the wording for this shoot" @click="startWriting(format.id, entry)" />
                <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="sm" :aria-label="`Take ${entry.code} off`" @click="removeText(entry)" />
              </template>
            </div>

            <div v-if="editable && suggestions(format.id).length" class="space-y-1.5 border-t border-dashed border-default pt-2">
              <div class="flex items-center gap-2">
                <p class="flex-1 text-xs font-medium text-muted">
                  Suggested for {{ format.code }}
                </p>
                <UButton
                  v-if="suggestions(format.id).length > 1"
                  label="Add all"
                  size="xs"
                  color="neutral"
                  variant="link"
                  @click="addTexts(suggestions(format.id).map(entry => entry.id))"
                />
              </div>
              <button
                v-for="entry in suggestions(format.id)"
                :key="entry.id"
                type="button"
                class="flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-elevated"
                @click="addTexts([entry.id])"
              >
                <UIcon name="i-lucide-plus" class="size-3.5 shrink-0 self-center text-muted" />
                <span class="font-mono text-xs font-semibold">{{ entry.code }}</span>
                <span class="min-w-0 flex-1 text-muted">{{ textPreview(parseTextLines(entry.lines)) }}</span>
              </button>
            </div>
          </div>

          <!-- songs -->
          <div class="space-y-1.5">
            <p class="flex items-center gap-1.5 text-xs font-medium text-muted">
              <UIcon name="i-lucide-music" class="size-3.5" />
              Songs
            </p>
            <p v-if="!format.all_tracks.length" class="text-xs text-warning">
              {{ format.code }} has no songs yet: add some in Library → Text videos → Formats.
            </p>
            <div v-else class="flex flex-wrap gap-x-4 gap-y-1">
              <div v-for="track in format.all_tracks" :key="track.id" class="flex items-center gap-1">
                <UButton
                  :icon="player.playing.value === track.id ? 'i-lucide-pause' : 'i-lucide-play'"
                  :loading="player.loading.value === track.id"
                  :color="player.playing.value === track.id ? 'primary' : 'neutral'"
                  variant="ghost"
                  size="xs"
                  :aria-label="player.playing.value === track.id ? `Pause ${track.title}` : `Play ${track.title}`"
                  @click="player.toggle(track)"
                />
                <UCheckbox
                  :model-value="songOn(format.id, track.id)"
                  :label="`${track.title} (${trackLength(track.duration)})`"
                  :disabled="!editable"
                  size="sm"
                  @update:model-value="toggleSong(format.id, track.id, !!$event)"
                />
              </div>
            </div>
            <p v-if="format.all_tracks.length && !format.tracks.length" class="text-xs text-warning">
              Turn on at least one song.
            </p>
          </div>
        </section>
      </div>
    </UCard>

    <!-- text from before formats held their text -->
    <UCard v-if="everyFormat.length">
      <template #header>
        <h2 class="font-semibold text-highlighted">
          Text over every format
        </h2>
        <p class="text-sm text-muted">
          Added before text belonged to a format, so it plays over every format on the shoot.<template v-if="editable"> Put each under one format, or take it off.</template>
        </p>
      </template>
      <div class="-my-2 divide-y divide-default">
        <div v-for="entry in everyFormat" :key="entry.id" class="flex flex-wrap items-start gap-3 py-3">
          <span class="font-mono text-sm font-semibold text-highlighted">{{ entry.code }}</span>
          <UBadge v-if="entry.source === 'hook'" label="Hook" icon="i-lucide-anchor" color="neutral" variant="subtle" size="sm" />
          <ol class="min-w-0 flex-1 space-y-0.5 text-sm">
            <li v-for="(line, index) in entry.lines" :key="index" class="flex items-baseline gap-2">
              <span class="w-10 shrink-0 text-xs text-dimmed">{{ roleLabel(line.role) }}</span>
              <span>{{ line.text }}</span>
            </li>
          </ol>
          <template v-if="editable">
            <USelect
              v-if="entry.source === 'text' && formatItems.length"
              :items="formatItems"
              placeholder="Over every format"
              size="sm"
              class="w-44"
              @update:model-value="setFormat(entry.id, $event as string)"
            />
            <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="sm" :aria-label="`Take ${entry.code} off`" @click="removeText(entry)" />
          </template>
        </div>
      </div>
    </UCard>

    <PlannerLibraryPicker :library="library" :library-open="libraryOpen" />

    <UModal
      :open="!!writing"
      :title="writing?.entry ? `${writing.entry.code} on this shoot` : 'Write text'"
      :description="writing?.entry ? 'Change its wording for this shoot only: the Library keeps its own.' : 'It goes over this format on this shoot, and is suggested for the format in the Library. Short lines, one screen each.'"
      :ui="{ content: 'max-w-xl' }"
      @update:open="!$event && (writing = null)"
    >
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
          <UButton label="Cancel" color="neutral" variant="ghost" @click="writing = null" />
          <UButton :label="writing?.entry ? 'Save for this shoot' : 'Add text'" :loading="saving" :disabled="!draftLines.some(line => line.text.trim())" @click="saveWritten" />
        </div>
      </template>
    </UModal>
  </div>
</template>
