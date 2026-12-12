<script setup lang="ts">
import type { LicenseApp } from '#shared/utils/licenseApps'
import { LICENSE_APPS } from '#shared/utils/licenseApps'

// Connecting Klip or Kanvas: the app shows a code and opens its activation page (the code filled
// in). The member checks it matches, picks the org it's for, and approves; the app then gets its
// license. Signing in first comes back here. The page names the app the code came from (it's
// stored with the code), or the page's own app until a code is typed.
const props = defineProps<{ app: LicenseApp }>()

const route = useRoute()
const { orgs, currentOrg, load } = useOrg()
await load()

const code = ref(String(route.query.code ?? ''))
const orgId = ref(currentOrg.value?.id ?? orgs.value[0]?.id)
const orgItems = computed(() => orgs.value.map(org => ({ label: org.name, value: org.id })))

/** "kq7xm2pd" -> "KQ7X-M2PD" as it's typed */
const normalised = computed(() => code.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))
watch(normalised, (value) => {
  const shown = value.length > 4 ? `${value.slice(0, 4)}-${value.slice(4)}` : value
  if (shown !== code.value) code.value = shown
}, { immediate: true })

const valid = ref<boolean | null>(null)
const codeApp = ref<LicenseApp | null>(null)
watch(normalised, async (value) => {
  valid.value = null
  if (value.length !== 8) return
  const result = await $fetch<{ valid: boolean, app: LicenseApp | null }>('/api/license/device/check', { query: { code: value } }).catch(() => ({ valid: false, app: null }))
  if (normalised.value !== value) return
  valid.value = result.valid
  codeApp.value = result.app
}, { immediate: true })

const shown = computed(() => LICENSE_APPS[codeApp.value ?? props.app])
useHead({ title: () => `Connect ${shown.value.name}` })

const done = ref<'approved' | 'denied' | null>(null)
const error = ref('')
const sending = ref(false)
async function answer(approve: boolean) {
  sending.value = true
  error.value = ''
  try {
    await $fetch('/api/license/device/approve', { method: 'POST', body: { code: normalised.value, orgId: orgId.value, approve, app: codeApp.value ?? props.app } })
    done.value = approve ? 'approved' : 'denied'
  } catch (failure) {
    error.value = (failure as { data?: { statusMessage?: string } }).data?.statusMessage ?? (failure as Error).message
  }
  sending.value = false
}

const orgName = computed(() => orgs.value.find(org => org.id === orgId.value)?.name)
</script>

<template>
  <div class="flex min-h-dvh items-center justify-center p-4">
    <UCard class="w-full max-w-sm" :ui="{ body: 'space-y-4' }">
      <div class="text-center">
        <UIcon :name="shown.icon" class="size-10 text-primary" />
        <h1 class="mt-2 text-xl font-semibold text-highlighted">
          Connect {{ shown.name }}
        </h1>
      </div>

      <template v-if="done === 'approved'">
        <p class="text-center text-sm text-muted">
          {{ shown.name }} is connected to {{ orgName }}. You can close this tab and go back to it.
        </p>
      </template>
      <template v-else-if="done === 'denied'">
        <p class="text-center text-sm text-muted">
          Cancelled: {{ shown.name }} wasn't connected. You can close this tab.
        </p>
      </template>
      <template v-else>
        <p class="text-center text-sm text-muted">
          Check this matches the code {{ shown.name }} is showing. Only approve a code you started yourself.
        </p>
        <UFormField label="Code" :error="valid === false ? `That code has expired or was already used. Start again in ${shown.name}.` : false">
          <UInput v-model="code" class="w-full" size="xl" :ui="{ base: 'text-center font-mono tracking-widest' }" placeholder="XXXX-XXXX" autofocus />
        </UFormField>
        <UFormField v-if="orgs.length > 1" label="Account">
          <USelect v-model="orgId" :items="orgItems" class="w-full" />
        </UFormField>
        <p v-if="error" class="text-sm text-error">
          {{ error }}
        </p>
        <div class="flex gap-2">
          <UButton class="flex-1" block label="Approve" :loading="sending" :disabled="!valid || !orgId" @click="answer(true)" />
          <UButton color="neutral" variant="subtle" label="Cancel" :disabled="!valid || sending" @click="answer(false)" />
        </div>
      </template>
    </UCard>
  </div>
</template>
