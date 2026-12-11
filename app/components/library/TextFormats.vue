<script setup lang="ts">
import type { Row } from '#shared/types/models'
import type { Json } from '#shared/types/database.types'
import { cleanTextShots, nextTextCode, parseTextLines, parseTextShots, textPreview, trackLength, type TextShot } from '#shared/utils/textVideos'

// Text video formats (docs/contract.md §7b): everything about a text video lives in its format (Joe,
// 2026-12-09). Its shots behind the text, in order (one or more; clips or stills, filmed per channel
// like b-roll; a still never moves), the text suggested for it (each plays only over this format)
// and the songs that suit it (each recipe gets one, rotating). A shoot picks its text from here.
const db = useDb()
const run = useAction()
const lib = useLibrary('text_formats', { text: (row): string => `${row.code} ${row.name} ${row.description ?? ''} ${parseTextShots(row.shots).map(shot => shot.description).join(' ')} ${textsOf(row.id).map((entry: Row<'text_templates'>) => `${entry.code} ${textPreview(parseTextLines(entry.lines))}`).join(' ')}` })
const list = computed(() => lib.visible())
const page = computed(() => lib.paginate(list.value))

// the music library, each format's songs and the text suggested for each
const tracks = ref<Row<'music_tracks'>[]>([])
const songs = ref<Record<string, string[]>>({})
const texts = shallowRef<Row<'text_templates'>[]>([])
async function loadSongs() {
  const [trackRows, links] = await Promise.all([
    db.from('music_tracks').select('*').order('title'),
    db.from('text_format_tracks').select('text_format_id, track_id, sort_order').order('sort_order')
  ])
  tracks.value = must(trackRows)
  const byFormat: Record<string, string[]> = {}
  for (const link of must(links)) (byFormat[link.text_format_id] ??= []).push(link.track_id)
  songs.value = byFormat
}
async function loadTexts() {
  texts.value = must(await db.from('text_templates').select('*').order('code'))
}
run(() => Promise.all([loadSongs(), loadTexts()]))
function textsOf(formatId: string): Row<'text_templates'>[] {
  return texts.value
    .filter(entry => entry.text_format_id === formatId && (lib.showArchived.value || !entry.archived))
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
}
/** text from before formats held their text: waiting to be moved into a format (or archived) */
const unfiled = computed(() => texts.value.filter(entry => !entry.text_format_id && !entry.archived))

// --- a format's text ---------------------------------------------------------------------------
const textOpen = ref(false)
const textRow = ref<Row<'text_templates'> | null>(null)
const textFormat = ref<string | null>(null)
function editText(row: Row<'text_templates'> | null, formatId: string | null = null) {
  textRow.value = row
  textFormat.value = row?.text_format_id ?? formatId
  textOpen.value = true
}
async function archiveText(row: Row<'text_templates'>, archived: boolean) {
  await run(async () => {
    must(await db.from('text_templates').update({ archived }).eq('id', row.id))
    await loadTexts()
  }, archived ? `${row.code} archived` : `${row.code} restored`)
}

// --- songs from the music library (uploaded or found there) --------------------------------------
const musicOpen = ref(false)
async function songAdded(id: string) {
  if (!form.songs.includes(id)) form.songs.push(id)
  await loadSongs()
}
const trackById = computed(() => new Map(tracks.value.map(track => [track.id, track])))
const trackItems = computed(() => tracks.value
  .filter(track => !track.archived || form.songs.includes(track.id))
  .map(track => ({ label: `${track.title}${track.artist ? ` · ${track.artist}` : ''} (${trackLength(Number(track.duration))})`, value: track.id })))

const kindItems = [{ label: 'Clip', value: 'clip' }, { label: 'Still', value: 'still' }]

interface FormShot { description: string, kind: TextShot['kind'], seconds: number | undefined }
const open = ref(false)
const saving = ref(false)
const form = reactive({ id: '', code: '', name: '', description: '', shots: [] as FormShot[], songs: [] as string[], tags: [] as string[], source_url: '' })
const requestOpen = useGuardedClose(open, form)
const blankShot = (): FormShot => ({ description: '', kind: 'clip', seconds: undefined })

