<script setup lang="ts">
import type { Row } from '#shared/types/models'
import { MUSIC_FOLDER, MUSIC_LICENCES, musicFileName, trackLength, type MusicLicence, type OpenverseTrack } from '#shared/utils/textVideos'
import { dropboxRoot, dropboxUploader, dropboxViewLink } from '~/utils/dropboxUploader'

// Music for text videos, in Dropbox (<root>/_music/). Every track has to be cleared for paid ads
// with no attribution, so each carries proof: CC0 or public domain (found here through Openverse,
// the open media search, with its source page), or licensed (with the licence or receipt, as a file
// or a link). Text video formats pick their songs from here: it opens from a format's editor, and a
// track uploaded or imported there is added to the format (the `added` event).
const emit = defineEmits<{ added: [id: string] }>()
const db = useDb()
const run = useAction()
const lib = useLibrary('music_tracks', { text: row => `${row.title} ${row.artist ?? ''} ${row.tags.join(' ')}` })
const list = computed(() => lib.visible())
const page = computed(() => lib.paginate(list.value))

const licenceItems = (Object.keys(MUSIC_LICENCES) as MusicLicence[]).map(key => ({ label: MUSIC_LICENCES[key].label, value: key }))
const licenceLabel = (licence: string) => MUSIC_LICENCES[licence as MusicLicence]?.label ?? licence

// relative to the Dropbox root, as stored
async function relative(path: string) {
  const root = await dropboxRoot()
  return path.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? path.slice(root.length + 1) : path
}

// tracks play here, one at a time (never in a new window)
const player = useSongPlayer()
async function proof(row: Row<'music_tracks'>) {
  await run(async () => {
    const url = row.licence_proof_path ? await dropboxViewLink(`${await dropboxRoot()}/${row.licence_proof_path}`) : row.licence_url
    if (url) window.open(url, '_blank', 'noopener')
  })
}

// --- upload or edit ---------------------------------------------------------------------------
const open = ref(false)
const saving = ref(false)
const form = reactive({
  id: '',
  title: '',
  artist: '',
  licence: 'licensed' as MusicLicence,
  licence_url: '',
  tags: [] as string[],
  file: null as File | null,
  duration: 0,
  proofFile: null as File | null,
  hasProof: false
})
const requestOpen = useGuardedClose(open, form)

function edit(row?: Row<'music_tracks'>) {
  Object.assign(form, {
    id: row?.id ?? '',
    title: row?.title ?? '',
    artist: row?.artist ?? '',
    licence: (row?.licence as MusicLicence) ?? 'licensed',
    licence_url: row?.licence_url ?? '',
    tags: [...(row?.tags ?? [])],
    file: null,
    duration: Number(row?.duration ?? 0),
    proofFile: null,
    hasProof: !!row?.licence_proof_path
  })
  open.value = true
}

/** a track's length, read by the browser */
function measure(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = new Audio()
    const url = URL.createObjectURL(file)
    audio.preload = 'metadata'
    audio.onloadedmetadata = () => {
      URL.revokeObjectURL(url)
      resolve(audio.duration)
    }
    audio.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('That file isn\'t audio this browser can read. Try an mp3, m4a or wav.'))
    }
    audio.src = url
  })
}

async function pickFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  await run(async () => {
    form.duration = Math.round(await measure(file) * 10) / 10
    form.file = file
    if (!form.title.trim()) form.title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
  })
}
function pickProof(event: Event) {
  form.proofFile = (event.target as HTMLInputElement).files?.[0] ?? null
}

const needsProof = computed(() => form.licence === 'licensed' && !form.proofFile && !form.hasProof && !form.licence_url.trim())
const canSave = computed(() => form.title.trim() !== '' && (form.id || form.file) && !needsProof.value && isValidUrl(form.licence_url))

