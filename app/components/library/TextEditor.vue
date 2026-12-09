<script setup lang="ts">
import type { Row } from '#shared/types/models'
import type { Json } from '#shared/types/database.types'
import { cleanTextLines, nextTextCode, parseTextLines, TEXT_ROLES, type TextLine, type TextRole } from '#shared/utils/textVideos'

// Text suggested for a text video format (docs/contract.md §7b): the words on screen, line by line.
// Each line can say its role (the opening hook, the body, the closing CTA), the words to emphasise,
// and how long it stays up (otherwise Klip times it from reading speed). A text belongs to one
// format and plays only over it; Copy to another format makes a new text (its own code) there, to
// test the same words over other footage.
const props = defineProps<{
  /** the text to edit; null: a new one */
  text: Row<'text_templates'> | null
  /** the format it's for (a new text's, or where to move one that has none) */
  formatId: string | null
  formats: Pick<Row<'text_formats'>, 'id' | 'code' | 'name' | 'archived'>[]
  /** every text code in the organisation, for the next code */
  codes: string[]
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ saved: [] }>()

const db = useDb()
const run = useAction()
const roleItems = [{ label: 'No role', value: 'none' }, ...TEXT_ROLES.map(role => ({ label: role === 'cta' ? 'CTA' : role[0]!.toUpperCase() + role.slice(1), value: role }))]
const formatItems = computed(() => props.formats.filter(format => !format.archived || format.id === form.format).map(format => ({ label: `${format.code} · ${format.name}`, value: format.id })))

interface FormLine { text: string, role: TextRole | 'none', emphasis: string[], hold: number | undefined }
const saving = ref(false)
const form = reactive({ id: '', code: '', format: '', lines: [] as FormLine[], tags: [] as string[], notes: '', source_url: '' })
const requestOpen = useGuardedClose(open, form)

const toForm = (line: TextLine): FormLine => ({ text: line.text, role: line.role ?? 'none', emphasis: [...(line.emphasis ?? [])], hold: line.hold })
const blankLine = (): FormLine => ({ text: '', role: 'none', emphasis: [], hold: undefined })

/** copying: the same words as a new text for another format */
const copying = ref(false)
function fill(row: Row<'text_templates'> | null, copy = false) {
  const lines = row ? parseTextLines(row.lines).map(toForm) : []
  copying.value = copy
  Object.assign(form, {
    id: row && !copy ? row.id : '',
    code: row && !copy ? row.code : nextTextCode('T', props.codes),
    format: copy ? '' : row?.text_format_id ?? props.formatId ?? '',
    lines: lines.length ? lines : [{ ...blankLine(), role: 'hook' }, blankLine(), { ...blankLine(), role: 'cta' }],
    tags: [...(row?.tags ?? [])],
    notes: row?.notes ?? '',
    source_url: row?.source_url ?? ''
  })
}
watch(open, (value) => {
  if (value) fill(props.text)
}, { immediate: true })

function move(index: number, by: number) {
  const to = index + by
  if (to < 0 || to >= form.lines.length) return
  const [line] = form.lines.splice(index, 1)
  form.lines.splice(to, 0, line!)
}

const canSave = computed(() => /^T\d{2,}$/i.test(form.code.trim()) && !!form.format && form.lines.some(line => line.text.trim()) && isValidUrl(form.source_url))

async function save() {
  saving.value = true
  const ok = await run(async () => {
    const lines = cleanTextLines(form.lines.map(line => ({ text: line.text, role: line.role === 'none' ? undefined : line.role, emphasis: line.emphasis, hold: line.hold })))
    const fields = {
      code: form.code.trim().toUpperCase(),
      text_format_id: form.format,
      lines: lines as unknown as Json,
      tags: form.tags.map(tag => tag.trim().toLowerCase()).filter(Boolean),
      notes: form.notes.trim() || null,
      source_url: normalizeUrl(form.source_url)
    }
    if (form.id) must(await db.from('text_templates').update(fields).eq('id', form.id))
    else must(await db.from('text_templates').insert(fields))
    emit('saved')
  }, copying.value ? 'Text copied' : 'Text saved')
  saving.value = false
  if (ok) open.value = false
}
</script>

<template>
  <USlideover :open="open" :title="copying ? 'Copy text to another format' : form.id ? `Edit ${form.code}` : 'New text'" :ui="{ content: 'max-w-xl' }" @update:open="requestOpen">
    <template #body>
      <div class="space-y-5">
        <div class="grid gap-4 sm:grid-cols-[8rem_1fr]">
          <UFormField label="Code" required>
            <UInput v-model="form.code" class="w-full font-mono" />
          </UFormField>
          <UFormField label="Format" required :help="copying ? 'The format the copy is for.' : form.id && props.text?.text_format_id ? undefined : 'The format it plays over.'">
            <USelectMenu v-model="form.format" :items="formatItems" value-key="value" placeholder="Pick a format" class="w-full" :disabled="!!form.id && !!props.text?.text_format_id" />
          </UFormField>
        </div>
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
      <div class="flex w-full flex-wrap justify-between gap-2">
        <UButton
          v-if="form.id && !copying"
          label="Copy to another format"
          icon="i-lucide-copy"
          color="neutral"
          variant="outline"
          title="The same words as a new text for another format, to test them over other footage"
          @click="fill(props.text, true)"
        />
        <span v-else />
        <UButton :label="copying ? 'Save the copy' : 'Save text'" :loading="saving" :disabled="!canSave" @click="save" />
      </div>
    </template>
  </USlideover>
</template>