function edit(row?: Row<'text_formats'>, duplicate = false) {
  const shots = row ? parseTextShots(row.shots).map(shot => ({ description: shot.description, kind: shot.kind, seconds: shot.seconds })) : []
  Object.assign(form, {
    id: row && !duplicate ? row.id : '',
    code: row && !duplicate ? row.code : nextTextCode('TF', lib.rows.value.map(entry => entry.code)),
    name: row?.name ? (duplicate ? `${row.name} (copy)` : row.name) : '',
    description: row?.description ?? '',
    shots: shots.length ? shots : [blankShot()],
    songs: row ? [...(songs.value[row.id] ?? [])] : [],
    tags: [...(row?.tags ?? [])],
    source_url: row?.source_url ?? ''
  })
  open.value = true
}

function move(index: number, by: number) {
  const to = index + by
  if (to < 0 || to >= form.shots.length) return
  const [shot] = form.shots.splice(index, 1)
  form.shots.splice(to, 0, shot!)
}

const route = useRoute()
watch(() => [lib.rows.value.length, route.query.open], () => {
  const row = lib.rows.value.find(entry => entry.id === route.query.open)
  if (row) edit(row)
}, { immediate: true })

const canSave = computed(() => /^TF\d{2,}$/i.test(form.code.trim()) && form.name.trim() !== '' && form.shots.some(shot => shot.description.trim()) && isValidUrl(form.source_url))

async function save() {
  saving.value = true
  const ok = await run(async () => {
    const shots = cleanTextShots(form.shots)
    const fields = {
      code: form.code.trim().toUpperCase(),
      name: form.name.trim(),
      description: form.description.trim() || null,
      shots: shots as unknown as Json,
      tags: form.tags.map(tag => tag.trim().toLowerCase()).filter(Boolean),
      source_url: normalizeUrl(form.source_url)
    }
    const id = form.id
      ? (must(await db.from('text_formats').update(fields).eq('id', form.id)), form.id)
      : mustOne(await db.from('text_formats').insert(fields).select('id').single()).id
    // the song set: replace it with what's picked, in order
    const had = songs.value[id] ?? []
    const removed = had.filter(track => !form.songs.includes(track))
    if (removed.length) must(await db.from('text_format_tracks').delete().eq('text_format_id', id).in('track_id', removed))
    const added = form.songs.filter(track => !had.includes(track))
    if (added.length) must(await db.from('text_format_tracks').insert(added.map(track => ({ text_format_id: id, track_id: track, sort_order: form.songs.indexOf(track) }))))
    await Promise.all([lib.reload(), loadSongs()])
  }, 'Format saved')
  saving.value = false
  if (ok) open.value = false
}

const shotSummary = (row: Row<'text_formats'>) => {
  const shots = parseTextShots(row.shots)
  const stills = shots.filter(shot => shot.kind === 'still').length
  return `${shots.length} shot${shots.length === 1 ? '' : 's'}${stills ? ` (${stills} still${stills === 1 ? '' : 's'})` : ''}`
}
</script>

