<script setup lang="ts">
import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { Score } from '#shared/utils/batchLoop'
import type { TextElementKind } from '#shared/utils/textRecipes'
import type { BatchRow, BatchStatus } from '~/composables/useBatchLoop'
import type { TextBatchLoop } from '~/composables/useTextBatchLoop'

// A Live shoot's text video batches (docs/contract.md §7b), apart from talking videos': TB01, TB02…
// go batched → rendering (Klip) → submitted → measured. Making one rewrites recipes.json (text
// recipes beside the structured ones) and writes batches/TB01.json (+ CSV) and renders/TB01/<channel>/.
// Klip before version 8 can't render text recipes, so a batch is only made once edited/_klip.json says
// 8 or later. The batch's size is the shoot's batch size (the share of its recipes each batch submits).
const props = defineProps<{ bundle: LoadedShoot, loop: TextBatchLoop }>()
const emit = defineEmits<{ changed: [] }>()

const db = useDb()
const { isAdmin } = useAccess()
const run = useAction()
const toast = useToast()
const dropbox = useDropbox()
const { confirmDialog } = useConfirm()
const shoot = computed(() => props.bundle.shoot)
const base = computed(() => shootFolder(props.bundle))
const loop = props.loop
const { batches, recipes, batched, records, canBatch } = loop

const size = computed(() => batchSize(recipes.value.length, Number(shoot.value.submission_rate) || 0))
const nextCode = computed(() => nextTextBatchCode(batches.value.map(batch => batch.code)))
const anyWinner = computed(() => [...records.value.values()].some(record => record.winners > 0 && !record.dropped))
const preview = computed(() => pickTextBatch(recipes.value, { size: size.value, exclude: batched.value, records: records.value }))
const waitingOn = computed(() => batches.value.filter(batch => batch.status !== 'measured').map(batch => batch.code))
const usedPct = computed(() => Math.round(loop.used.value * 100))

/** Klip's version, from its index: text recipes need 8 or later */
async function klipVersion(): Promise<number | null> {
  const text = await dropboxReadText(`${base.value}/edited/_klip.json`).catch(() => null)
  if (!text) return null
  try {
    const version = Number((JSON.parse(text) as { schema_version?: unknown }).schema_version)
    return Number.isFinite(version) ? version : null
  } catch {
    return null
  }
}

const generating = ref(false)
async function generate() {
  const status = await dropbox.refresh().catch(() => null)
  if (!status?.connected) {
    toast.add({ title: 'Dropbox isn\'t connected', description: 'Someone on the team can connect it in Settings → Dropbox.', color: 'warning', icon: 'i-lucide-cloud-off' })
    return
  }
  generating.value = true
  const code = nextCode.value
  const chosen = textBatchOrder(preview.value.recipes)
  const ok = await run(async () => {
    if (!canBatch.value) throw new Error(`Measure ${waitingOn.value.join(', ')} first`)
    if (!chosen.length) throw new Error('Nothing left to batch: every text video has been batched or has a dropped element')
    const version = await klipVersion()
    if ((version ?? 0) < TEXT_KLIP_VERSION) {
      throw new Error(`Klip ${version ? `version ${version}` : 'on this shoot'} can't render text videos yet: update Klip to version ${TEXT_KLIP_VERSION}, let it edit the shoot again (so edited/_klip.json says ${TEXT_KLIP_VERSION}), then make the batch`)
    }
    const manifest = loop.manifest.value!
    // every recipe as Kreate builds them now (the same ids): structured and text
    await writeRecipesFile(base.value, shoot.value.code, manifest, undefined, recipes.value)
    await dropboxUploader.writeText(`${base.value}/batches/${code}.json`, JSON.stringify({
      // the same shape as a talking video batch (B##): the recipes are text recipes in ../recipes.json
      schema_version: 9,
      shoot: shoot.value.code,
      batch: code,
      manifest_version: manifest.version,
      generated_at: new Date().toISOString(),
      recipes_file: 'recipes.json',
      renders_folder: `renders/${code}`,
      recipes: chosen.map(recipe => recipe.id)
    }, null, 2))
    await dropboxUploader.writeText(`${base.value}/batches/${code}.csv`, textBatchCsv(chosen))
    for (const channel of new Set(chosen.map(recipe => recipe.channel))) await dropboxEnsureFolder(`${base.value}/${renderFolder(code, channel)}`)
    must(await db.from('shoot_shortlists').insert({
      shoot_id: shoot.value.id,
      code,
      medium: 'text',
      size: chosen.length,
      entry_ids: chosen.map(recipe => recipe.id),
      manifest_version: manifest.version
    }))
  }, `${code}: ${chosen.length} text video${chosen.length === 1 ? '' : 's'} batched`)
  generating.value = false
  if (ok) await loop.load()
}

