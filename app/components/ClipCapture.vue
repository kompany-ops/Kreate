<script setup lang="ts">
import type { ClipSpotInfo } from '~/composables/useClipUpload'

// Add a clip for one checklist target from the phone (Photos or Files) and save it on the
// phone through useClipUpload, which sends it to Dropbox straight away (spec §12). Replace and Remove
// take an uploaded clip out of Dropbox too.
// Clips are filmed and recorded in the phone's own apps: iOS compresses anything its camera
// hands straight to a web page (to 480×360), so the app doesn't film or record itself.
// A clip added on another phone shows here too (ticked, with whose phone it's on), so nobody
// adds the same one twice; adding one anyway asks first and takes over the slot.
// Every clip is sanity-checked first (clipChecks.ts, presets in Settings); anything off asks
// before saving.
// B-roll is one file for as many shots as it fits: picking a file already uploaded for another
// shot offers to tick that clip here too (nothing is uploaded again), Remove takes it off this shot
// only while other shots use it, and `reuse` asks the page to tick it against more shots.
//
// `part` splits it so the button can sit in an item's top row and the clip below:
// 'actions' = Add clip / Replace, 'clip' = the attached clip, 'all' = both.
const props = withDefaults(defineProps<{
  /** from clipTarget.item() / clipTarget.broll() */
  target: string
  /** the shoot code, so the clip uploads with its shoot */
  shoot: string
  /**
   * Where it goes in Dropbox: a file without extension, from itemPath() (e.g. `…/hooks/joe/H01`),
   * or a folder ending in `/` to keep the clip's own name (b-roll)
   */
  path: string
  /** what the clip is for, for screen readers (e.g. "V03", "clip 2") */
  label: string
  part?: 'all' | 'actions' | 'clip'
  rules?: ClipRules
  /** voiceovers: the script's estimated reading time, for the length check (0 = none) */
  expectedSeconds?: number
  size?: 'xs' | 'sm' | 'md'
  /** a label always shown on the button (e.g. a person's name): + before a clip, ✓ after */
  buttonLabel?: string
  /** other spots the same take fills (a line that uses no channel slot, on the person's other channels) */
  also?: { target: string, path: string }[]
  /** what's said in the clip, for its captions */
  script?: string | null
  /** places any target on the shoot (its shot and name), to warn when one file is used for two shots */
  spotInfo?: (target: string) => ClipSpotInfo | null
  /** a photo (a still for static ads) instead of a video: checked for size only */
  photo?: boolean
  /** b-roll shots filmed together with this one (Film with…): the clip is theirs as one, so Remove takes it off them all */
  together?: string[]
}>(), { part: 'all', rules: () => DEFAULT_CLIP_RULES, expectedSeconds: 0, size: 'sm' })

// A saved clip is what ticks a deliverable off: `saved` when this target gains one,
// `removed` when it loses it.
const emit = defineEmits<{ saved: [target: string], removed: [], reuse: [target: string], library: [] }>()

const { clipFor, elsewhere, save, remove, duplicateOf, sameFootage, brollSpots, assignBroll, unassignBroll } = useClipUpload()
const broll = computed(() => isBrollTarget(props.target))
/** the spots a clip fills on shots filmed together with this one (this one's included) */
const togetherSpots = computed(() => props.together ? brollSpots(props.target).filter(spot => props.together!.includes(spot.split(':')[1] ?? '')) : [props.target])
/** a b-roll clip's other shots: the same file ticked for them (shots filmed together with this one aren't others) */
const otherShots = computed(() => broll.value ? Math.max(0, brollSpots(props.target).length - Math.max(1, togetherSpots.value.length)) : 0)
const { confirmDialog } = useConfirm()
const toast = useToast()
const clip = computed(() => clipFor(props.target))
/** the clip for this target on another phone, when there's none on this one */
const other = computed(() => elsewhere(props.target))
const otherPhone = computed(() => other.value?.by ? `${other.value.by}'s phone` : 'another phone')
const done = computed(() => !!clip.value || !!other.value)
const showActions = computed(() => props.part !== 'clip')
const showClip = computed(() => props.part !== 'actions')

