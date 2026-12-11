<script setup lang="ts">
import type { Row } from '#shared/types/models'

// Try in Kanvas (docs/contract-kanvas.md §8): a file Kanvas opens to make one draft ad of a format,
// with a brand's kit, before any shoot uses it. Nothing comes back: the person sees the ad in Kanvas.
// Open it with `open(row)`.
const db = useDb()
const run = useAction()
const { brands, products } = useRefData()
const format = shallowRef<Row<'static_formats'> | null>(null)
const shown = computed({ get: () => !!format.value, set: (value: boolean) => { if (!value) format.value = null } })
const brand = ref('')
const product = ref('none')
const making = ref(false)
const brandItems = computed(() => brands.value.filter(entry => !entry.archived_at).map(entry => ({ label: entry.name, value: entry.id })))
const productItems = computed(() => [
  { label: 'No product', value: 'none' },
  ...products.value.filter(entry => entry.brand_id === brand.value).map(entry => ({ label: entry.name, value: entry.id }))
])
watch(brand, () => { product.value = 'none' })
defineExpose({ open: (row: Row<'static_formats'>) => { format.value = row } })

async function download() {
  const row = format.value
  if (!row) return
  making.value = true
  await run(async () => {
    const chosenBrand = brands.value.find(entry => entry.id === brand.value) ?? null
    const chosenProduct = products.value.find(entry => entry.id === product.value) ?? null
    const file = await kanvasTryFile(db, catalogueRow(row), chosenBrand, chosenProduct)
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${row.code}.kanvas-try.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    format.value = null
  }, 'Saved: open it in Kanvas (kanvas try, or drop it on the app)')
  making.value = false
}
</script>

<template>
  <UModal v-model:open="shown" :title="format ? `Try ${format.name} in Kanvas` : 'Try in Kanvas'" description="Saves a file Kanvas opens to make one draft ad of this format, for a few cents. Pick a brand for its design kit.">
    <template #body>
      <div class="space-y-4">
        <UFormField label="Brand">
          <USelectMenu v-model="brand" :items="brandItems" value-key="value" placeholder="Pick a brand" class="w-full" />
        </UFormField>
        <UFormField v-if="brand" label="Product" help="Kanvas asks for a product photo when it makes a product variant.">
          <USelect v-model="product" :items="productItems" class="w-full" />
        </UFormField>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton label="Cancel" color="neutral" variant="ghost" @click="format = null" />
        <UButton label="Save the file" icon="i-lucide-download" :loading="making" :disabled="!brand" @click="download" />
      </div>
    </template>
  </UModal>
</template>
