<script setup lang="ts">
import type { Manifest } from '#shared/utils/manifest'

// Bringing in earlier b-roll (Joe, 2026-12-11): the team puts b-roll from before the libraries into
// the general library, every clip generic (no features) and tagged with the beats it was for, to be
// retagged over time. Two sources: Kreate's Live shoots whose b-roll isn't in a library yet (copied
// as Add to the library does), and footage from before Kreate in a Dropbox folder (copied in raw,
// as an upload is: Klip edits each clip the first time a shoot uses it). Nothing is moved or
// downloaded, and a file already in a library is skipped.
const emit = defineEmits<{ added: [] }>()
const open = defineModel<boolean>('open', { default: false })

const db = useDb()
const toast = useToast()
const { channels, formats, channelOptions } = useRefData()

// --- Kreate's Live shoots ---------------------------------------------------------------------
const missing = ref<{ id: string, code: string }[]>([])
const loadingShoots = ref(false)
async function loadMissing() {
  loadingShoots.value = true
  const [shoots, clips] = await Promise.all([
    db.from('shoots').select('id, code').eq('status', 'edited').order('code'),
    db.from('broll_library').select('source_shoot_id').not('source_shoot_id', 'is', null)
  ])
  const done = new Set((must(clips) ?? []).map(row => row.source_shoot_id))
  missing.value = (must(shoots) ?? []).filter(shoot => !done.has(shoot.id))
  loadingShoots.value = false
}
watch(open, (value) => { if (value) loadMissing() }, { immediate: true })

const shootState = ref(new Map<string, string>())
const addingShoots = ref(false)
async function addShoots() {
  addingShoots.value = true
  let total = 0
  for (const shoot of missing.value) {
    if (shootState.value.get(shoot.id)?.startsWith('In the library')) continue
    shootState.value = new Map(shootState.value).set(shoot.id, 'Copying…')
    try {
      const bundle = await loadShootBundle(db, shoot.code)
      const { data } = await db.from('shoot_manifests').select('data').eq('shoot_id', shoot.id).order('version', { ascending: false }).limit(1).maybeSingle()
      const manifest = data?.data as unknown as Manifest | undefined
      if (!bundle || !manifest?.clips?.some(clip => clip.kind === 'broll')) {
        shootState.value = new Map(shootState.value).set(shoot.id, 'No b-roll')
        continue
      }
      const added = await addShootBrollToLibrary(db, bundle, manifest, { general: true, generic: true })
      total += added
      shootState.value = new Map(shootState.value).set(shoot.id, `In the library (${added})`)
    } catch (error) {
      shootState.value = new Map(shootState.value).set(shoot.id, `Failed: ${(error as Error).message || 'Dropbox didn\'t answer'}`)
    }
  }
  addingShoots.value = false
  if (total) {
    toast.add({ title: `${total} clip${total === 1 ? '' : 's'} from earlier shoots in the general library`, color: 'success', icon: 'i-lucide-library' })
    emit('added')
  }
}

// --- footage from before Kreate ---------------------------------------------------------------
const folder = ref('')
const channel = ref('any')
const channelItems = computed(() => [{ label: 'Any channel (hands only, a neutral shot)', value: 'any' }, ...channelOptions.value])
const knownBeats = computed(() => [...new Set(formats.value.flatMap(format => format.beats))])
type Found = { path: string, contentHash: string | null, beats: string[], state: string }
const found = ref<Found[]>([])
const looking = ref(false)
const copying = ref(false)
const VIDEO = /\.(mov|mp4|m4v|webm)$/i
const cleanFolder = () => folder.value.trim().replace(/^\/+|\/+$/g, '')
async function look() {
  if (!cleanFolder()) return
  looking.value = true
  try {
    const [files, clips] = await Promise.all([
      dropboxListFiles(cleanFolder()),
      db.from('broll_library').select('content_hash, raw_content_hash')
    ])
    const known = new Set((must(clips) ?? []).flatMap(row => [row.content_hash, row.raw_content_hash]).filter(Boolean))
    found.value = files.filter(file => VIDEO.test(file.path)).map(file => ({
      path: file.path,
      contentHash: file.contentHash,
      beats: beatsFromFolders(file.path, knownBeats.value, slugify),
      state: file.contentHash && known.has(file.contentHash) ? 'Already in a library' : ''
    }))
    if (!files.length) toast.add({ title: 'Nothing there', description: 'Check the folder: it\'s a path inside the Kreate Dropbox folder.', color: 'warning' })
  } catch (error) {
    toast.add({ title: 'Couldn\'t read that folder', description: (error as Error).message || 'Check the Dropbox connection (Settings → Dropbox).', color: 'error' })
  } finally {
    looking.value = false
  }
}
const toCopy = computed(() => found.value.filter(file => !file.state))
async function copyFootage() {
  const channelRow = channel.value === 'any' ? null : channels.value.find(entry => entry.id === channel.value) ?? null
  const into = channelRow?.slug ?? 'any'
  const stamp = `OLD${new Date().toISOString().slice(2, 10).replaceAll('-', '')}`
  const root = (await dropboxRoot()).toLowerCase()
  const relative = (path: string) => path.toLowerCase().startsWith(`${root}/`) ? path.slice(root.length + 1) : path
  copying.value = true
  let added = 0
  for (const file of found.value) {
    if (file.state) continue
    file.state = 'Copying…'
    try {
      const name = file.path.split('/').pop()!.replace(/[^\w.-]+/g, '_')
      const copied = await dropboxCopyFile(`${cleanFolder()}/${file.path}`, libraryClipPath(GENERAL_BROLL_LIBRARY, 'raw', into, stamp, name))
      const rawPath = relative(copied.path)
      // Klip names the edit for the raw file's stem, as an mp4, in the edited folder beside raw
      const stem = rawPath.split('/').pop()!.replace(/\.[^.]+$/, '')
      must(await db.from('broll_library').insert({
        product_id: null,
        channel_id: channelRow?.id ?? null,
        any_channel: !channelRow,
        edited_path: `${GENERAL_BROLL_LIBRARY}/edited/${into}/${stem}.mp4`,
        raw_path: rawPath,
        description: descriptionFromPath(file.path),
        sections: file.beats,
        feature_ids: [],
        product_visible: false,
        raw_content_hash: copied.contentHash ?? file.contentHash
      }))
      file.state = 'In the library'
      added++
    } catch (error) {
      file.state = `Failed: ${(error as Error).message || 'try again'}`
    }
  }
  copying.value = false
  if (added) {
    toast.add({ title: `${added} clip${added === 1 ? '' : 's'} in the general library`, description: 'Klip edits each one the first time a shoot uses it.', color: 'success', icon: 'i-lucide-library' })
    emit('added')
  }
}
const busy = computed(() => addingShoots.value || copying.value || looking.value)
</script>