async function advance(batch: BatchRow, status: BatchStatus) {
  await run(() => loop.setStatus(batch, status), `${batch.code}: ${BATCH_STATUS_LABELS[status]}`)
}

// --- undo and reset (text batches only) ------------------------------------------------------
const undoing = ref(false)
const latest = computed(() => batches.value.at(-1) ?? null)
async function removeFiles(codes: string[]) {
  const failed: string[] = []
  for (const code of codes) {
    for (const path of [`${base.value}/batches/${code}.json`, `${base.value}/batches/${code}.csv`, `${base.value}/renders/${code}`]) {
      await dropboxUploader.remove(path, true).catch(() => failed.push(path))
    }
  }
  if (failed.length) toast.add({ title: 'Some files are still in Dropbox', description: `Delete them by hand: ${failed.join(', ')}`, color: 'warning', icon: 'i-lucide-cloud-alert', duration: 0 })
}
async function undoLatest() {
  const batch = latest.value
  if (!batch || !(await confirmDialog({
    title: `Undo ${batch.code}?`,
    description: `${batch.code} and its scores are deleted, and its ${batch.size} text video${batch.size === 1 ? '' : 's'} can be batched again. Its batch files and renders/${batch.code}/ folder go to Dropbox's deleted files.`,
    confirmLabel: `Undo ${batch.code}`,
    danger: true
  }))) return
  undoing.value = true
  const ok = await run(async () => {
    const code = must(await db.rpc('undo_batch', { p_shoot_id: shoot.value.id, p_medium: 'text' })) as string
    await removeFiles([code])
  }, `${batch.code} undone`)
  undoing.value = false
  if (ok) {
    await loop.load()
    emit('changed')
  }
}
async function resetAll() {
  if (!batches.value.length || !(await confirmDialog({
    title: `Reset all ${batches.value.length} text batches?`,
    description: `${batches.value.map(batch => batch.code).join(', ')} and their scores are deleted, so text batching starts again from TB01. Other batches aren't touched.`,
    confirmLabel: 'Reset text batches',
    danger: true
  }))) return
  undoing.value = true
  const ok = await run(async () => {
    const codes = must(await db.rpc('reset_batches', { p_shoot_id: shoot.value.id, p_medium: 'text' })) as string[]
    await removeFiles(codes)
  }, 'Text batches reset: start again from TB01')
  undoing.value = false
  if (ok) {
    await loop.load()
    emit('changed')
  }
}

// --- measuring and elements ----------------------------------------------------------------
type TextElement = { kind: TextElementKind, key: string }
const id = (element: TextElement) => `${element.kind}:${element.key}`
const measuring = ref<BatchRow | null>(null)
const measureElements = computed(() => measuring.value ? textBatchElements(loop.batchRecipes(measuring.value)) : [])
const measureScores = computed(() => measuring.value ? loop.scoresOf(measuring.value) : new Map<string, Score>())
const unscored = computed(() => measureElements.value.filter(element => !measureScores.value.has(id(element))).length)
const grouped = (elements: TextElement[]) => TEXT_ELEMENT_KINDS
  .map(kind => ({ kind, elements: elements.filter(element => element.kind === kind) }))
  .filter(group => group.elements.length)
async function score(element: TextElement, value: Score) {
  if (!measuring.value) return
  const next = measureScores.value.get(id(element)) === value ? null : value
  await run(() => loop.setScore(measuring.value!, element.kind, element.key, next))
}
const savingMeasure = ref(false)
async function markMeasured() {
  if (!measuring.value || unscored.value) return
  savingMeasure.value = true
  const ok = await run(() => loop.setStatus(measuring.value!, 'measured'), `${measuring.value.code} measured: the next text batch is open`)
  savingMeasure.value = false
  if (ok) measuring.value = null
}