async function save() {
  saving.value = true
  const ok = await run(async () => {
    const fields: Partial<Row<'music_tracks'>> = {
      title: form.title.trim(),
      artist: form.artist.trim() || null,
      licence: form.licence,
      licence_url: normalizeUrl(form.licence_url) ?? MUSIC_LICENCES[form.licence].url,
      tags: form.tags.map(tag => tag.trim().toLowerCase()).filter(Boolean)
    }
    if (form.file) {
      const extension = form.file.name.split('.').pop() ?? 'mp3'
      const result = await dropboxUploader.upload(form.file, `${MUSIC_FOLDER}/${musicFileName(form.title, crypto.randomUUID(), extension)}`, true, () => {})
      fields.path = await relative(result.path!)
      fields.duration = form.duration
    }
    if (form.proofFile) {
      const result = await dropboxUploader.upload(form.proofFile, `${MUSIC_FOLDER}/_licences/${form.proofFile.name}`, true, () => {})
      fields.licence_proof_path = await relative(result.path!)
    }
    if (form.id) must(await db.from('music_tracks').update(fields).eq('id', form.id))
    else emit('added', mustOne(await db.from('music_tracks').insert(fields as Row<'music_tracks'>).select('id').single()).id)
    await lib.reload()
  }, 'Track saved')
  saving.value = false
  if (ok) open.value = false
}

// --- find music in Openverse ------------------------------------------------------------------
const finding = ref(false)
const query = ref('')
const searching = ref(false)
const results = ref<OpenverseTrack[]>([])
const resultsPage = ref(1)
const pages = ref(0)
const importing = ref<string | null>(null)
const searched = ref(false)

async function search(pageNumber = 1) {
  if (!query.value.trim()) return
  searching.value = true
  await run(async () => {
    const found = await $fetch<{ tracks: OpenverseTrack[], page: number, pages: number }>('/api/music/search', { query: { q: query.value, page: pageNumber } })
    results.value = found.tracks
    resultsPage.value = found.page
    pages.value = found.pages
    searched.value = true
  })
  searching.value = false
}
const inLibrary = computed(() => new Set(lib.rows.value.map(row => row.source_url).filter(Boolean)))
async function importTrack(track: OpenverseTrack) {
  importing.value = track.id
  await run(async () => {
    const row = await $fetch<{ id: string }>('/api/music/import', { method: 'POST', body: { id: track.id } })
    emit('added', row.id)
    await lib.reload()
  }, `${track.title} added`)
  importing.value = null
}
</script>

