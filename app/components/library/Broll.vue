<script setup lang="ts">
import type { Row } from '#shared/types/models'

// B-roll libraries (spec "B-roll libraries"): b-roll that outlives its shoot. Each Live shoot's
// edited b-roll is copied into its product's library, or the general one when the product isn't
// in it, so later shoots can use it instead of filming it again. Here the team browses them,
// previews a clip, says which channels may use it (its own, or any: hands only, a neutral pack
// shot), fixes a clip's tags (its description, beats and features: what later shoots match it on)
// and archives what shouldn't be used. Clips are never deleted: recipes may still play them.
const db = useDb()
const run = useAction()
const toast = useToast()
const { isAdmin } = useAccess()
const { products, channels, features, formats, productOf, featureOptions, productOptions, channelOptions: activeChannels } = useRefData()

type Clip = Row<'broll_library'>
const rows = ref<Clip[]>([])
const shootCodes = ref(new Map<string, string>())
const loading = ref(true)
async function load() {
  loading.value = true
  const [clips, shoots] = await Promise.all([
    db.from('broll_library').select('*').order('created_at', { ascending: false }),
    db.from('shoots').select('id, code')
  ])
  rows.value = must(clips) ?? []
  shootCodes.value = new Map((must(shoots) ?? []).map(shoot => [shoot.id, shoot.code]))
  loading.value = false
}
onMounted(load)

// --- filters ---------------------------------------------------------------------------------
const search = ref('')
const library = ref('all')
const channel = ref('all')
const showArchived = ref(false)
const libraryOptions = computed(() => [
  { label: 'Every library', value: 'all' },
  { label: 'General (no product)', value: 'general' },
  ...products.value
    .filter(product => rows.value.some(row => row.product_id === product.id))
    .map(product => ({ label: `${product.brand.name} — ${product.name}`, value: product.id }))
])
const channelOptions = computed(() => [
  { label: 'Every channel', value: 'all' },
  ...channels.value.filter(entry => rows.value.some(row => row.channel_id === entry.id)).map(entry => ({ label: entry.name, value: entry.id }))
])
const featureName = (id: string) => features.value.find(feature => feature.id === id)?.name ?? 'a removed feature'
const channelName = (id: string | null) => channels.value.find(entry => entry.id === id)?.name ?? null
const visible = computed(() => rows.value.filter(row =>
  (showArchived.value || !row.archived)
  && (library.value === 'all' || (library.value === 'general' ? !row.product_id : row.product_id === library.value))
  && (channel.value === 'all' || row.channel_id === channel.value || row.any_channel)
  && (!search.value.trim() || `${row.description} ${row.sections.join(' ')} ${row.feature_ids.map(featureName).join(' ')}`.toLowerCase().includes(search.value.trim().toLowerCase()))))