const pickInput = useTemplateRef<HTMLInputElement>('pickInput')
const db = useDb()

/**
 * B-roll libraries: is this file already in a library (its raw file, by Dropbox's content hash)?
 * Hashing reads the whole file, so only when the library has any raw hashes to match.
 */
async function inLibrary(file: File) {
  const { count } = await db.from('broll_library').select('id', { count: 'exact', head: true }).eq('archived', false).not('raw_content_hash', 'is', null)
  if (!count) return null
  const hash = await dropboxContentHash(file)
  const { data } = await db.from('broll_library').select('id, description').eq('archived', false).eq('raw_content_hash', hash).limit(1).maybeSingle()
  return data
}
/** Tick a library clip for this shot instead of uploading the file again. */
async function tickLibraryClip(clipId: string) {
  const shotId = props.target.split(':')[1]
  const shoot = must(await db.from('shoots').select('id').eq('code', props.shoot).maybeSingle())
  if (!shoot || !shotId) throw new Error('This shoot isn\'t found')
  const { error } = await db.from('shoot_library_broll').insert({ shoot_id: shoot.id, shot_id: shotId, library_clip_id: clipId })
  // ticked already: that's fine
  if (error && error.code !== '23505') throw error
}
const checking = ref(false)

/** Measure the clip and run the sanity checks: its picture, and a voiceover's length against its script. */
async function check(file: File) {
  // a still only needs to be big enough (statics spec §5); anything else saves without asking
  if (props.photo) {
    const size = await measureImage(file)
    const short = Math.min(size.width, size.height)
    // Klip reads jpg, png and webp; an iPhone set to High Efficiency can hand over HEIC
    const heic = /^image\/hei[cf]$/i.test(file.type) || /\.hei[cf]$/i.test(file.name)
    return {
      details: size.width ? `${size.width}×${size.height}` : null,
      issues: [
        ...(heic ? ['It\'s a HEIC photo, which the editor can\'t read. Set the camera to Most Compatible (Settings → Camera → Formats) or export it as a JPEG.'] : []),
        ...(size.width && short < MIN_STILL_SHORT_SIDE ? [`It's ${short} px on its short side: stills need at least ${MIN_STILL_SHORT_SIDE} px.`] : [])
      ],
      duration: null
    }
  }
  const measure = await measureVideo(file)
  const length = { duration: measure.duration, expectedSeconds: props.expectedSeconds }
  const voiceover = props.expectedSeconds > 0
  const details = [measure.width ? describeVideo(measure, props.rules) : '', voiceover ? describeLength(length) : ''].filter(Boolean).join(' · ')
  return {
    details: details || null,
    issues: [...checkVideo(measure, props.rules), ...(voiceover ? checkLength(length, props.rules) : [])],
    duration: measure.duration
  }
}