const elementsOpen = ref(false)
const allElements = computed(() => textBatchElements(recipes.value))
const stateOf = (element: TextElement) => elementState(records.value.get(id(element)))
const STATE_BADGE = {
  winner: { label: 'Winner', color: 'success' },
  tried: { label: 'Tried', color: 'neutral' },
  untried: { label: 'Untried', color: 'info' },
  dropped: { label: 'Dropped', color: 'error' }
} as const
async function toggleDrop(element: TextElement) {
  const record = records.value.get(id(element))
  const dropped = stateOf(element) === 'dropped'
  const auto = !!record && record.losers >= DROP_AFTER_LOSSES && record.winners === 0
  await run(() => loop.setDropped(element.kind, element.key, auto === !dropped ? null : !dropped))
}
const planText = computed(() => (loop.manifest.value?.plan as { text?: PlanText } | undefined)?.text ?? null)
function describe(element: TextElement): { title: string, detail: string } {
  switch (element.kind) {
    case 'hook':
    case 'text': {
      const text = planText.value?.texts.find(entry => entry.code === element.key)
      return { title: element.key, detail: Object.values(text?.lines ?? {})[0]?.map(line => line.text).join(' / ') ?? '' }
    }
    case 'text_format': return { title: element.key, detail: planText.value?.formats.find(format => format.code === element.key)?.name ?? '' }
    case 'track': {
      const track = recipes.value.find(recipe => recipe.music.path.endsWith(`/${element.key}`))?.track
      return { title: track ?? element.key, detail: '' }
    }
  }
}
const tally = (element: TextElement) => {
  const record = records.value.get(id(element))
  return record ? `${record.winners}W · ${record.mids}M · ${record.losers}L` : ''
}
const KIND_ICONS: Record<TextElementKind, string> = { hook: 'i-lucide-anchor', text: 'i-lucide-type', text_format: 'i-lucide-layout-template', track: 'i-lucide-music' }
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const NEXT: Partial<Record<BatchStatus, { status: BatchStatus, label: string, icon: string }>> = {
  batched: { status: 'rendering', label: 'Rendering', icon: 'i-lucide-clapperboard' },
  rendering: { status: 'submitted', label: 'Submitted', icon: 'i-lucide-send' }
}
</script>

