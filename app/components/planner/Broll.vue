<script setup lang="ts">
import type { AccordionItem, DropdownMenuItem } from '@nuxt/ui'
import type { Row, Update } from '#shared/types/models'
import type { BrollShot } from '#shared/utils/loadShoot'
import type { LibraryTick } from '#shared/utils/brollLibrary'
import { brollBeats, linkFits } from '#shared/utils/shootsheet'
import { libraryMatches } from '#shared/utils/brollLibrary'
import { slugify } from '#shared/utils/slots'

// B-roll shot list: one collapsible panel per format on the plan (managed in the Formats section), with its
// description), a section per beat (with what the beat is for), then general product
// shots. Shared by every channel. Panels start collapsed. A shot can be for one product feature:
// its clips go in b-roll/<beat>/<feature>/ and only under VOs about that feature; otherwise it's
// generic b-roll for its beat. The feature is set while the shoot is a draft (it names the folder).
// A shot can be used for other beats and features too (Also for…): each use is its own row, the
// same as the first (`same_as`), with its description kept in sync by the database. They're filmed
// once on the checklist, one clip filling them all. In one format they have to be for different
// features (linkFits): a clip plays once in a video.
// A text video format's shots get a panel each too, in order (docs/contract.md §7b): they come with
// the format (Text videos → Formats) and are filmed on every channel. A clip shot there can be the
// same shot as a structured format's b-roll (Same shot as…), so one clip fills both; a still is a
// photo and only ever stands alone.
export interface BrollFormat {
  id: string
  code: string
  name: string
  description: string | null
  beats: string[]
  beat_descriptions: Record<string, string> | null
  /** beat -> suggested b-roll shots, written on the format */
  beat_broll: unknown
  /** modular or standalone, and beat -> face or broll: beats shown face to camera need no b-roll */
  kind?: string
  beat_display?: Record<string, string> | null
  /** VO codes on the shot list that use this format (it can't be removed while there are any) */
  usedBy: string[]
  /** added to the plan by hand */
  planned: boolean
}

const props = defineProps<{
  shootId: string
  shootCode: string
  /** the shoot's product: its features are what b-roll can be tied to */
  productId: string
  shots: BrollShot[]
  formats: BrollFormat[]
  draft: boolean
  /** a Live shoot's: read only (sections still open) */
  locked?: boolean
  /** the channels that film a shot: those with a VO it can go under (its beat, its feature) */
  filmedOn: (shot: BrollShot) => string[]
  /** the shoot's channel count: a shot filmed on all of them says nothing */
  channelCount: number
  /** the shoot's channels: library clips filmed on them (or for any channel) can be ticked */
  channelIds: string[]
  /** library clips ticked for its shots (B-roll libraries) */
  libraryTicks: LibraryTick[]
  /** library clips can be ticked until the shoot goes to editing (Klip is given them then) */
  libraryOpen: boolean
  /** the shoot's text video formats: a panel each, for their shots */
  textFormats?: { id: string, code: string, name: string, description: string | null }[]
}>()
const emit = defineEmits<{ changed: [] }>()

const db = useDb()
const run = useAction()
const toast = useToast()
// where a shot's clips go when the shoot goes Live: its product's b-roll library, or the general one
const productTitle = 'The product is in this shot: its clips go to this product\'s b-roll library when the shoot goes Live. Click if it isn\'t.'
const noProductTitle = 'No product in this shot: its clips go to the general b-roll library, for any product. Click if the product is in it.'
const { settings, featureOptions, channels } = useRefData()
const features = computed(() => featureOptions(props.productId))
export interface BrollSection extends AccordionItem {
  value: string
  label: string
  description: string
  formatId: string | null
  /** a text video format's panel */
  textFormatId?: string | null
  beats: string[]
  beatDescriptions: Record<string, string>
  /** beat -> suggested shots (from the format, or Settings for general product shots) */
  suggestions: Record<string, BrollSuggestion[]>
}

const formatIds = computed(() => props.formats.map(format => format.id))
/**
 * B-roll is only ever a format beat's (Joe, 2026-12-02: no general product shots, so product shots
 * never end up filling a problem beat). A shot whose format no VO on the shoot uses any more is
 * "not in a format": it's listed to move (Also for…) or remove, and nothing new goes there.
 */
