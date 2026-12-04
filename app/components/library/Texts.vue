<script setup lang="ts">
import type { Row } from '#shared/types/models'
import type { Json } from '#shared/types/database.types'
import { cleanTextLines, nextTextCode, parseTextLines, textPreview, TEXT_ROLES, type TextLine, type TextRole } from '#shared/utils/textVideos'

// Text for text videos: the words on screen, line by line (docs/contract.md §7b). Each line can
// say its role (the opening hook, the body, the closing CTA), the words to emphasise, and how long
// it stays up (otherwise Klip times it from reading speed). The look is Klip's design system.
const db = useDb()
const run = useAction()
const lib = useLibrary('text_templates', { text: row => `${row.code} ${textPreview(parseTextLines(row.lines))} ${row.tags.join(' ')}` })
const list = computed(() => lib.visible())
const page = computed(() => lib.paginate(list.value))

const roleItems = [{ label: 'No role', value: 'none' }, ...TEXT_ROLES.map(role => ({ label: role === 'cta' ? 'CTA' : role[0]!.toUpperCase() + role.slice(1), value: role }))]

interface FormLine { text: string, role: TextRole | 'none', emphasis: string[], hold: number | undefined }
const open = ref(false)
const saving = ref(false)
const form = reactive({ id: '', code: '', lines: [] as FormLine[], tags: [] as string[], notes: '', source_url: '' })
const requestOpen = useGuardedClose(open, form)

const toForm = (line: TextLine): FormLine => ({ text: line.text, role: line.role ?? 'none', emphasis: [...(line.emphasis ?? [])], hold: line.hold })
const blankLine = (): FormLine => ({ text: '', role: 'none', emphasis: [], hold: undefined })

function edit(row?: Row<'text_templates'>, duplicate = false) {
  const lines = row ? parseTextLines(row.lines).map(toForm) : []
  Object.assign(form, {
    id: row && !duplicate ? row.id : '',
    code: row && !duplicate ? row.code : nextTextCode('T', lib.rows.value.map(entry => entry.code)),
    lines: lines.length ? lines : [{ ...blankLine(), role: 'hook' }, blankLine(), { ...blankLine(), role: 'cta' }],
    tags: [...(row?.tags ?? [])],
    notes: row?.notes ?? '',
    source_url: row?.source_url ?? ''
  })
  open.value = true
}

function move(index: number, by: number) {
  const to = index + by
  if (to < 0 || to >= form.lines.length) return
  const [line] = form.lines.splice(index, 1)
  form.lines.splice(to, 0, line!)
}

// a link to one text (e.g. shared in chat) opens it
const route = useRoute()
watch(() => [lib.rows.value.length, route.query.open], () => {
  const row = lib.rows.value.find(entry => entry.id === route.query.open)
  if (row) edit(row)
}, { immediate: true })

const canSave = computed(() => /^T\d{2,}$/i.test(form.code.trim()) && form.lines.some(line => line.text.trim()) && isValidUrl(form.source_url))

async function save() {
  saving.value = true
  const ok = await run(async () => {
    const lines = cleanTextLines(form.lines.map(line => ({ text: line.text, role: line.role === 'none' ? undefined : line.role, emphasis: line.emphasis, hold: line.hold })))
    const fields = {
      code: form.code.trim().toUpperCase(),
      lines: lines as unknown as Json,
      tags: form.tags.map(tag => tag.trim().toLowerCase()).filter(Boolean),
      notes: form.notes.trim() || null,
      source_url: normalizeUrl(form.source_url)
    }
    if (form.id) must(await db.from('text_templates').update(fields).eq('id', form.id))
    else must(await db.from('text_templates').insert(fields))
    await lib.reload()
  }, 'Text saved')
  saving.value = false
  if (ok) open.value = false
}
</script>