const page = ref(1)
const pageSize = 25
const pageRows = computed(() => visible.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch([search, library, channel, showArchived], () => { page.value = 1 })

const libraryLabel = (row: Clip) => {
  const product = productOf(row.product_id)
  return row.product_id ? product ? product.name : 'A removed product' : 'General'
}
const seconds = (value: number | null) => value === null ? null : `${Math.round(Number(value) * 10) / 10}s`

// --- changes ---------------------------------------------------------------------------------
async function save(row: Clip, patch: Partial<Pick<Clip, 'any_channel' | 'archived' | 'description' | 'sections' | 'feature_ids'>>) {
  await run(async () => {
    must(await db.from('broll_library').update(patch).eq('id', row.id))
    Object.assign(row, patch)
  })
}
// --- fixing a clip's tags --------------------------------------------------------------------
// The description, beats (sections: a format beat's slug, or "general" for product shots) and
// features are what later shoots match a clip on (libraryMatches), so a vague or wrong tag hides it.
const editing = ref<Clip | null>(null)
const draft = reactive({ description: '', sections: [] as string[], feature_ids: [] as string[] })
function edit(row: Clip) {
  editing.value = row
  Object.assign(draft, { description: row.description, sections: [...row.sections], feature_ids: [...row.feature_ids] })
}
const sectionOptions = computed(() => [...new Set([
  'general',
  ...formats.value.flatMap(format => format.beats.map(beat => slugify(beat))),
  ...rows.value.flatMap(row => row.sections),
  ...draft.sections
].filter(Boolean))].sort((a, b) => a.localeCompare(b)))
function setSections(value: string[]) {
  draft.sections = [...new Set(value.map(entry => slugify(entry)).filter(Boolean))]
}
function addSection(value: string) {
  setSections([...draft.sections, value])
}
// features belong to a product: a general clip has none (it plays under generic shots only)
const editFeatures = computed(() => editing.value?.product_id ? featureOptions(editing.value.product_id) : [])
const saving = ref(false)
async function saveTags() {
  const row = editing.value
  if (!row) return
  const description = draft.description.trim()
  if (!description) {
    toast.add({ title: 'Describe the clip', description: 'Later shoots match clips on their description.', color: 'warning' })
    return
  }
  saving.value = true
  try {
    await save(row, { description, sections: draft.sections, feature_ids: row.product_id ? draft.feature_ids : [] })
    editing.value = null
  } finally {
    saving.value = false
  }
}

// --- uploading the team's own clips -----------------------------------------------------------
// B-roll filmed outside a shoot (stock the team owns, an old shoot's footage) goes straight into a
// library: only its raw file, at `<library>/raw/<channel or any>/UP<date>_<file>`. Its edited path
// is where Klip will write the edit: the first shoot that uses the clip has Klip edit it from the
// raw file (docs/contract.md §6b: a missing edit is made from raw_file).
const uploadOpen = ref(false)
const upload = reactive({
  library: 'general',
  channel: 'any',
  description: '',
  sections: [] as string[],
  feature_ids: [] as string[],
  files: [] as File[]
})
const uploading = ref(false)
const progress = ref(new Map<string, number | 'done' | 'skipped' | 'failed'>())
const uploadLibraryOptions = computed(() => [{ label: 'General (no product in it)', value: 'general' }, ...productOptions.value])
const uploadChannelOptions = computed(() => [{ label: 'Any channel (hands only, a neutral shot)', value: 'any' }, ...activeChannels.value])
const uploadFeatures = computed(() => upload.library === 'general' ? [] : featureOptions(upload.library))
watch(() => upload.library, () => { upload.feature_ids = [] })
function openUpload() {
  Object.assign(upload, { description: '', sections: [], feature_ids: [], files: [] })
  progress.value = new Map()
  uploadOpen.value = true
}
function pickFiles(event: Event) {
  const input = event.target as HTMLInputElement
  upload.files = [...(input.files ?? [])].filter(file => file.type.startsWith('video/') || /\.(mov|mp4|m4v|webm)$/i.test(file.name))
  progress.value = new Map()
}
function setUploadSections(value: string[]) {
  upload.sections = [...new Set(value.map(entry => slugify(entry)).filter(Boolean))]
}
const fileState = (file: File) => {
  const state = progress.value.get(file.name)
  if (state === undefined) return ''
  if (typeof state === 'number') return `${Math.round(state * 100)}%`
  return { done: 'In the library', skipped: 'Already in the library', failed: 'Failed' }[state]
}
const setProgress = (file: File, state: number | 'done' | 'skipped' | 'failed') => {
  progress.value = new Map(progress.value).set(file.name, state)
}

async function uploadClips() {
  const description = upload.description.trim()
  if (!description) {
    toast.add({ title: 'Describe the clips', description: 'Later shoots match clips on their description.', color: 'warning' })
    return
  }
  if (!upload.files.length) return
  const product = upload.library === 'general' ? null : productOf(upload.library)
  if (upload.library !== 'general' && !product) return
  const channelRow = upload.channel === 'any' ? null : channels.value.find(entry => entry.id === upload.channel)
  const library = product ? productBrollLibrary(product.brand.slug, product.slug) : GENERAL_BROLL_LIBRARY
  const folder = channelRow?.slug ?? 'any'
  const stamp = `UP${new Date().toISOString().slice(2, 10).replaceAll('-', '')}`
  uploading.value = true
  let added = 0
  try {
    const root = (await dropboxRoot()).toLowerCase()
    const relative = (path: string) => path.toLowerCase().startsWith(`${root}/`) ? path.slice(root.length + 1) : path
    for (const file of upload.files) {
      if (progress.value.get(file.name) === 'done') continue
      try {
        setProgress(file, 0)
        // the same file already in a library (from a shoot or an earlier upload): don't add it twice
        const hash = await dropboxContentHash(file)
        if (rows.value.some(row => row.raw_content_hash === hash || row.content_hash === hash)) {
          setProgress(file, 'skipped')
          continue
        }
        const duration = (await measureVideo(file).catch(() => null))?.duration ?? null
        const name = file.name.replace(/[^\w.-]+/g, '_')
        const result = await dropboxUploader.upload(file, libraryClipPath(library, 'raw', folder, stamp, name), true, value => setProgress(file, value))
        const rawPath = relative(result.path ?? '')
        // Klip names the edit for the raw file's stem, as an mp4, in the edited folder beside raw
        // (Dropbox may have numbered it, "… (1).mov", when the name was taken)
        const landed = rawPath.split('/').pop()!.replace(/\.[^.]+$/, '')
        const editedPath = `${library}/edited/${folder}/${landed}.mp4`
        const row = must(await db.from('broll_library').insert({
          product_id: product?.id ?? null,
          channel_id: channelRow?.id ?? null,
          any_channel: !channelRow,
          edited_path: editedPath,
          raw_path: rawPath,
          description,
          sections: upload.sections,
          feature_ids: product ? upload.feature_ids : [],
          product_visible: !!product,
          duration: duration === null ? null : Math.round(duration * 10) / 10,
          raw_content_hash: hash
        }).select('*').single())
        if (row) rows.value.unshift(row)
        setProgress(file, 'done')
        added++
      } catch (error) {
        setProgress(file, 'failed')
        toast.add({ title: `${file.name} didn't upload`, description: error instanceof Error ? error.message : 'Try again.', color: 'error' })
      }
    }
  } finally {
    uploading.value = false
  }
  if (added) toast.add({ title: added === 1 ? 'Clip added to the library' : `${added} clips added to the library`, description: 'Klip edits each one the first time a shoot uses it.', color: 'success' })
  if ([...progress.value.values()].every(state => state === 'done' || state === 'skipped')) uploadOpen.value = false
}

// --- earlier b-roll: Live shoots from before the libraries, and footage from before Kreate ---
const backfillOpen = ref(false)

const opening = ref<string | null>(null)
async function view(row: Clip) {
  opening.value = row.id
  try {
    const root = await dropboxRoot()
    // a clip from a shoot, or one Klip has edited, has its edit; an uploaded or brought-in clip has
    // none until a shoot uses it: show its raw file straight away (and the other one if that's missing)
    const edited = !!row.source_shoot_id || !!row.edit_version || !row.raw_path
    const [first, second] = edited ? [row.edited_path, row.raw_path] : [row.raw_path!, row.edited_path]
    const url = await dropboxViewLink(`${root}/${first}`).catch((error) => {
      if (!second) throw error
      return dropboxViewLink(`${root}/${second}`)
    })
    window.open(url, '_blank', 'noopener')
  } catch {
    toast.add({ title: 'Couldn\'t open it in Dropbox', description: 'It may have been moved or the Dropbox connection needs a look (Settings → Dropbox).', color: 'warning' })
  } finally {
    opening.value = null
  }
}
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-muted">
      Every Live shoot's b-roll comes here: into its product's library, or the general one when the product isn't in it. The team can also upload clips it already has. Later shoots can use it instead of filming it again. A clip is only used on the channel that filmed it unless it's marked for any channel (hands only, a neutral pack shot).
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <UInput v-model="search" icon="i-lucide-search" placeholder="Search b-roll" class="w-full sm:w-64" />
      <USelect v-model="library" :items="libraryOptions" class="w-56" />
      <USelect v-model="channel" :items="channelOptions" class="w-44" />
      <USwitch v-model="showArchived" label="Archived" />
      <UButton v-if="isAdmin" icon="i-lucide-history" label="Bring in earlier b-roll" color="neutral" variant="subtle" class="sm:ml-auto" @click="backfillOpen = true" />
      <UButton v-if="isAdmin" icon="i-lucide-upload" label="Upload clips" @click="openUpload" />
    </div>

    <div v-if="loading" class="py-8 text-center text-sm text-muted">
      Loading…
    </div>
    <div v-else-if="!visible.length" class="rounded-lg border border-dashed border-default px-4 py-8 text-center">
      <UIcon name="i-lucide-library" class="mx-auto size-6 text-dimmed" />
      <p class="mt-2 text-sm font-medium text-highlighted">
        {{ rows.length ? 'No clips match' : 'No b-roll in the library yet' }}
      </p>
      <p class="mt-1 text-sm text-muted">
        {{ rows.length ? 'Try another library, channel or search.' : 'A shoot\'s b-roll comes here when it goes Live, or upload clips you already have.' }}
      </p>
    </div>
    <ul v-else class="divide-y divide-default rounded-lg border border-default">
      <li v-for="row in pageRows" :key="row.id" class="flex flex-wrap items-start gap-3 px-4 py-3" :class="{ 'opacity-60': row.archived }">
        <div class="min-w-0 flex-1 space-y-1">
          <p class="text-sm text-highlighted">
            {{ row.description || 'No description' }}
          </p>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge :label="libraryLabel(row)" :icon="row.product_id ? 'i-lucide-package' : 'i-lucide-globe'" color="neutral" variant="subtle" size="sm" />
            <UBadge v-for="section in row.sections" :key="section" :label="section" color="neutral" variant="outline" size="sm" />
            <UBadge v-for="feature in row.feature_ids" :key="feature" :label="featureName(feature)" icon="i-lucide-sparkles" color="primary" variant="subtle" size="sm" />
            <span class="text-xs text-muted">
              <template v-if="channelName(row.channel_id)">{{ channelName(row.channel_id) }}</template>
              <template v-if="row.source_shoot_id && shootCodes.get(row.source_shoot_id)"> · {{ shootCodes.get(row.source_shoot_id) }}</template>
              <template v-if="!row.source_shoot_id"> · Uploaded</template>
              <template v-if="seconds(row.duration)"> · {{ seconds(row.duration) }}</template>
            </span>
            <UBadge v-if="row.archived" label="Archived" color="neutral" variant="subtle" size="sm" />
          </div>
        </div>
        <div class="flex items-center gap-2">
          <USwitch
            :model-value="row.any_channel"
            label="Any channel"
            :disabled="!isAdmin"
            @update:model-value="save(row, { any_channel: $event })"
          />
          <UButton icon="i-lucide-play" label="View" size="xs" color="neutral" variant="subtle" :loading="opening === row.id" @click="view(row)" />
          <UButton v-if="isAdmin" icon="i-lucide-tag" label="Edit" size="xs" color="neutral" variant="subtle" title="Fix its description, beats and features" @click="edit(row)" />
          <UButton
            v-if="isAdmin"
            :icon="row.archived ? 'i-lucide-archive-restore' : 'i-lucide-archive'"
            size="xs"
            color="neutral"
            variant="ghost"
            :aria-label="row.archived ? 'Restore this clip' : 'Archive this clip'"
            :title="row.archived ? 'Restore: later shoots can use it again' : 'Archive: later shoots won\'t use it (it stays in Dropbox for recipes that already play it)'"
            @click="save(row, { archived: !row.archived })"
          />
        </div>
      </li>
    </ul>
    <ListPager v-model:page="page" :total="visible.length" :page-size="pageSize" />

    <USlideover v-model:open="uploadOpen" title="Upload b-roll" description="Clips you already have, for later shoots to use instead of filming them. Klip edits each one the first time a shoot uses it." :dismissible="!uploading" :ui="{ content: 'max-w-lg' }">
      <template #body>
        <div class="space-y-4">
          <UFormField label="Clips" required help="Vertical video (9:16). Several at once is fine: they all get the tags below.">
            <input type="file" accept="video/*,.mov,.mp4,.m4v" multiple :disabled="uploading" class="block w-full text-sm" @change="pickFiles">
          </UFormField>
          <ul v-if="upload.files.length" class="divide-y divide-default rounded-md border border-default text-sm">
            <li v-for="file in upload.files" :key="file.name" class="flex items-center justify-between gap-2 px-3 py-1.5">
              <span class="truncate">{{ file.name }}</span>
              <span class="shrink-0 text-xs text-muted">{{ fileState(file) }}</span>
            </li>
          </ul>
          <UFormField label="Library" help="A product's library when the product is in the clips; general when it isn't (usable for any product).">
            <USelectMenu v-model="upload.library" :items="uploadLibraryOptions" value-key="value" class="w-full" :disabled="uploading" />
          </UFormField>
          <UFormField label="Channel" help="The channel it's for. Any channel only when nothing gives it away: hands only, a neutral shot.">
            <USelectMenu v-model="upload.channel" :items="uploadChannelOptions" value-key="value" class="w-full" :disabled="uploading" />
          </UFormField>
          <UFormField label="Description" required>
            <UTextarea v-model="upload.description" :rows="2" autoresize class="w-full" placeholder="What the clips show, e.g. pouring the powder into a glass of water" :disabled="uploading" />
          </UFormField>
          <UFormField label="Beats" help="The format beats it suits (problem, solution…), or general for product shots. Type to add one.">
            <UInputMenu
              :model-value="upload.sections"
              :items="sectionOptions"
              multiple
              create-item
              placeholder="Add beats…"
              class="w-full"
              :disabled="uploading"
              @update:model-value="setUploadSections"
              @create="setUploadSections([...upload.sections, $event])"
            />
          </UFormField>
          <UFormField v-if="upload.library !== 'general'" label="Features" help="None: a generic clip, usable under any of the product's VOs.">
            <USelectMenu v-model="upload.feature_ids" :items="uploadFeatures" value-key="value" multiple placeholder="Generic (no feature)" class="w-full" :disabled="uploading" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" :disabled="uploading" @click="uploadOpen = false" />
          <UButton :label="upload.files.length > 1 ? `Upload ${upload.files.length} clips` : 'Upload'" icon="i-lucide-upload" :loading="uploading" :disabled="!upload.files.length" @click="uploadClips" />
        </div>
      </template>
    </USlideover>

    <LibraryBrollBackfill v-model:open="backfillOpen" @added="load" />

    <UModal
      :open="!!editing"
      title="Edit clip tags"
      description="Later shoots find a clip by these: its description, the beats it suits and the features it shows."
      @update:open="!$event && (editing = null)"
    >
      <template #body>
        <div class="space-y-4">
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
              @create="addSection"
            />
          </UFormField>
          <UFormField v-if="editing?.product_id" label="Features" help="None: a generic clip, usable under any of the product's VOs. With features: only shots for one of them, or generic ones.">
            <USelectMenu v-model="draft.feature_ids" :items="editFeatures" value-key="value" multiple placeholder="Generic (no feature)" class="w-full" />
          </UFormField>
          <p v-else class="text-sm text-muted">
            A general clip has no product, so it has no features: it goes under generic shots for any product.
          </p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="editing = null" />
          <UButton label="Save" :loading="saving" @click="saveTags" />
        </div>
      </template>
    </UModal>
  </div>
</template>