const isGeneral = (shot: Row<'broll_shots'>) => !shot.text_format_id && (!shot.format_id || !formatIds.value.includes(shot.format_id))

const sections = computed<BrollSection[]>(() => {
  const strayBeats = [...new Set(props.shots.filter(isGeneral).map(shot => shot.beat))]
  return [
    ...props.formats.map(format => ({
      value: format.id,
      label: `${format.code} · ${format.name}`,
      description: format.description ?? '',
      formatId: format.id as string | null,
      // the filmed VO beats: b-roll goes under them when a treatment plays it
      beats: brollBeats(format),
      beatDescriptions: format.beat_descriptions ?? {},
      suggestions: parseBeatSuggestions(format.beat_broll)
    })),
    ...(props.textFormats ?? []).map(format => ({
      value: `text:${format.id}`,
      label: `${format.code} · ${format.name}`,
      description: format.description || 'A text video format: its shots in order, filmed on every channel.',
      formatId: null,
      textFormatId: format.id,
      beats: ['text'],
      beatDescriptions: {},
      suggestions: {}
    })),
    ...(strayBeats.length
      ? [{
          value: 'general',
          label: 'Not in a format',
          description: 'In a format no VO on this shoot uses any more. Use each for a format beat (Also for…) or remove it.',
          formatId: null,
          beats: strayBeats,
          beatDescriptions: {},
          suggestions: {}
        }]
      : [])
  ]
})
// all panels start collapsed
const open = ref<string[]>([])

const shotsFor = (section: BrollSection, beat: string) => section.textFormatId
  ? props.shots.filter(shot => shot.text_format_id === section.textFormatId).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  : props.shots.filter(shot => shot.beat === beat && !shot.text_format_id && (section.formatId ? shot.format_id === section.formatId : isGeneral(shot)))
const sectionShots = (section: BrollSection) => section.beats.flatMap(beat => shotsFor(section, beat))
const count = (shots: Row<'broll_shots'>[]) => shots.filter(shot => shot.status !== 'skipped').length
const totalShots = computed(() => count(props.shots))

/** Suggestions are written by the team, on each format's beats. */
const presetsFor = (section: BrollSection, beat: string) => section.suggestions[beat] ?? []
/** Suggestions for a beat that haven't been added yet. */
const suggestionsFor = (section: BrollSection, beat: string) => {
  const existing = shotsFor(section, beat).map(shot => shot.description)
  return presetsFor(section, beat).filter(preset => !existing.includes(preset.description))
}

const nextOrder = () => Math.max(0, ...props.shots.map(shot => shot.sort_order)) + 1

async function add(section: BrollSection, beat: string, preset?: BrollSuggestion) {
  await run(async () => {
    must(await db.from('broll_shots').insert({
      shoot_id: props.shootId,
      channel_id: null,
      format_id: section.formatId,
      beat,
      description: preset?.description ?? '',
      sort_order: nextOrder()
    }))
    emit('changed')
  })
}

/** Suggestions not yet added, across every beat of a section. */
const sectionSuggestions = (section: BrollSection) =>
  section.beats.flatMap(beat => suggestionsFor(section, beat).map(suggestion => ({ beat, ...suggestion })))

async function addSectionSuggestions(section: BrollSection) {
  const missing = sectionSuggestions(section)
  if (!missing.length) return
  const start = nextOrder()
  await run(async () => {
    must(await db.from('broll_shots').insert(missing.map((suggestion, index) => ({
      shoot_id: props.shootId,
      channel_id: null,
      format_id: section.formatId,
      beat: suggestion.beat,
      description: suggestion.description,
      sort_order: start + index
    }))))
    emit('changed')
  }, `Added ${missing.length} suggested shot${missing.length === 1 ? '' : 's'}`)
}

async function addPresets(section: BrollSection, beat: string) {
  const missing = suggestionsFor(section, beat)
  if (!missing.length) return
  const start = nextOrder()
  await run(async () => {
    must(await db.from('broll_shots').insert(missing.map((preset, index) => ({
      shoot_id: props.shootId,
      channel_id: null,
      format_id: section.formatId,
      beat,
      description: preset.description,
      sort_order: start + index
    }))))
    emit('changed')
  })
}