<template>
  <div class="space-y-4">
    <LibraryToolbar
      v-model:search="lib.search.value"
      v-model:sort="lib.sort.value"
      v-model:show-archived="lib.showArchived.value"
      new-label="New text"
      @create="edit()"
    />

    <div v-if="lib.loading.value" class="flex items-center justify-center gap-2 rounded-lg border border-default px-4 py-10 text-sm text-muted">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      Loading…
    </div>
    <p v-else-if="!list.length" class="rounded-lg border border-default px-4 py-10 text-center text-sm text-muted">
      {{ lib.search.value || lib.showArchived.value ? 'Nothing matches.' : 'No text yet. Text is the words on screen in a text video, line by line. Library hooks can be used as text too.' }}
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
            <UBadge v-if="row.archived" label="Archived" color="neutral" variant="subtle" size="sm" />
          </p>
          <ol class="space-y-0.5 text-sm text-default">
            <li v-for="(line, index) in parseTextLines(row.lines)" :key="index" class="flex items-baseline gap-2">
              <span class="w-10 shrink-0 text-xs text-dimmed">{{ line.role === 'cta' ? 'CTA' : line.role ?? '' }}</span>
              <span>{{ line.text }}</span>
            </li>
          </ol>
          <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <UBadge v-for="tag in row.tags" :key="tag" :label="tag" color="neutral" variant="outline" size="sm" />
            <SourceLink :url="row.source_url" />
            <CreatedBy :by="row.created_by" :at="row.created_at" />
          </div>
        </div>
        <LibraryRowActions
          noun="text"
          :archived="row.archived"
          duplicable
          @duplicate="edit(row, true)"
          @archive="lib.setArchived(row, $event)"
        />
      </div>
    </div>

    <ListPager v-model:page="lib.page.value" :total="list.length" :page-size="lib.pageSize" />

    <USlideover :open="open" :title="form.id ? 'Edit text' : 'New text'" :ui="{ content: 'max-w-xl' }" @update:open="requestOpen">
      <template #body>
        <div class="space-y-5">
          <UFormField label="Code" required class="w-32">
            <UInput v-model="form.code" class="w-full font-mono" />
          </UFormField>
          <UFormField
            label="Lines"
            help="In order, one screen at a time. Keep each line short enough to read at a glance. Emphasis: words or phrases in the line to make stand out. Seconds: how long it stays up (leave empty and Klip times it from reading speed)."
          >
            <div class="space-y-2">
              <div v-for="(line, index) in form.lines" :key="index" class="space-y-2 rounded-lg border border-default p-3">
                <div class="flex items-start gap-2">
                  <UTextarea v-model="line.text" :rows="1" autoresize :placeholder="`Line ${index + 1}`" class="min-w-0 flex-1" />
                  <div class="flex shrink-0">
                    <UButton icon="i-lucide-arrow-up" color="neutral" variant="ghost" size="sm" aria-label="Move up" :disabled="index === 0" @click="move(index, -1)" />
                    <UButton icon="i-lucide-arrow-down" color="neutral" variant="ghost" size="sm" aria-label="Move down" :disabled="index === form.lines.length - 1" @click="move(index, 1)" />
                    <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="sm" aria-label="Remove line" :disabled="form.lines.length === 1" @click="form.lines.splice(index, 1)" />
                  </div>
                </div>
                <div class="grid gap-2 sm:grid-cols-[8rem_1fr_6rem]">
                  <USelect v-model="line.role" :items="roleItems" size="sm" />
                  <UInputTags v-model="line.emphasis" size="sm" placeholder="Emphasis" />
                  <UInput v-model.number="line.hold" type="number" min="0" max="60" step="0.1" size="sm" placeholder="Seconds" />
                </div>
              </div>
              <UButton label="Add a line" icon="i-lucide-plus" color="neutral" variant="outline" size="sm" :disabled="form.lines.length >= 20" @click="form.lines.push(blankLine())" />
            </div>
          </UFormField>
          <UFormField label="Tags">
            <UInputTags v-model="form.tags" class="w-full" />
          </UFormField>
          <UFormField label="Notes">
            <UTextarea v-model="form.notes" autoresize class="w-full" />
          </UFormField>
          <UFormField label="Source" :error="isValidUrl(form.source_url) ? undefined : 'Enter a valid link'">
            <UInput v-model="form.source_url" type="url" icon="i-lucide-link" placeholder="https://" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton label="Save text" :loading="saving" :disabled="!canSave" @click="save" />
      </template>
    </USlideover>
  </div>
</template>
