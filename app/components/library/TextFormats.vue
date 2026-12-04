<script setup lang="ts">
import type { Row } from '#shared/types/models'
import type { Json } from '#shared/types/database.types'
import { cleanTextShots, nextTextCode, parseTextShots, trackLength, type TextShot } from '#shared/utils/textVideos'

// Text video formats: the shots behind the text, in order (one or more; clips or stills), and the
// songs that suit it (docs/contract.md §7b). Shots are filmed per channel, like b-roll; a still never
// moves. Each recipe gets one of the format's songs, rotating through them.
const db = useDb()
const run = useAction()
const lib = useLibrary('text_formats', { text: row => `${row.code} ${row.name} ${row.description ?? ''} ${parseTextShots(row.shots).map(shot => shot.description).join(' ')}` })
const list = computed(() => lib.visible())
const page = computed(() => lib.paginate(list.value))

// the music library and each format's songs
const tracks = ref<Row<'music_tracks'>[]>([])
const songs = ref<Record<string, string[]>>({})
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
run(loadSongs)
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
      {{ lib.search.value || lib.showArchived.value ? 'Nothing matches.' : 'No text video formats yet. A format is the shots behind the text, in order, and the songs that suit it.' }}
    </p>

    <div v-else class="divide-y divide-default rounded-lg border border-default">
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
          <UFormField label="Songs" help="The songs that suit this format, from Music. Each video gets one, rotating through them, so pick a few that run longer than its videos.">
            <USelectMenu v-model="form.songs" :items="trackItems" value-key="value" multiple placeholder="Pick songs" class="w-full" />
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
  </div>
</template>