/** A beat's Suggested dropdown: every suggestion not added yet, and all of them at once. */
function suggestionMenu(section: BrollSection, beat: string): DropdownMenuItem[][] {
  const missing = suggestionsFor(section, beat)
  return [
    missing.map(suggestion => ({ label: suggestion.description, icon: 'i-lucide-plus', onSelect: () => add(section, beat, suggestion) })),
    ...(missing.length > 1 ? [[{ label: `Add all ${missing.length}`, icon: 'i-lucide-wand', onSelect: () => addPresets(section, beat) }]] : [])
  ]
}

// --- one shot, several beats ------------------------------------------------------------------
const sectionOf = (shot: Row<'broll_shots'>) => sections.value.find(section => section.textFormatId ? shot.text_format_id === section.textFormatId : section.formatId ? shot.format_id === section.formatId : isGeneral(shot))
const featureName = (id: string | null) => features.value.find(feature => feature.value === id)?.label ?? null
/** where a shot is used, e.g. "F02 · problem" or "F02 · problem (Joint care)" */
const placeLabel = (shot: Row<'broll_shots'>) => shot.text_format_id
  ? `${sectionOf(shot)?.label.split(' · ')[0] ?? 'Text video'} · shot ${shot.position}`
  : `${sectionOf(shot)?.formatId ? sectionOf(shot)!.label.split(' · ')[0] : 'Not in a format'} · ${shot.beat}${shot.feature_id ? ` (${featureName(shot.feature_id)})` : ''}`
/** the whole linked group a shot is in, lead first */
const groupOf = (shot: Row<'broll_shots'>) => {
  const lead = leadOf(shot) ?? shot
  return [lead, ...followersOf(lead)]
}
const leadOf = (shot: Row<'broll_shots'>) => shot.same_as ? props.shots.find(entry => entry.id === shot.same_as) ?? null : null
const followersOf = (shot: Row<'broll_shots'>) => props.shots.filter(entry => entry.same_as === shot.id)
/**
 * The other places a shot can also be used for, as a menu: each beat of each format, generic or
 * for one of the product's features, where the group can go (linkFits).
 */
function alsoForMenu(shot: Row<'broll_shots'>): DropdownMenuItem[][] {
  const group = groupOf(shot)
  const choices = [{ label: 'Generic', value: null as string | null }, ...features.value.map(feature => ({ label: feature.label, value: feature.value as string | null }))]
  return sections.value.filter(section => section.formatId).map(section => section.beats.flatMap((beat): DropdownMenuItem[] => {
    const where = `${section.formatId ? section.label.split(' · ')[0] : 'General'} · ${beat}`
    const open = choices.filter(choice => linkFits(group, { format_id: section.formatId, feature_id: choice.value }))
    if (!open.length) return []
    // no product features: just the beat
    if (!features.value.length) return [{ label: where, icon: 'i-lucide-plus', onSelect: () => alsoFor(shot, section, beat, null) }]
    return [{
      label: where,
      icon: 'i-lucide-plus',
      children: open.map(choice => ({ label: choice.label, icon: choice.value ? 'i-lucide-sparkles' : undefined, onSelect: () => alsoFor(shot, section, beat, choice.value) }))
    }]
  })).filter(items => items.length)
}
/**
 * A text format's clip shot can be the same shot as a structured format's b-roll: one clip fills
 * both. The menu lists those shots (each group's lead), by format and beat.
 */
function sameAsMenu(shot: Row<'broll_shots'>): DropdownMenuItem[][] {
  const leads = props.shots.filter(entry => !entry.text_format_id && !entry.same_as && !entry.still && entry.id !== shot.id && !isGeneral(entry))
  return [leads.map(entry => ({
    label: `${placeLabel(entry)}: ${entry.description || 'untitled'}`,
    icon: 'i-lucide-link',
    onSelect: () => update(shot, { same_as: entry.id })
  }))].filter(items => items.length)
}

