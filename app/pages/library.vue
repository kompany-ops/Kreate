<script setup lang="ts">
const route = useRoute()
const router = useRouter()
const { load } = useRefData()
const { isPublisher } = useAccess()
await load()

// `help` is shown from the question mark beside each tab.
const allTabs = [
  {
    label: 'Hooks',
    value: 'hooks',
    icon: 'i-lucide-anchor',
    help: 'The opening line that stops the scroll, said on camera with sync audio. A line that uses a channel slot is filmed once per channel; one that doesn\'t is filmed once and used on every channel. Types are the kind of opening each hook uses (Confession, Curiosity, Newness…).'
  },
  {
    label: 'CTAs',
    value: 'ctas',
    icon: 'i-lucide-megaphone',
    help: 'The closing call to action, said on camera with sync audio. Any CTA can follow any VO.'
  },
  {
    label: 'Formats',
    value: 'formats',
    icon: 'i-lucide-layout-template',
    help: 'A format is the structure of a VO: its beats and target length. Any CTA can follow any VO. VOs themselves are written in each shoot, for its product. Each format shows how many VOs are built on it.'
  },
  {
    label: 'Formats',
    value: 'statics',
    icon: 'i-lucide-layout-template',
    help: 'Static ad formats: reusable structures for image ads (a Notes app screenshot, an offer-first banner…), each with its copy slots, the variants it can be made in (text, with the product, with a person), rules and example ads. Copy is written in each shoot, for its product, and Kanvas makes the ads.'
  },
  {
    label: 'B-roll',
    value: 'broll',
    icon: 'i-lucide-film',
    help: 'B-roll that outlives its shoot: every Live shoot\'s b-roll goes into its product\'s library, or the general one when the product isn\'t in it, so later shoots can use it instead of filming it again.'
  },
  {
    label: 'Treatments',
    value: 'treatments',
    icon: 'i-lucide-wand-sparkles',
    help: 'Ways a finished video is presented: face to camera or over b-roll, a search bar, a text thread, greenscreen… Every one switched on is applied to every recipe that has what it needs, as an extra version.'
  }
]
// The Library is split like the content it makes (Joe, 2026-12-04): Videos, either Structured
// (hook + VO + CTA, said on camera) or Text (on-screen text over shots, with music), and Statics.
// Hooks and B-roll serve both kinds of video, so they're in both groups.
const textTabs = [
  {
    label: 'Text',
    value: 'text',
    icon: 'i-lucide-type',
    help: 'The words on screen in a text video, line by line. Library hooks can be used as text too, and are scored as that hook.'
  },
  {
    label: 'Formats',
    value: 'text-formats',
    icon: 'i-lucide-layout-template',
    help: 'A text video format is the shots behind the text, in order (clips or stills, filmed per channel like b-roll), and the songs that suit it. The same text can go over several formats.'
  },
  {
    label: 'Music',
    value: 'music',
    icon: 'i-lucide-music',
    help: 'Tracks for text videos. Every one must be cleared for paid ads with no attribution: licensed (with proof) or CC0 and public domain, which you can find here.'
  }
]
const tabOf = (value: string) => [...allTabs, ...textTabs].find(t => t.value === value)!
// treatments are how a creator's videos are cut, and static formats and text videos aren't shared
// with partners yet: a brand account has neither
const allGroups = [
  { label: 'Structured videos', value: 'structured', icon: 'i-lucide-clapperboard', tabs: ['hooks', 'formats', 'ctas', 'treatments', 'broll'] },
  { label: 'Text videos', value: 'text', icon: 'i-lucide-type', tabs: ['hooks', 'text', 'text-formats', 'music', 'broll'] },
  { label: 'Statics', value: 'statics', icon: 'i-lucide-image', tabs: ['statics'] }
]
const groups = isPublisher.value
  ? [{ ...allGroups[0]!, tabs: ['hooks', 'formats', 'ctas'] }]
  : allGroups

// Hooks has two views: the hook scripts, and the types they're tagged with
const hookViews = [
  { label: 'Scripts', value: 'scripts', icon: 'i-lucide-text-quote' },
  { label: 'Types', value: 'types', icon: 'i-lucide-compass' }
]

