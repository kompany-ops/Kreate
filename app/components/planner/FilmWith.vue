<script setup lang="ts">
import type { FilmShot } from '#shared/utils/filmGroups'
import { canFilmTogether, filmGroupOf, filmTogether } from '#shared/utils/filmGroups'

// "Film with…" on a b-roll shot (Joe, 2026-12-12): the shots it's filmed together with. They stay
// their own shots here; on the checklist they're one card, and one clip fills them all. Only shots
// filmed the same way are offered (canFilmTogether). `shots` is every shot on the shoot.
const props = defineProps<{
  shot: FilmShot
  shots: FilmShot[]
  /** how a shot is named in the list, e.g. "F01 · problem: dog scratching" */
  labelOf: (shot: FilmShot) => string
  disabled?: boolean
}>()
const emit = defineEmits<{ changed: [] }>()

const db = useDb()
const run = useAction()

const items = computed(() => props.shots
  .filter(other => canFilmTogether(props.shot, other))
  .map(other => ({ label: props.labelOf(other), value: other.id })))
const together = computed(() => filmGroupOf(props.shots, props.shot).filter(other => other.id !== props.shot.id).map(other => other.id))

async function set(ids: string[]) {
  const changes = filmTogether(props.shots, props.shot, ids, () => crypto.randomUUID())
  if (!changes.size) return
  const byGroup = new Map<string | null, string[]>()
  for (const [id, group] of changes) byGroup.set(group, [...(byGroup.get(group) ?? []), id])
  await run(async () => {
    // leaving groups first, so a shot is never briefly in two
    for (const [group, ids] of [...byGroup].sort(([a], [b]) => Number(a !== null) - Number(b !== null))) {
      must(await db.from('broll_shots').update({ film_group: group }).in('id', ids))
    }
    emit('changed')
  })
}
</script>

<template>
  <USelectMenu
    v-if="items.length"
    :model-value="together"
    :items="items"
    value-key="value"
    multiple
    icon="i-lucide-link"
    size="sm"
    class="w-44"
    :placeholder="'Film with…'"
    :disabled="props.disabled"
    :title="together.length ? 'Filmed together: one card on the checklist, one clip for all of them' : 'Film it together with other shots: one card on the checklist, one clip for all of them'"
    :ui="{ content: 'min-w-80' }"
    @update:model-value="set($event as string[])"
  >
    <template #default>
      <span class="truncate">{{ together.length ? `Filmed with ${together.length}` : 'Film with…' }}</span>
    </template>
  </USelectMenu>
</template>