<template>
  <USlideover v-model:open="open" title="Bring in earlier b-roll" description="Into the general library, every clip generic and tagged with the beats it was for. Retag them over time in this list." :dismissible="!busy" :ui="{ content: 'max-w-xl' }">
    <template #body>
      <div class="space-y-6">
        <section class="space-y-2">
          <h3 class="font-medium text-highlighted">
            Kreate's Live shoots
          </h3>
          <p class="text-sm text-muted">
            Live shoots whose b-roll isn't in a library yet. Their edited clips (and raw files) are copied, tagged with the beats they were filmed for.
          </p>
          <p v-if="loadingShoots" class="text-sm text-muted">
            Looking…
          </p>
          <p v-else-if="!missing.length" class="text-sm text-muted">
            Every Live shoot's b-roll is in a library already.
          </p>
          <template v-else>
            <ul class="divide-y divide-default rounded-md border border-default text-sm">
              <li v-for="shoot in missing" :key="shoot.id" class="flex items-center justify-between gap-2 px-3 py-1.5">
                <span class="font-mono">{{ shoot.code }}</span>
                <span class="truncate text-xs text-muted">{{ shootState.get(shoot.id) }}</span>
              </li>
            </ul>
            <UButton :label="`Add ${missing.length} shoot${missing.length === 1 ? '\'s' : 's\''} b-roll`" icon="i-lucide-library" :loading="addingShoots" :disabled="busy" @click="addShoots" />
          </template>
        </section>

        <section class="space-y-3 border-t border-default pt-4">
          <h3 class="font-medium text-highlighted">
            Footage from before Kreate
          </h3>
          <p class="text-sm text-muted">
            Every video under a Dropbox folder is copied in raw (the folder stays as it is). A folder named after a beat (problem, solution…) tags the clips in it with that beat. Its file and folder names become its description.
          </p>
          <UFormField label="Folder" help="A path inside the Kreate Dropbox folder, e.g. topdog/old-shoots/2025-06">
            <div class="flex gap-2">
              <UInput v-model="folder" placeholder="topdog/old-shoots" class="min-w-0 flex-1 font-mono" :disabled="busy" @keydown.enter="look" />
              <UButton label="Look" color="neutral" variant="subtle" :loading="looking" :disabled="busy || !folder.trim()" @click="look" />
            </div>
          </UFormField>
          <UFormField label="Filmed for" help="The channel it shows. Any channel only when nothing gives it away: hands only, a neutral shot.">
            <USelectMenu v-model="channel" :items="channelItems" value-key="value" class="w-full" :disabled="busy" />
          </UFormField>
          <template v-if="found.length">
            <ul class="max-h-72 divide-y divide-default overflow-y-auto rounded-md border border-default text-sm">
              <li v-for="file in found" :key="file.path" class="flex items-center justify-between gap-2 px-3 py-1.5">
                <span class="min-w-0 truncate" :title="file.path">{{ file.path }}</span>
                <span class="flex shrink-0 items-center gap-1">
                  <UBadge v-for="beat in file.beats" :key="beat" :label="beat" color="neutral" variant="outline" size="sm" />
                  <span class="text-xs text-muted">{{ file.state }}</span>
                </span>
              </li>
            </ul>
            <UButton :label="`Copy ${toCopy.length} clip${toCopy.length === 1 ? '' : 's'} in`" icon="i-lucide-copy" :loading="copying" :disabled="busy || !toCopy.length" @click="copyFootage" />
          </template>
        </section>
      </div>
    </template>
  </USlideover>
</template>