<template>
  <div class="space-y-4">
    <UCard :ui="{ body: 'space-y-3' }">
      <div class="flex flex-wrap items-start gap-3">
        <UIcon name="i-lucide-type" class="mt-0.5 size-6 shrink-0 text-primary" />
        <div class="min-w-0 flex-1">
          <p class="font-medium text-highlighted">
            Next text batch: {{ nextCode }}
          </p>
          <p v-if="!recipes.length" class="text-sm text-muted">
            {{ loop.loading.value ? 'Loading the text videos…' : 'No text videos: the Live manifest made none.' }}
          </p>
          <p v-else-if="!canBatch" class="text-sm text-muted">
            Measure {{ waitingOn.join(', ') }} first.
          </p>
          <p v-else class="text-sm text-muted">
            {{ formatNumber(preview.recipes.length) }} video{{ preview.recipes.length === 1 ? '' : 's' }}, spread across text, formats, songs and channels{{ anyWinner ? ', winners first where tied' : '' }}.
            <template v-if="preview.dropped">
              {{ formatNumber(preview.dropped) }} left out for a dropped element.
            </template>
          </p>
        </div>
        <UButton
          v-if="isAdmin"
          :label="`Make ${nextCode}`"
          icon="i-lucide-sparkles"
          size="sm"
          :loading="generating"
          :disabled="!canBatch || !preview.recipes.length"
          @click="generate"
        />
      </div>
      <div v-if="recipes.length" class="space-y-1">
        <UProgress :model-value="usedPct" size="sm" />
        <p class="text-xs text-muted">
          {{ usedPct }}% of {{ formatNumber(recipes.length) }} text videos batched · {{ formatNumber(size) }} a batch (the shoot's batch size)
        </p>
      </div>
      <UAlert
        v-if="loop.missing.value.length"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        title="Some text videos couldn't be made"
        :description="loop.missing.value.join(' · ')"
      />
    </UCard>

    <ul v-if="batches.length" class="divide-y divide-default rounded-lg border border-default text-sm">
      <li v-for="batch in [...batches].reverse()" :key="batch.code" class="flex flex-wrap items-center gap-2 px-3 py-2">
        <span class="font-mono font-semibold text-highlighted">{{ batch.code }}</span>
        <UBadge :label="BATCH_STATUS_LABELS[batch.status]" :color="BATCH_STATUS_COLORS[batch.status]" variant="subtle" size="sm" />
        <span class="text-muted">{{ batch.size }} video{{ batch.size === 1 ? '' : 's' }}</span>
        <span class="ml-auto text-xs text-muted">{{ BATCH_STATUS_LABELS[batch.status] }} {{ when(batch.status_at) }}</span>
        <UButton
          v-if="isAdmin && NEXT[batch.status]"
          :label="`Mark ${NEXT[batch.status]!.label.toLowerCase()}`"
          :icon="NEXT[batch.status]!.icon"
          size="xs"
          color="neutral"
          variant="subtle"
          @click="advance(batch, NEXT[batch.status]!.status)"
        />
        <UButton
          v-else-if="isAdmin"
          :label="batch.status === 'measured' ? 'Scores' : 'Measure'"
          icon="i-lucide-gauge"
          size="xs"
          :color="batch.status === 'measured' ? 'neutral' : 'primary'"
          :variant="batch.status === 'measured' ? 'ghost' : 'solid'"
          @click="measuring = batch"
        />
        <UButton v-if="isAdmin && batch.id === latest?.id" label="Undo" icon="i-lucide-undo-2" size="xs" color="error" variant="ghost" :loading="undoing" @click="undoLatest" />
      </li>
      <li v-if="isAdmin && batches.length > 1" class="flex justify-end px-3 py-2">
        <UButton label="Reset text batches" icon="i-lucide-rotate-ccw" size="xs" color="error" variant="ghost" :loading="undoing" @click="resetAll" />
      </li>
    </ul>

    <UCard :ui="{ body: elementsOpen ? 'space-y-4' : 'hidden' }">
      <template #header>
        <button type="button" class="flex w-full items-center gap-2 text-left" :aria-expanded="elementsOpen" @click="elementsOpen = !elementsOpen">
          <UIcon name="i-lucide-chevron-right" class="size-4 text-muted transition-transform" :class="{ 'rotate-90': elementsOpen }" />
          <h2 class="flex-1 font-semibold text-highlighted">
            Text video elements
          </h2>
        </button>
      </template>
      <div v-for="group in grouped(allElements)" :key="group.kind" class="space-y-1">
        <p class="flex items-center gap-1.5 text-xs font-medium text-muted uppercase">
          <UIcon :name="KIND_ICONS[group.kind]" class="size-3.5" />
          {{ TEXT_ELEMENT_LABELS[group.kind] }}
        </p>
        <div v-for="element in group.elements" :key="id(element)" class="flex items-center gap-2 text-sm">
          <span class="w-28 shrink-0 truncate font-medium text-highlighted">{{ describe(element).title }}</span>
          <span class="min-w-0 flex-1 truncate text-muted">{{ describe(element).detail }}</span>
          <span class="text-xs text-dimmed tabular-nums">{{ tally(element) }}</span>
          <UBadge :label="STATE_BADGE[stateOf(element)].label" :color="STATE_BADGE[stateOf(element)].color" variant="subtle" size="sm" />
          <UButton
            v-if="isAdmin"
            :label="stateOf(element) === 'dropped' ? 'Keep' : 'Drop'"
            size="xs"
            :color="stateOf(element) === 'dropped' ? 'neutral' : 'error'"
            variant="ghost"
            @click="toggleDrop(element)"
          />
        </div>
      </div>
    </UCard>

    <UModal :open="!!measuring" :title="measuring ? `Measure ${measuring.code}` : ''" :ui="{ content: 'max-w-2xl' }" @update:open="open => { if (!open) measuring = null }">
      <template #body>
        <div class="space-y-4">
          <ul class="space-y-1 rounded-lg bg-elevated/50 p-3 text-sm">
            <li v-for="value in SCORES" :key="value">
              <span class="font-medium">{{ SCORE_GUIDE[value].label }}:</span>
              <span class="text-muted"> {{ SCORE_GUIDE[value].rule }}</span>
            </li>
          </ul>
          <div v-for="group in grouped(measureElements)" :key="group.kind" class="space-y-1">
            <p class="flex items-center gap-1.5 text-xs font-medium text-muted uppercase">
              <UIcon :name="KIND_ICONS[group.kind]" class="size-3.5" />
              {{ TEXT_ELEMENT_LABELS[group.kind] }}
            </p>
            <div v-for="element in group.elements" :key="id(element)" class="flex items-center gap-2 text-sm">
              <span class="w-28 shrink-0 truncate font-medium text-highlighted">{{ describe(element).title }}</span>
              <span class="min-w-0 flex-1 truncate text-muted">{{ describe(element).detail }}</span>
              <div class="flex shrink-0 gap-1">
                <UButton
                  v-for="value in SCORES"
                  :key="value"
                  :label="SCORE_GUIDE[value].label"
                  size="xs"
                  :color="measureScores.get(id(element)) === value ? (value === 'winner' ? 'success' : value === 'loser' ? 'error' : 'neutral') : 'neutral'"
                  :variant="measureScores.get(id(element)) === value ? 'solid' : 'ghost'"
                  @click="score(element, value)"
                />
              </div>
            </div>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full flex-wrap items-center justify-end gap-2">
          <span v-if="measuring?.status !== 'measured'" class="mr-auto text-xs text-muted">
            {{ unscored ? `${unscored} element${unscored === 1 ? '' : 's'} still to score` : 'Every element scored' }}
          </span>
          <UButton label="Close" color="neutral" variant="ghost" @click="measuring = null" />
          <UButton v-if="measuring?.status !== 'measured'" label="Mark measured" icon="i-lucide-gauge" :disabled="unscored > 0" :loading="savingMeasure" @click="markMeasured" />
        </div>
      </template>
    </UModal>
  </div>
</template>