// The open group, tab (and Hooks view) live in the URL so they survive reloads and can be linked.
// Old links still work: a tab only one group has opens that group (?tab=statics), and the old
// Angles and Hook types tabs open Hooks → Types.
const oldTypesTab = computed(() => route.query.tab === 'angles' || route.query.tab === 'hook-types')
const group = computed({
  get: () => {
    const asked = groups.find(g => g.value === route.query.group)
    if (asked) return asked.value
    const tabValue = String(route.query.tab ?? '')
    return (groups.find(g => g.tabs.includes(tabValue)) ?? groups[0]!).value
  },
  set: value => router.replace({ query: { group: value, tab: groups.find(g => g.value === value)!.tabs[0] } })
})
const groupTabs = computed(() => groups.find(g => g.value === group.value)!.tabs.map(tabOf))
const tab = computed({
  get: () => oldTypesTab.value ? 'hooks' : groupTabs.value.some(t => t.value === route.query.tab) ? String(route.query.tab) : groupTabs.value[0]!.value,
  set: value => router.replace({ query: { group: group.value, tab: value } })
})
const hookView = computed({
  get: () => oldTypesTab.value || route.query.view === 'types' ? 'types' : 'scripts',
  set: value => router.replace({ query: { group: group.value, tab: 'hooks', ...(value === 'types' ? { view: 'types' } : {}) } })
})
</script>

<template>
  <UDashboardPanel id="library">
    <template #header>
      <UDashboardNavbar title="Library">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
      <!-- The tabs' own bottom border is the toolbar's divider, so the active indicator sits on it.
           On phones the tabs are icons only; the label stays for screen readers. -->
      <UDashboardToolbar v-if="groups.length > 1" class="border-b-0">
        <UTabs
          v-model="group"
          :items="groups"
          :content="false"
          size="sm"
          class="w-full sm:w-auto"
          :ui="{ label: 'truncate max-sm:sr-only' }"
        />
      </UDashboardToolbar>
      <UDashboardToolbar class="items-end overflow-visible border-b-0 px-0 sm:px-0">
        <UTabs
          v-model="tab"
          :items="groupTabs"
          :content="false"
          variant="link"
          class="w-full min-w-0"
          :ui="{ list: 'overflow-x-auto overflow-y-hidden border-b-0 px-4 shadow-[inset_0_-1px_0_var(--ui-border)] sm:px-6', indicator: 'bottom-0', label: 'truncate max-sm:sr-only' }"
        >
          <template #trailing="{ item }">
            <UPopover :content="{ side: 'bottom', align: 'start' }">
              <span
                role="button"
                tabindex="0"
                :aria-label="`What are ${item.label}?`"
                class="inline-flex rounded-full text-dimmed hover:text-default"
                @keydown.enter.stop
              >
                <UIcon name="i-lucide-circle-help" class="size-4" />
              </span>
              <template #content>
                <p class="max-w-xs p-3 text-sm text-default">
                  {{ item.help }}
                </p>
              </template>
            </UPopover>
          </template>
        </UTabs>
      </UDashboardToolbar>
    </template>

    <template #body>
      <template v-if="tab === 'hooks'">
        <UTabs
          v-model="hookView"
          :items="hookViews"
          :content="false"
          size="sm"
          color="primary"
          class="mb-4 w-full sm:w-auto sm:self-start"
        />
        <LibraryHooks v-if="hookView === 'scripts'" />
        <LibraryHookTypes v-else />
      </template>
      <LibraryCtas v-else-if="tab === 'ctas'" />
      <LibraryFormats v-else-if="tab === 'formats'" />
      <LibraryStatics v-else-if="tab === 'statics'" />
      <LibraryTexts v-else-if="tab === 'text'" />
      <LibraryTextFormats v-else-if="tab === 'text-formats'" />
      <LibraryMusic v-else-if="tab === 'music'" />
      <LibraryBroll v-else-if="tab === 'broll'" />
      <LibraryTreatments v-else-if="tab === 'treatments'" />
    </template>
  </UDashboardPanel>
</template>