<template>
  <div class="space-y-4">
    <LibraryToolbar
      v-model:search="lib.search.value"
      v-model:sort="lib.sort.value"
      v-model:show-archived="lib.showArchived.value"
      new-label="New format"
      @create="edit()"
    />

    <div v-if="lib.loading.value" class="flex items-center justify-center gap-2 rounded-lg border border-default px-4 py-10 text-sm text-muted">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      Loading…
    </div>
    <p v-else-if="!list.length" class="rounded-lg border border-default px-4 py-10 text-center text-sm text-muted">
      {{ lib.search.value || lib.showArchived.value ? 'Nothing matches.' : 'No text video formats yet. A format is the shots behind the text, in order, the text that goes over them and the songs that suit it.' }}
    </p>

    <UAlert
      v-if="unfiled.length"
      color="warning"
      variant="subtle"
      icon="i-lucide-folder-input"
      :title="`${unfiled.length} text${unfiled.length === 1 ? ' isn\'t' : 's aren\'t'} in a format yet`"
      description="Text now belongs to the format it plays over. Open each one to pick its format, or archive it."
    >
      <template #actions>
        <div class="flex flex-wrap gap-1.5">
          <UButton
            v-for="entry in unfiled"
            :key="entry.id"
            :label="`${entry.code} · ${textPreview(parseTextLines(entry.lines)).slice(0, 40)}`"
            size="xs"
            color="neutral"
            variant="outline"
            @click="editText(entry)"
          />
        </div>
      </template>
    </UAlert>

    <div v-if="list.length" class="divide-y divide-default rounded-lg border border-default">
      <div
        v-for="row in page"
        :key="row.id"
        class="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-elevated/50"
        @click="edit(row)"
      >
        <div class="min-w-0 flex-1 space-y-1">
          <p class="text-highlighted">
            <span class="mr-2 font-mono font-semibold">{{ row.code }}</span>
            <span class="font-medium">{{ row.name }}</span>
            <UBadge v-if="row.archived" label="Archived" color="neutral" variant="subtle" size="sm" class="ml-2" />
          </p>
          <p v-if="row.description" class="text-sm text-muted">
            {{ row.description }}
          </p>
          <ol class="flex flex-wrap items-center gap-1.5 text-xs">
            <li v-for="(shot, index) in parseTextShots(row.shots)" :key="index">
              <UBadge
                :label="`${index + 1}. ${shot.description}${shot.seconds ? ` · ${shot.seconds}s` : ''}`"
                :icon="shot.kind === 'still' ? 'i-lucide-image' : 'i-lucide-film'"
                color="neutral"
                variant="subtle"
                size="sm"
              />
            </li>
          </ol>
          <div class="space-y-1 pt-1" @click.stop>
            <p class="text-xs font-medium text-muted">
              Text
            </p>
            <ul v-if="textsOf(row.id).length" class="space-y-0.5">
              <li v-for="entry in textsOf(row.id)" :key="entry.id" class="group flex items-baseline gap-2 text-sm">
                <button type="button" class="flex min-w-0 flex-1 items-baseline gap-2 text-left hover:text-highlighted" :class="{ 'opacity-60': entry.archived }" @click="editText(entry)">
                  <span class="font-mono text-xs font-semibold">{{ entry.code }}</span>
                  <span class="min-w-0 truncate">{{ textPreview(parseTextLines(entry.lines)) }}</span>
                </button>
                <UButton
                  :icon="entry.archived ? 'i-lucide-archive-restore' : 'i-lucide-archive'"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  class="opacity-0 group-hover:opacity-100 focus:opacity-100"
                  :aria-label="entry.archived ? `Restore ${entry.code}` : `Archive ${entry.code}`"
                  @click="archiveText(entry, !entry.archived)"
                />
              </li>
            </ul>
            <UButton label="Add text" icon="i-lucide-plus" size="xs" color="neutral" variant="link" class="px-0" @click="editText(null, row.id)" />
          </div>
          <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span>{{ shotSummary(row) }}</span>
            <span>· {{ (songs[row.id] ?? []).map(id => trackById.get(id)?.title).filter(Boolean).join(', ') || 'no songs yet' }}</span>
            <SourceLink :url="row.source_url" />
            <CreatedBy :by="row.created_by" :at="row.created_at" />
          </div>
        </div>
        <UBadge
          :label="`${(songs[row.id] ?? []).length} song${(songs[row.id] ?? []).length === 1 ? '' : 's'}`"
          icon="i-lucide-music"
          :color="(songs[row.id] ?? []).length ? 'neutral' : 'warning'"
          variant="outline"
          class="shrink-0"
        />
        <LibraryRowActions
          noun="format"
          :archived="row.archived"
          duplicable
          @duplicate="edit(row, true)"
          @archive="lib.setArchived(row, $event)"
        />
      </div>
    </div>

    <ListPager v-model:page="lib.page.value" :total="list.length" :page-size="lib.pageSize" />

    <USlideover :open="open" :title="form.id ? 'Edit text video format' : 'New text video format'" :ui="{ content: 'max-w-xl' }" @update:open="requestOpen">
      <template #body>
        <div class="space-y-5">
          <div class="grid gap-4 sm:grid-cols-3">
            <UFormField label="Code" required>
              <UInput v-model="form.code" class="w-full font-mono" />
            </UFormField>
            <UFormField label="Name" required class="sm:col-span-2">
              <UInput v-model="form.name" class="w-full" />
            </UFormField>
          </div>
          <UFormField label="Description">
            <UTextarea v-model="form.description" autoresize class="w-full" />
          </UFormField>
          <UFormField
            label="Shots"
            help="In order, behind the text. Each is filmed per channel, like b-roll: describe it so anyone can film it. A still is a photo and never moves. Seconds: its share of the video (leave empty to split the length evenly)."
          >
            <div class="space-y-2">
              <div v-for="(shot, index) in form.shots" :key="index" class="flex flex-wrap items-start gap-2 rounded-lg border border-default p-3">
                <span class="mt-1.5 w-5 shrink-0 text-sm text-dimmed">{{ index + 1 }}.</span>
                <UTextarea v-model="shot.description" :rows="1" autoresize placeholder="e.g. Slow pan across the product on the bathroom shelf" class="min-w-0 flex-1 basis-60" />
                <USelect v-model="shot.kind" :items="kindItems" size="md" class="w-24" />
                <UInput v-model.number="shot.seconds" type="number" min="0" max="60" step="0.5" placeholder="Seconds" class="w-24" />
                <div class="flex">
                  <UButton icon="i-lucide-arrow-up" color="neutral" variant="ghost" size="sm" aria-label="Move up" :disabled="index === 0" @click="move(index, -1)" />
                  <UButton icon="i-lucide-arrow-down" color="neutral" variant="ghost" size="sm" aria-label="Move down" :disabled="index === form.shots.length - 1" @click="move(index, 1)" />
                  <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="sm" aria-label="Remove shot" :disabled="form.shots.length === 1" @click="form.shots.splice(index, 1)" />
                </div>
              </div>
              <UButton label="Add a shot" icon="i-lucide-plus" color="neutral" variant="outline" size="sm" :disabled="form.shots.length >= 20" @click="form.shots.push(blankShot())" />
            </div>
          </UFormField>
          <UFormField label="Songs" help="The songs that suit this format. Each video gets one, rotating through them, so pick a few that run longer than its videos.">
            <div class="space-y-2">
              <USelectMenu v-model="form.songs" :items="trackItems" value-key="value" multiple placeholder="Pick songs" class="w-full" />
              <!-- the picked songs, in order: play one to review it -->
              <LibrarySongList :ids="form.songs" :tracks="trackById" removable @remove="form.songs = form.songs.filter(id => id !== $event)" />
              <UButton label="Upload or find songs" icon="i-lucide-music" color="neutral" variant="outline" size="sm" @click="musicOpen = true" />
            </div>
          </UFormField>
          <UFormField label="Tags">
            <UInputTags v-model="form.tags" class="w-full" />
          </UFormField>
          <UFormField label="Source" help="A reference video of the format" :error="isValidUrl(form.source_url) ? undefined : 'Enter a valid link'">
            <UInput v-model="form.source_url" type="url" icon="i-lucide-link" placeholder="https://" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton label="Save format" :loading="saving" :disabled="!canSave" @click="save" />
      </template>
    </USlideover>

    <UModal v-model:open="musicOpen" title="Music" description="Every track must be cleared for paid ads with no attribution. One you upload or add here goes on this format." :ui="{ content: 'max-w-3xl' }">
      <template #body>
        <LibraryMusic @added="songAdded" />
      </template>
    </UModal>

    <LibraryTextEditor
      v-model:open="textOpen"
      :text="textRow"
      :format-id="textFormat"
      :formats="lib.rows.value"
      :codes="texts.map(entry => entry.code)"
      @saved="loadTexts"
    />
  </div>
</template>
