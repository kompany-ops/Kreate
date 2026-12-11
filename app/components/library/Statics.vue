<script setup lang="ts">
import type { Row } from '#shared/types/models'
import type { CatalogueFormat } from '#shared/utils/kanvasCatalogue'

// Statics: Kanvas's catalogue of tested static ad formats (docs/contract-kanvas.md §9, Joe
// 2026-12-11). An organisation turns on the ones it uses; shoots add them from here and write their
// copy for the shoot's product. Nobody makes or proposes formats: a new one comes when Kanvas has
// tested it. Turning one off stops new shoots using it; shoots that have it keep it.
const db = useDb()
const run = useAction()
const { isAdmin } = useAccess()
const tryer = useTemplateRef<{ open: (row: Row<'static_formats'>) => void }>('tryer')

const rows = shallowRef<Row<'static_formats'>[]>([])
const usage = ref<Record<string, number>>({})
const loading = ref(true)
async function load() {
  const [formats, links] = await Promise.all([
    db.from('static_formats').select('*').order('code'),
    db.from('shoot_static_formats').select('static_format_id')
  ])
  rows.value = must(formats) ?? []
  const counts: Record<string, number> = {}
  for (const row of must(links) ?? []) counts[row.static_format_id] = (counts[row.static_format_id] ?? 0) + 1
  usage.value = counts
  loading.value = false
}
run(load)

const rowOf = (format: CatalogueFormat) => rows.value.find(row => row.catalogue_id === format.id) ?? null
const isOn = (format: CatalogueFormat) => !!rowOf(format) && !rowOf(format)!.archived
/** formats from before the catalogue: archived, untested */
const untested = computed(() => rows.value.filter(row => !row.catalogue_id))

const busy = ref<string | null>(null)
async function setOn(format: CatalogueFormat, on: boolean) {
  busy.value = format.id
  await run(async () => {
    if (on) {
      await turnOnCatalogueFormat(db, format.id, async () => {
        const response = await fetch(catalogueExampleUrl(format))
        return response.ok ? await response.blob() : null
      })
    } else {
      await turnOffCatalogueFormat(db, format.id)
    }
    await load()
  }, on ? `${format.name} is on: shoots can add it` : `${format.name} is off: shoots that have it keep it`)
  busy.value = null
}

const open = ref<string[]>([])
const toggleDetails = (id: string) => {
  open.value = open.value.includes(id) ? open.value.filter(entry => entry !== id) : [...open.value, id]
}
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-muted">
      The static ad formats Kanvas has tested. Turn on the ones you want; shoots add them and write copy for them. New formats appear here once Kanvas has tested them.
    </p>

    <div v-if="loading" class="flex items-center justify-center gap-2 rounded-lg border border-default px-4 py-10 text-sm text-muted">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      Loading…
    </div>

    <div v-else class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      <article
        v-for="format in KANVAS_CATALOGUE"
        :key="format.id"
        class="flex flex-col overflow-hidden rounded-lg border"
        :class="isOn(format) ? 'border-primary/50' : 'border-default'"
      >
        <div class="flex h-56 items-center justify-center bg-elevated/50 p-3">
          <img :src="catalogueExampleUrl(format)" :alt="`An example ${format.name} ad`" class="max-h-full max-w-full rounded object-contain" loading="lazy">
        </div>
        <div class="flex flex-1 flex-col gap-2 p-4">
          <div class="flex items-start gap-2">
            <div class="min-w-0 flex-1">
              <p class="text-highlighted">
                <span v-if="rowOf(format)" class="mr-2 font-mono font-semibold">{{ rowOf(format)!.code }}</span>
                <span class="font-medium">{{ format.name }}</span>
              </p>
              <div class="mt-1 flex flex-wrap gap-1">
                <UBadge :label="catalogueMadeAs(format)" :icon="format.template ? 'i-lucide-smartphone' : 'i-lucide-sparkles'" color="neutral" variant="subtle" size="sm" />
                <UBadge v-for="value in format.variants" :key="value" :label="STATIC_VARIANT_LABELS[value]" color="neutral" variant="outline" size="sm" />
                <UBadge :label="format.sizes.map(size => size.replace('x', ':')).join(' · ')" color="neutral" variant="outline" size="sm" />
              </div>
            </div>
            <USwitch
              :model-value="isOn(format)"
              :loading="busy === format.id"
              :disabled="!isAdmin || !!busy"
              :aria-label="`Use ${format.name}`"
              :title="isAdmin ? undefined : 'An admin turns formats on'"
              @update:model-value="setOn(format, !!$event)"
            />
          </div>
          <p class="text-sm text-default">
            {{ format.description }}
          </p>
          <p class="text-sm text-muted">
            {{ format.mechanism }}
          </p>

          <button type="button" class="flex items-center gap-1 self-start text-xs font-medium text-muted hover:text-default" @click="toggleDetails(format.id)">
            <UIcon :name="open.includes(format.id) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
            The copy it takes
          </button>
          <div v-if="open.includes(format.id)" class="space-y-2 text-sm">
            <ul class="space-y-0.5">
              <li v-for="slot in format.slots" :key="slot.key" class="flex gap-2">
                <span class="text-highlighted">{{ slot.label }}</span>
                <span class="text-xs text-muted">
                  {{ slot.kind === 'thread' ? 'a conversation' : slot.max_words ? `up to ${slot.max_words} words` : '' }}<template v-if="slot.example">
                    · "{{ slot.example.split('\n')[0] }}"
                  </template>
                </span>
              </li>
            </ul>
            <p v-if="format.rules.always.length" class="text-xs text-muted">
              Always: {{ format.rules.always.join('; ') }}
            </p>
            <p v-if="format.rules.never.length" class="text-xs text-muted">
              Never: {{ format.rules.never.join('; ') }}
            </p>
          </div>

          <div v-if="rowOf(format)" class="mt-auto flex flex-wrap items-center gap-2 pt-2">
            <UBadge
              :label="`${usage[rowOf(format)!.id] ?? 0} shoot${usage[rowOf(format)!.id] === 1 ? '' : 's'}`"
              icon="i-lucide-clapperboard"
              color="neutral"
              variant="outline"
              size="sm"
            />
            <UButton
              v-if="isOn(format)"
              label="Try in Kanvas"
              icon="i-lucide-flask-conical"
              size="xs"
              color="neutral"
              variant="ghost"
              class="ml-auto"
              title="Save a file Kanvas opens to make one draft ad of this format with a brand's kit"
              @click="tryer?.open(rowOf(format)!)"
            />
          </div>
        </div>
      </article>
    </div>

    <UAlert
      v-if="untested.length"
      color="neutral"
      variant="subtle"
      icon="i-lucide-archive"
      :title="`${untested.length} format${untested.length === 1 ? '' : 's'} from before the catalogue`"
      :description="`${untested.map(row => `${row.code} ${row.name}`).join(', ')}: archived, since Kanvas hasn't tested ${untested.length === 1 ? 'it' : 'them'}. Shoots that have ${untested.length === 1 ? 'it' : 'them'} keep ${untested.length === 1 ? 'it' : 'them'}, but a draft shoot has to take ${untested.length === 1 ? 'it' : 'them'} off to be planned.`"
    />

    <LibraryKanvasTry ref="tryer" />
  </div>
</template>