<template>
  <div class="space-y-4">
    <LibraryToolbar
      v-model:search="lib.search.value"
      v-model:sort="lib.sort.value"
      v-model:show-archived="lib.showArchived.value"
      new-label="Upload a track"
      @create="edit()"
    >
      <template #actions>
        <UButton label="Find music" icon="i-lucide-search" color="neutral" variant="outline" @click="finding = true" />
      </template>
    </LibraryToolbar>

    <div v-if="lib.loading.value" class="flex items-center justify-center gap-2 rounded-lg border border-default px-4 py-10 text-sm text-muted">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      Loading…
    </div>
    <p v-else-if="!list.length" class="rounded-lg border border-default px-4 py-10 text-center text-sm text-muted">
      {{ lib.search.value || lib.showArchived.value ? 'Nothing matches.' : 'No music yet. Upload tracks you\'re licensed to use in ads, or find free ones (CC0 or public domain).' }}
    </p>

    <div v-else class="divide-y divide-default rounded-lg border border-default">
      <div v-for="row in page" :key="row.id" class="flex cursor-pointer items-center gap-3 px-4 py-3 hover:bg-elevated/50" @click="edit(row)">
        <UButton
          :icon="player.playing.value === row.id ? 'i-lucide-pause' : 'i-lucide-play'"
          :loading="player.loading.value === row.id"
          :color="player.playing.value === row.id ? 'primary' : 'neutral'"
          variant="soft"
          :aria-label="player.playing.value === row.id ? `Pause ${row.title}` : `Play ${row.title}`"
          @click.stop="player.toggle(row)"
        />
        <div class="min-w-0 flex-1">
          <p class="truncate font-medium text-highlighted">
            {{ row.title }}
            <UBadge v-if="row.archived" label="Archived" color="neutral" variant="subtle" size="sm" class="ml-2" />
          </p>
          <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span v-if="row.artist">{{ row.artist }} ·</span>
            <span>{{ trackLength(Number(row.duration)) }}</span>
            <UBadge :label="licenceLabel(row.licence)" :color="row.licence === 'licensed' ? 'neutral' : 'success'" variant="subtle" size="sm" />
            <UBadge v-if="row.source === 'openverse'" label="Openverse" color="neutral" variant="outline" size="sm" />
            <UButton label="Licence proof" icon="i-lucide-file-check" color="neutral" variant="link" size="xs" class="p-0" @click.stop="proof(row)" />
            <UBadge v-for="tag in row.tags" :key="tag" :label="tag" color="neutral" variant="outline" size="sm" />
          </div>
        </div>
        <LibraryRowActions noun="track" :archived="row.archived" @archive="lib.setArchived(row, $event)" />
      </div>
    </div>

    <ListPager v-model:page="lib.page.value" :total="list.length" :page-size="lib.pageSize" />

    <USlideover :open="open" :title="form.id ? 'Edit track' : 'Upload a track'" :ui="{ content: 'max-w-lg' }" @update:open="requestOpen">
      <template #body>
        <div class="space-y-5">
          <UFormField v-if="!form.id" label="Audio file" required :help="form.file ? `${form.file.name} · ${trackLength(form.duration)}` : 'mp3, m4a or wav'">
            <input type="file" accept="audio/*" class="block w-full text-sm" @change="pickFile">
          </UFormField>
          <UFormField label="Title" required>
            <UInput v-model="form.title" class="w-full" />
          </UFormField>
          <UFormField label="Artist">
            <UInput v-model="form.artist" class="w-full" />
          </UFormField>
          <UFormField label="Licence" help="It must allow paid ads with no attribution. Trending TikTok or Instagram sounds aren't licensed for ads.">
            <USelect v-model="form.licence" :items="licenceItems" class="w-full" />
          </UFormField>
          <template v-if="form.licence === 'licensed'">
            <UFormField label="Licence proof" :help="form.hasProof ? 'Proof is on file; add another to replace it.' : 'The licence, receipt or a screenshot of the terms. Or give a link below.'">
              <input type="file" accept="image/*,application/pdf" class="block w-full text-sm" @change="pickProof">
            </UFormField>
          </template>
          <UFormField :label="form.licence === 'licensed' ? 'Licence link' : 'Source page'" :error="isValidUrl(form.licence_url) ? (needsProof ? 'Add proof: a file or a link' : undefined) : 'Enter a valid link'">
            <UInput v-model="form.licence_url" type="url" icon="i-lucide-link" placeholder="https://" class="w-full" />
          </UFormField>
          <UFormField label="Tags" help="Mood, tempo or genre, to find it later">
            <UInputTags v-model="form.tags" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton label="Save track" :loading="saving" :disabled="!canSave" @click="save" />
      </template>
    </USlideover>

    <UModal v-model:open="finding" title="Find music" description="Free tracks from Openverse that are CC0 or public domain: free to use in paid ads, no attribution needed. Most are short pieces and loops, so check the length." :ui="{ content: 'max-w-2xl' }">
      <template #body>
        <form class="flex gap-2" @submit.prevent="search()">
          <UInput v-model="query" icon="i-lucide-search" placeholder="e.g. upbeat piano, chill lo-fi" class="flex-1" autofocus />
          <UButton type="submit" label="Search" :loading="searching" :disabled="!query.trim()" />
        </form>
        <p v-if="searched && !results.length" class="mt-4 text-center text-sm text-muted">
          Nothing long enough. Try other words.
        </p>
        <div v-else class="mt-4 divide-y divide-default">
          <div v-for="track in results" :key="track.id" class="space-y-2 py-3">
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <p class="truncate font-medium text-highlighted">
                  {{ track.title }}
                </p>
                <p class="text-xs text-muted">
                  {{ [track.artist, track.provider, trackLength(track.duration), MUSIC_LICENCES[track.licence].label].filter(Boolean).join(' · ') }}
                  · <ULink :to="track.source_url" target="_blank" class="underline">source</ULink>
                </p>
              </div>
              <UButton
                :label="inLibrary.has(track.source_url) ? 'In Music' : 'Add'"
                :icon="inLibrary.has(track.source_url) ? 'i-lucide-check' : 'i-lucide-plus'"
                size="sm"
                :disabled="inLibrary.has(track.source_url) || (!!importing && importing !== track.id)"
                :loading="importing === track.id"
                @click="importTrack(track)"
              />
            </div>
            <audio :src="track.url" controls preload="none" class="h-8 w-full" />
          </div>
        </div>
        <div v-if="pages > 1" class="mt-3 flex items-center justify-center gap-2">
          <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" :disabled="resultsPage <= 1 || searching" aria-label="Previous" @click="search(resultsPage - 1)" />
          <span class="text-sm text-muted">{{ resultsPage }} of {{ pages }}</span>
          <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" :disabled="resultsPage >= pages || searching" aria-label="Next" @click="search(resultsPage + 1)" />
        </div>
      </template>
    </UModal>
  </div>
</template>