async function send(file: File) {
  // the file is picked first (iOS only opens the picker straight from a tap), then this asks
  if (other.value && !(await confirmDialog({
    title: `Already added on ${otherPhone.value}`,
    description: `Use this clip instead? The one on ${otherPhone.value} will no longer count.`,
    confirmLabel: 'Use this clip'
  }))) return
  // the same file already used for another shot: b-roll ticks that clip here too (one file for
  // every shot it fits); for a take it's usually a mix-up
  if (props.spotInfo) {
    const spots = [props.target, ...(props.also ?? []).map(spot => spot.target)]
    // b-roll and stills: the same footage, by its camera name or content (a renamed or re-exported
    // copy too); takes: the same file by name and size
    const footage = broll.value || props.target.startsWith('still:')
    checking.value = footage
    const same = footage ? await sameFootage(props.shoot, file, spots, props.spotInfo).catch(() => null).finally(() => (checking.value = false)) : null
    // never twice in one shot: each clip of a shot is different footage (a video would repeat it)
    if (same?.sameShot) {
      toast.add({
        title: 'Already added for this shot',
        description: `That's the same footage as ${same.label}${same.by ? ` (added on ${same.by}'s phone)` : ''}. Each clip of a shot needs different footage: film another take, or leave the slot empty.`,
        color: 'warning',
        icon: 'i-lucide-copy-x',
        duration: 10000
      })
      return
    }
    const duplicate = footage ? same : duplicateOf(props.shoot, file, spots, props.spotInfo)
    if (duplicate && broll.value && isBrollTarget(duplicate.target)) {
      if (!(await confirmDialog({
        title: 'Already added for another shot',
        description: `${file.name} is already the clip for ${duplicate.label}${duplicate.by ? ` (added on ${duplicate.by}'s phone)` : ''}. Use that clip for this shot too? It isn't uploaded again.`,
        confirmLabel: 'Use it here too'
      }))) return
      try {
        await assignBroll(duplicate.target, [{ target: props.target, path: props.path }])
      } catch (error) {
        toast.add({ title: 'Couldn\'t use that clip here', description: error instanceof Error ? error.message : undefined, color: 'error', icon: 'i-lucide-triangle-alert' })
        return
      }
      emit('saved', props.target)
      return
    }
    if (duplicate && !(await confirmDialog({
      title: 'Already used for another shot',
      description: `${file.name} is already the clip for ${duplicate.label}${duplicate.by ? ` (added on ${duplicate.by}'s phone)` : ''}. Use it here too, or cancel and pick another.`,
      confirmLabel: 'Use it here too'
    }))) return
  }
  // b-roll already in a library (the same file, filmed for an earlier shoot): use that, not a copy
  if (broll.value && !props.photo) {
    checking.value = true
    const match = await inLibrary(file).catch(() => null).finally(() => (checking.value = false))
    if (match) {
      if (!(await confirmDialog({
        title: 'Already in the b-roll library',
        description: `${file.name} is already in the library${match.description ? ` as "${match.description}"` : ''}. Use the library's clip for this shot instead? It isn't uploaded again.`,
        confirmLabel: 'Use the library clip'
      }))) return
      try {
        await tickLibraryClip(match.id)
      } catch (error) {
        toast.add({ title: 'Couldn\'t use the library clip', description: error instanceof Error ? error.message : undefined, color: 'error', icon: 'i-lucide-triangle-alert' })
        return
      }
      toast.add({ title: 'Using the library clip', description: 'This shot gets it from the library: nothing to upload.', color: 'success', icon: 'i-lucide-library' })
      emit('library')
      return
    }
  }
  checking.value = true
  const checked = await check(file).finally(() => (checking.value = false))
  if (checked.issues.length && !(await confirmDialog({
    title: props.photo ? 'This photo looks small' : 'This clip looks off',
    description: `${checked.issues.map(issue => `• ${issue}`).join('\n')}\n\nSave it anyway, or cancel and pick another.`,
    confirmLabel: 'Save anyway'
  }))) return

  try {
    await save(props.target, props.shoot, props.path, file, {
      checked: { details: checked.details, issues: checked.issues },
      also: props.also,
      script: props.script,
      duration: checked.duration
    })
  } catch {
    toast.add({ title: 'Couldn\'t save the clip on this phone', description: 'The phone may be out of space. Free some up, then try again.', color: 'error', icon: 'i-lucide-hard-drive' })
    return
  }
  emit('saved', props.target)
}

async function onPick(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // so the same file can be picked again
  if (file) await send(file)
}

// --- clip ------------------------------------------------------------------

async function removeClip() {
  // b-roll ticked for other shots too: only this shot lets go of it
  if (otherShots.value) {
    if (!(await confirmDialog({
      title: 'Take this clip off this shot?',
      description: `It stays for the ${otherShots.value} other shot${otherShots.value === 1 ? '' : 's'} it's used for.`,
      confirmLabel: 'Take it off'
    }))) return
    try {
      for (const spot of togetherSpots.value.length ? togetherSpots.value : [props.target]) await unassignBroll(spot)
    } catch (error) {
      toast.add({ title: 'Couldn\'t take it off', description: error instanceof Error ? error.message : undefined, color: 'error', icon: 'i-lucide-triangle-alert' })
      return
    }
    emit('removed')
    return
  }
  const uploaded = clip.value?.state === 'uploaded'
  if (!(await confirmDialog({
    title: uploaded ? 'Remove this clip from Dropbox?' : 'Remove this clip?',
    description: uploaded
      ? 'It will be deleted from Dropbox and unticked until another clip is saved. To swap it for a better take, use Replace instead.'
      : 'It will be deleted from this phone and unticked until another clip is saved.',
    confirmLabel: 'Remove',
    danger: true
  }))) return
  try {
    await remove(props.target)
  } catch {
    toast.add({ title: 'Couldn\'t remove it from Dropbox', description: 'Check your connection and try again. The clip is still there.', color: 'error', icon: 'i-lucide-cloud-alert' })
    return
  }
  emit('removed')
}

// --- view in Dropbox ------------------------------------------------------------

const opening = ref(false)
/** Open an uploaded clip in Dropbox (its shared link), in a new tab. */
async function viewInDropbox(path: string) {
  // open the tab straight from the tap (iOS blocks one opened later), then send it to the link
  const tab = window.open('', '_blank')
  opening.value = true
  try {
    const url = await dropboxViewLink(path)
    if (tab) tab.location.href = url
    else window.location.href = url
  } catch {
    tab?.close()
    toast.add({ title: 'Couldn\'t open it in Dropbox', description: 'Check your connection and try again.', color: 'error', icon: 'i-lucide-cloud-alert' })
  } finally {
    opening.value = false
  }
}

const badge = computed(() => {
  switch (clip.value?.state) {
    case 'uploading': return { label: 'Uploading…', color: 'info' as const, icon: 'i-lucide-loader-circle' }
    case 'uploaded': return { label: 'Uploaded to Dropbox', color: 'success' as const, icon: 'i-lucide-cloud-check' }
    case 'lost': return { label: 'Not uploaded and no longer on this phone · add it again', color: 'error' as const, icon: 'i-lucide-file-x' }
    case 'failed': return { label: 'Upload failed · tries again when you\'re back online', color: 'error' as const, icon: 'i-lucide-cloud-alert' }
    default: return { label: 'Saved on this phone · waiting to upload', color: 'neutral' as const, icon: 'i-lucide-smartphone' }
  }
})
</script>

<template>
  <div v-if="showActions || clip || other" :class="props.part === 'all' ? 'space-y-2' : undefined">
    <template v-if="showActions">
      <input
        ref="pickInput"
        type="file"
        :accept="props.photo ? 'image/*' : 'video/*'"
        class="hidden"
        @change="onPick"
      >
      <UButton
        v-if="props.buttonLabel"
        :icon="done ? 'i-lucide-check' : 'i-lucide-plus'"
        :label="props.buttonLabel"
        :color="done ? 'success' : 'primary'"
        variant="soft"
        :size="props.size"
        :loading="checking"
        :aria-label="clip ? `Replace the clip for ${props.label}` : other ? `${props.label}: added on ${otherPhone}` : `Add a clip for ${props.label}`"
        @click="pickInput?.click()"
      />
      <!-- icon only on phones; label from sm up -->
      <UButton
        v-else
        :icon="clip ? 'i-lucide-replace' : other ? 'i-lucide-check' : 'i-lucide-plus'"
        :color="clip ? 'neutral' : other ? 'success' : 'primary'"
        :variant="clip ? 'ghost' : 'soft'"
        :size="props.size"
        :loading="checking"
        :aria-label="clip ? `Replace the clip for ${props.label}` : other ? `${props.label}: added on ${otherPhone}` : `Add a clip for ${props.label}`"
        @click="pickInput?.click()"
      >
        <span class="hidden sm:inline">{{ clip ? 'Replace' : other ? 'Added' : props.photo ? 'Add photo' : 'Add clip' }}</span>
      </UButton>
    </template>

    <!-- added on another phone: just who has it -->
    <p v-if="showClip && !clip && other" class="flex items-center gap-1.5 rounded-md border border-default px-2 py-1.5 text-sm text-muted">
      <UIcon name="i-lucide-smartphone" class="size-4 shrink-0" />
      <span class="min-w-0 flex-1 truncate">
        {{ other.fileName }} · on {{ otherPhone }}{{ other.state === 'uploaded' ? ' · uploaded' : '' }}<template v-if="otherShots">
          · also for {{ otherShots }} other shot{{ otherShots === 1 ? '' : 's' }}
        </template>
      </span>
      <UButton
        v-if="broll && other.state === 'uploaded'"
        icon="i-lucide-copy-plus"
        size="xs"
        color="neutral"
        variant="ghost"
        :aria-label="`Use the clip for ${props.label} for more shots`"
        title="Use for more shots"
        @click="emit('reuse', props.target)"
      />
      <UButton
        v-if="other.state === 'uploaded' && other.path"
        icon="i-lucide-external-link"
        size="xs"
        color="neutral"
        variant="ghost"
        :loading="opening"
        :aria-label="`View the clip for ${props.label} in Dropbox`"
        title="View in Dropbox"
        @click="viewInDropbox(other.path)"
      />
    </p>

    <div v-if="showClip && clip" class="space-y-2 rounded-md border border-default p-2">
      <div class="flex items-center gap-2">
        <UIcon :name="props.photo ? 'i-lucide-file-image' : 'i-lucide-file-video'" class="size-5 shrink-0 text-muted" />
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium text-highlighted">
            {{ clip.name }}
          </p>
          <p class="text-xs text-muted tabular-nums">
            {{ formatFileSize(clip.size) }}<template v-if="clip.details">
              · {{ clip.details }}
            </template><template v-if="otherShots">
              · also for {{ otherShots }} other shot{{ otherShots === 1 ? '' : 's' }}
            </template>
          </p>
        </div>
        <UButton
          v-if="clip.state === 'uploaded' && clip.path?.startsWith('/')"
          icon="i-lucide-external-link"
          color="neutral"
          variant="ghost"
          size="sm"
          :loading="opening"
          :aria-label="`View the clip for ${props.label} in Dropbox`"
          title="View in Dropbox"
          @click="viewInDropbox(clip.path!)"
        />
        <UButton
          v-if="broll"
          icon="i-lucide-copy-plus"
          color="neutral"
          variant="ghost"
          size="sm"
          :aria-label="`Use the clip for ${props.label} for more shots`"
          title="Use for more shots"
          @click="emit('reuse', props.target)"
        />
        <UButton
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="sm"
          :aria-label="otherShots ? `Take the clip off ${props.label}` : `Remove the clip for ${props.label}`"
          @click="removeClip"
        />
      </div>

      <UProgress v-if="clip.state === 'uploading'" :model-value="Math.round(clip.progress * 100)" size="sm" />
      <div class="flex flex-wrap gap-1.5">
        <UBadge
          :label="badge.label"
          :color="badge.color"
          :icon="badge.icon"
          variant="subtle"
          class="whitespace-normal"
          :ui="{ leadingIcon: clip.state === 'uploading' ? 'animate-spin' : undefined }"
        />
        <UTooltip v-if="clip.issues.length" :text="clip.issues.join(' ')">
          <UBadge
            :label="`${clip.issues.length} check${clip.issues.length === 1 ? '' : 's'} failed`"
            color="warning"
            icon="i-lucide-triangle-alert"
            variant="outline"
          />
        </UTooltip>
      </div>

      <template v-if="clip.url && clip.state !== 'uploading'">
        <video
          :src="clip.url"
          controls
          playsinline
          preload="metadata"
          class="max-h-48 w-full rounded bg-black"
        />
      </template>
    </div>
  </div>
</template>