async function alsoFor(shot: Row<'broll_shots'>, section: BrollSection, beat: string, featureId: string | null) {
  const where = `${section.formatId ? section.label.split(' · ')[0] : 'General'} · ${beat}${featureId ? ` (${featureName(featureId)})` : ''}`
  await run(async () => {
    must(await db.from('broll_shots').insert({
      shoot_id: props.shootId,
      channel_id: shot.channel_id,
      format_id: section.formatId,
      beat,
      description: shot.description,
      feature_id: featureId,
      same_as: shot.id,
      sort_order: nextOrder()
    }))
    emit('changed')
  }, `Also used for ${where}`)
}
/** a linked shot's feature can only change to one its group can take there */
function setFeature(shot: Row<'broll_shots'>, featureId: string | null) {
  if (!linkFits(groupOf(shot), { format_id: shot.format_id, feature_id: featureId }, shot.id)) {
    toast.add({ title: 'It\'s linked to a shot in this format already', description: 'Shots filmed as one have to be for different features within a format: one clip plays once in a video.', color: 'warning', icon: 'i-lucide-link' })
    return
  }
  update(shot, { feature_id: featureId })
}

// --- from the libraries ----------------------------------------------------------------------
// B-roll libraries, step 2: clips earlier shoots filmed (this product's, or general ones without the
// product in them) can be ticked for a shot instead of filming it again. A ticked clip fills the
// shot on the channel that filmed it, or on every channel when it's marked for any channel; the
// checklist and the calculator leave out what the library covers.
const libraryClips = ref<Row<'broll_library'>[]>([])
async function loadLibrary() {
  const { data } = await db.from('broll_library').select('*').eq('archived', false)
    .or(`product_id.eq.${props.productId},product_id.is.null`)
  libraryClips.value = data ?? []
}
onMounted(loadLibrary)
const fitFor = { get productId() { return props.productId }, get channelIds() { return props.channelIds } }
const matchesFor = (shot: Row<'broll_shots'>) => libraryMatches(libraryClips.value, shot, fitFor, slugify)
const tickedFor = (shot: Row<'broll_shots'>) => props.libraryTicks.filter(tick => tick.shot_id === shot.id)
const isTicked = (shot: Row<'broll_shots'>, clipId: string) => tickedFor(shot).some(tick => tick.clip.id === clipId)
/** good library matches not ticked yet: worth a look before filming it */
const suggestedFor = (shot: Row<'broll_shots'>) => matchesFor(shot).filter(match => match.good && !isTicked(shot, match.clip.id)).length
const libraryLabel = (shot: Row<'broll_shots'>) => {
  const ticked = tickedFor(shot).length
  if (ticked) return `${ticked} from the library`
  const suggested = suggestedFor(shot)
  return suggested ? `${suggested} in the library` : 'Library'
}
const picking = ref<Row<'broll_shots'> | null>(null)
const pickingOpen = computed({ get: () => !!picking.value, set: (open: boolean) => { if (!open) picking.value = null } })
async function setTicked(shot: Row<'broll_shots'>, clipId: string, on: boolean) {
  await run(async () => {
    if (on) must(await db.from('shoot_library_broll').insert({ shoot_id: props.shootId, shot_id: shot.id, library_clip_id: clipId }))
    else must(await db.from('shoot_library_broll').delete().eq('shot_id', shot.id).eq('library_clip_id', clipId))
    emit('changed')
  })
}
const channelNameOf = (id: string | null) => channels.value.find(entry => entry.id === id)?.name ?? null
const viewing = ref<string | null>(null)
async function viewClip(clip: Row<'broll_library'>) {
  viewing.value = clip.id
  try {
    window.open(await dropboxViewLink(`${await dropboxRoot()}/${clip.edited_path}`), '_blank', 'noopener')
  } catch {
    toast.add({ title: 'Couldn\'t open it in Dropbox', color: 'warning' })
  } finally {
    viewing.value = null
  }
}

async function update(shot: Row<'broll_shots'>, patch: Update<'broll_shots'>) {
  await run(async () => {
    must(await db.from('broll_shots').update(patch).eq('id', shot.id))
    emit('changed')
  })
}

async function remove(shot: Row<'broll_shots'>) {
  await run(async () => {
    must(await db.from('broll_shots').delete().eq('id', shot.id))
    emit('changed')
  })
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="text-sm text-muted">
        {{ totalShots }} shot{{ totalShots === 1 ? '' : 's' }}, shared by every channel.<template v-if="totalShots">
          Each channel films as many clips of each as it likes.
        </template>
      </p>
    </div>

    <UAlert
      v-if="!props.formats.length && !props.textFormats?.length"
      color="neutral"
      variant="subtle"
      icon="i-lucide-info"
      description="Add a format in the Formats section, or add VOs to the structure, and a b-roll section appears for each format with its beats."
    />

    <UAccordion
      v-model="open"
      type="multiple"
      :items="sections"
      :unmount-on-hide="false"
      :ui="{
        root: 'space-y-3',
        item: 'overflow-hidden rounded-lg border border-default',
        header: 'bg-elevated/40',
        trigger: 'px-4 py-3',
        content: 'border-t border-default'
      }"
    >
      <template #default="{ item }">
        <span class="min-w-0 flex-1 text-left">
          <span class="flex flex-wrap items-baseline gap-x-2">
            <span class="font-semibold text-highlighted">{{ item.label }}</span>
            <span class="text-xs font-normal text-muted tabular-nums">· {{ count(sectionShots(item as BrollSection)) }} shots</span>
          </span>
          <span v-if="item.description" class="block text-sm font-normal text-muted">{{ item.description }}</span>
        </span>
      </template>

      <template #content="{ item }">
        <fieldset :disabled="props.locked" class="m-0 min-w-0 border-0 p-0">
        <!-- the whole section's suggestions in one go -->
        <div
          v-if="sectionSuggestions(item as BrollSection).length"
          class="flex flex-wrap items-center justify-between gap-2 border-b border-default bg-elevated/20 px-4 py-2"
        >
          <span class="text-xs text-muted">
            {{ sectionSuggestions(item as BrollSection).length }} suggested shot{{ sectionSuggestions(item as BrollSection).length === 1 ? '' : 's' }} not added yet
          </span>
          <UButton
            :label="`Add all suggestions${(item as BrollSection).formatId ? ` for ${(item as BrollSection).label.split(' · ')[0]}` : ''}`"
            icon="i-lucide-wand"
            size="xs"
            color="neutral"
            variant="subtle"
            @click="addSectionSuggestions(item as BrollSection)"
          />
        </div>
        <div
          v-for="beat in (item as BrollSection).beats"
          :key="beat"
          class="border-b border-default px-4 py-3 last:border-b-0"
        >
          <div class="mb-1.5 flex items-center gap-2">
            <span class="text-xs font-semibold text-highlighted uppercase">{{ (item as BrollSection).textFormatId ? 'Shots, in order' : beat }}</span>
            <UPopover v-if="(item as BrollSection).beatDescriptions[beat]" :content="{ side: 'top', align: 'start' }">
              <button type="button" class="inline-flex text-dimmed hover:text-default" :aria-label="`What is the ${beat} beat?`">
                <UIcon name="i-lucide-circle-help" class="size-4" />
              </button>
              <template #content>
                <p class="max-w-xs p-3 text-sm text-default">
                  {{ (item as BrollSection).beatDescriptions[beat] }}
                </p>
              </template>
            </UPopover>
            <div class="ml-auto flex gap-1">
              <!-- the beat's suggested shots, one tap each (or all at once), in a dropdown -->
              <UDropdownMenu
                v-if="suggestionsFor(item as BrollSection, beat).length"
                :items="suggestionMenu(item as BrollSection, beat)"
                :content="{ align: 'end' }"
                :ui="{ content: 'max-w-sm', itemLabel: 'whitespace-normal' }"
              >
                <UButton
                  :label="`Suggested (${suggestionsFor(item as BrollSection, beat).length})`"
                  icon="i-lucide-wand"
                  trailing-icon="i-lucide-chevron-down"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                />
              </UDropdownMenu>
              <UButton v-if="(item as BrollSection).formatId" label="Custom shot" icon="i-lucide-plus" size="xs" color="neutral" variant="subtle" @click="add(item as BrollSection, beat)" />
            </div>
          </div>

          <p v-if="!(item as BrollSection).textFormatId && !presetsFor(item as BrollSection, beat).length" class="mb-2 text-xs text-dimmed">
            No suggested shots yet. Add them {{ (item as BrollSection).formatId ? 'to this beat on the format in Library → Formats' : 'in Settings → Defaults' }}.
          </p>

          <div class="space-y-1.5">
            <div v-for="shot in shotsFor(item as BrollSection, beat)" :key="shot.id" class="flex flex-wrap items-center gap-2">
              <UInput
                :model-value="shot.description"
                placeholder="Describe the shot"
                size="sm"
                class="min-w-48 flex-1"
                :disabled="!!leadOf(shot)"
                :title="leadOf(shot) ? `The same shot as ${placeLabel(leadOf(shot)!)}: change it there` : undefined"
                @change="update(shot, { description: ($event.target as HTMLInputElement).value })"
              />
              <UBadge
                v-if="leadOf(shot)"
                :label="`Same shot as ${placeLabel(leadOf(shot)!)}`"
                icon="i-lucide-link"
                color="primary"
                variant="subtle"
                size="sm"
              />
              <UBadge
                v-else-if="followersOf(shot).length"
                :label="`Also for ${followersOf(shot).map(placeLabel).join(', ')}`"
                icon="i-lucide-link"
                color="primary"
                variant="subtle"
                size="sm"
              />
              <!-- no product in it: its clips go to the general b-roll library, for any product -->
              <UButton
                :icon="shot.product_visible === false ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                :label="shot.product_visible === false ? 'No product' : undefined"
                size="xs"
                :color="shot.product_visible === false ? 'primary' : 'neutral'"
                variant="ghost"
                :title="shot.product_visible === false ? noProductTitle : productTitle"
                :aria-label="shot.product_visible === false ? 'Mark the product as in this shot' : 'Mark this shot as having no product in it'"
                @click="update(shot, { product_visible: shot.product_visible === false })"
              />
              <UBadge v-if="shot.text_format_id" :label="`${shot.position}. ${shot.still ? 'Still' : 'Clip'}`" :icon="shot.still ? 'i-lucide-image' : 'i-lucide-film'" color="neutral" variant="subtle" size="sm" />
              <USelectMenu
                v-if="features.length && !shot.text_format_id"
                :model-value="shot.feature_id ?? undefined"
                :items="features"
                value-key="value"
                placeholder="Generic"
                icon="i-lucide-sparkles"
                size="sm"
                class="w-48"
                :clear="!!shot.feature_id"
                :disabled="!props.draft"
                :title="props.draft ? 'Only goes under VOs about this feature; Generic goes under any VO' : 'Set while the shoot is a draft: it names the clips\' folder'"
                @update:model-value="setFeature(shot, ($event as string | undefined) ?? null)"
              />
              <UBadge
                v-if="!props.filmedOn(shot).length"
                :label="shot.feature_id && isGeneral(shot) ? 'No VO about this feature: nobody films it'
                  : shot.feature_id ? `No VO about this feature has a ${shot.beat} beat: nobody films it`
                    : `No VO has a ${shot.beat} beat: nobody films it`"
                icon="i-lucide-triangle-alert"
                color="warning"
                variant="subtle"
                size="sm"
              />
              <UBadge
                v-else-if="props.channelCount > 1"
                :label="props.filmedOn(shot).length >= props.channelCount ? 'All channels' : `${props.filmedOn(shot).length} channel${props.filmedOn(shot).length === 1 ? '' : 's'}`"
                :title="`Filmed on ${props.filmedOn(shot).join(', ')}`"
                color="neutral"
                variant="subtle"
                size="sm"
              />
              <UBadge v-if="shot.status !== 'planned'" :label="shot.status" :color="ITEM_STATUS_COLORS[shot.status]" variant="subtle" size="sm" />
              <!-- clips earlier shoots filmed that fit: tick them instead of filming it again -->
              <UButton
                v-if="!leadOf(shot) && !shot.still && (tickedFor(shot).length || matchesFor(shot).length)"
                :label="libraryLabel(shot)"
                icon="i-lucide-library"
                size="xs"
                :color="tickedFor(shot).length || suggestedFor(shot) ? 'primary' : 'neutral'"
                variant="subtle"
                title="B-roll earlier shoots filmed that fits this shot: tick it instead of filming it again"
                @click="picking = shot"
              />
              <!-- the same shot for other beats: filmed once, one clip for all of them -->
              <UDropdownMenu
                v-if="props.draft && shot.text_format_id && !shot.still && !leadOf(shot) && !followersOf(shot).length && sameAsMenu(shot).length"
                :items="sameAsMenu(shot)"
                :content="{ align: 'end' }"
                :ui="{ content: 'max-w-sm', itemLabel: 'whitespace-normal' }"
              >
                <UButton icon="i-lucide-link" size="xs" color="neutral" variant="ghost" aria-label="The same shot as a format's b-roll" title="The same shot as a format's b-roll: one clip fills both" />
              </UDropdownMenu>
              <UDropdownMenu
                v-if="props.draft && !shot.text_format_id && !leadOf(shot) && alsoForMenu(shot).length"
                :items="alsoForMenu(shot)"
                :content="{ align: 'end' }"
              >
                <UButton icon="i-lucide-copy-plus" size="xs" color="neutral" variant="ghost" aria-label="Also use this shot for another beat" title="Also for another beat" />
              </UDropdownMenu>
              <UButton
                v-if="props.draft && leadOf(shot)"
                icon="i-lucide-unlink"
                size="xs"
                color="neutral"
                variant="ghost"
                aria-label="Make this its own shot"
                title="Make it its own shot (filmed separately)"
                @click="update(shot, { same_as: null })"
              />
              <UButton
                v-if="props.draft && !shot.text_format_id"
                icon="i-lucide-x"
                size="xs"
                color="neutral"
                variant="ghost"
                aria-label="Remove shot"
                @click="remove(shot)"
              />
            </div>
            <p v-if="!shotsFor(item as BrollSection, beat).length" class="text-xs text-dimmed">
              No shots yet.
            </p>
          </div>
        </div>
        </fieldset>
      </template>
    </UAccordion>

    <UModal v-model:open="pickingOpen" :title="picking ? `From the library: ${picking.description || 'this shot'}` : 'From the library'" description="Clips earlier shoots filmed that fit this shot, best first. Each one ticked fills it on the channel that filmed it (or every channel, for one marked for any channel), so those channels don't film it again." :ui="{ content: 'sm:max-w-2xl' }">
      <template #body>
        <ul v-if="picking" class="divide-y divide-default">
          <li v-for="match in matchesFor(picking)" :key="match.clip.id" class="flex items-start gap-3 py-2">
            <UCheckbox
              :model-value="isTicked(picking, match.clip.id)"
              :disabled="!props.libraryOpen"
              :aria-label="`Use ${match.clip.description || 'this clip'}`"
              class="mt-0.5"
              @update:model-value="setTicked(picking!, match.clip.id, !!$event)"
            />
            <div class="min-w-0 flex-1 space-y-1">
              <p class="text-sm text-highlighted">
                {{ match.clip.description || 'No description' }}
              </p>
              <div class="flex flex-wrap items-center gap-1.5">
                <UBadge v-if="match.sameSection" label="Same beat" color="primary" variant="subtle" size="sm" />
                <UBadge v-else-if="match.likeness >= 0.34" label="Similar" color="primary" variant="subtle" size="sm" />
                <UBadge :label="match.clip.product_id ? 'This product' : 'General'" color="neutral" variant="subtle" size="sm" />
                <UBadge :label="match.clip.any_channel ? 'Any channel' : channelNameOf(match.clip.channel_id) ?? 'Its channel'" color="neutral" variant="outline" size="sm" />
                <span class="text-xs text-muted">{{ match.clip.sections.join(', ') }}<template v-if="match.clip.duration"> · {{ Math.round(Number(match.clip.duration) * 10) / 10 }}s</template></span>
              </div>
            </div>
            <UButton icon="i-lucide-play" size="xs" color="neutral" variant="ghost" aria-label="View in Dropbox" :loading="viewing === match.clip.id" @click="viewClip(match.clip)" />
          </li>
        </ul>
        <p v-if="picking && !matchesFor(picking).length" class="text-sm text-muted">
          Nothing in the library fits this shot.
        </p>
        <p v-if="!props.libraryOpen" class="mt-3 text-xs text-muted">
          The shoot has gone to editing, so its library clips are set.
        </p>
      </template>
    </UModal>
  </div>
</template>
