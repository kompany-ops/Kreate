import type { LoadedShoot } from '#shared/utils/loadShoot'
import type { Manifest } from '#shared/utils/manifest'
import type { TextElementKind, TextRecipe } from '#shared/utils/textRecipes'
import type { Score } from '#shared/utils/batchLoop'
import type { BatchRow, BatchStatus } from '~/composables/useBatchLoop'

/**
 * A Live shoot's text video batch loop (docs/contract.md §7b): its text recipes (from the Live
 * manifest), its text batches (TB##), their element scores and the elements dropped or kept by hand.
 * Apart from talking videos' and statics', so scores never mix, except a hook used as text: it's the
 * same element as the talking hook, so its scores from every batch count and a hook dropped for one
 * is dropped for both.
 */
export function useTextBatchLoop(bundle: Ref<LoadedShoot>) {
  const db = useDb()
  const shoot = computed(() => bundle.value.shoot)
  const manifest = shallowRef<Manifest | null>(null)
  const batches = ref<BatchRow[]>([])
  const scores = ref<{ shortlist_id: string, element_kind: string, element_key: string, score: string }[]>([])
  /** hook scores from the shoot's other measured batches (a hook used as text is that hook) */
  const hookScores = ref<{ element_kind: string, element_key: string, score: string }[]>([])
  const overrides = ref<{ element_kind: string, element_key: string, dropped: boolean }[]>([])
  const loading = ref(false)

  async function load() {
    if (shoot.value.status !== 'edited' || !bundle.value.text?.formats.length) return
    loading.value = true
    try {
      const [latest, rows, others, dropped] = await Promise.all([
        db.from('shoot_manifests').select('data').eq('shoot_id', shoot.value.id).order('version', { ascending: false }).limit(1).maybeSingle(),
        db.from('shoot_shortlists').select('id, code, size, entry_ids, manifest_version, status, status_at, exploit_share, created_at').eq('shoot_id', shoot.value.id).eq('medium', 'text').order('code'),
        db.from('shoot_shortlists').select('id').eq('shoot_id', shoot.value.id).neq('medium', 'text').eq('status', 'measured'),
        db.from('shoot_element_overrides').select('element_kind, element_key, dropped').eq('shoot_id', shoot.value.id).in('element_kind', [...TEXT_ELEMENT_KINDS])
      ])
      manifest.value = (latest.data?.data ?? null) as Manifest | null
      batches.value = (rows.data ?? []) as BatchRow[]
      overrides.value = dropped.data ?? []
      const ids = batches.value.map(batch => batch.id)
      const otherIds = (others.data ?? []).map(row => row.id)
      const [scored, hooks] = await Promise.all([
        ids.length ? db.from('batch_scores').select('shortlist_id, element_kind, element_key, score').in('shortlist_id', ids) : { data: [] },
        otherIds.length ? db.from('batch_scores').select('element_kind, element_key, score').in('shortlist_id', otherIds).eq('element_kind', 'hook') : { data: [] }
      ])
      scores.value = scored.data ?? []
      hookScores.value = hooks.data ?? []
    } finally {
      loading.value = false
    }
  }
  watch(() => [shoot.value.id, shoot.value.status], load, { immediate: true })

  const built = computed(() => manifest.value ? buildTextRecipes(manifest.value) : { recipes: [] as TextRecipe[], missing: [] as string[] })
  const recipes = computed(() => built.value.recipes)
  const missing = computed(() => built.value.missing)
  const recipeById = computed(() => new Map(recipes.value.map(recipe => [recipe.id, recipe])))
  const batched = computed(() => new Set(batches.value.flatMap(batch => batch.entry_ids)))
  const measuredIds = computed(() => new Set(batches.value.filter(batch => batch.status === 'measured').map(batch => batch.id)))
  const records = computed(() => elementRecords([...scores.value.filter(row => measuredIds.value.has(row.shortlist_id)), ...hookScores.value], overrides.value))
  const canBatch = computed(() => batches.value.every(batch => batch.status === 'measured'))
  const used = computed(() => recipes.value.length ? batched.value.size / recipes.value.length : 0)

  const batchRecipes = (batch: BatchRow) => batch.entry_ids.map(id => recipeById.value.get(id)).filter((recipe): recipe is TextRecipe => !!recipe)
  const scoresOf = (batch: BatchRow) => new Map(scores.value.filter(row => row.shortlist_id === batch.id).map(row => [`${row.element_kind}:${row.element_key}`, row.score as Score]))

  async function setScore(batch: BatchRow, kind: TextElementKind, key: string, score: Score | null) {
    if (score) must(await db.from('batch_scores').upsert({ shortlist_id: batch.id, element_kind: kind, element_key: key, score, updated_at: new Date().toISOString() }))
    else must(await db.from('batch_scores').delete().eq('shortlist_id', batch.id).eq('element_kind', kind).eq('element_key', key))
    scores.value = [
      ...scores.value.filter(row => !(row.shortlist_id === batch.id && row.element_kind === kind && row.element_key === key)),
      ...(score ? [{ shortlist_id: batch.id, element_kind: kind, element_key: key, score }] : [])
    ]
  }
  async function setDropped(kind: TextElementKind, key: string, dropped: boolean | null) {
    if (dropped === null) must(await db.from('shoot_element_overrides').delete().eq('shoot_id', shoot.value.id).eq('element_kind', kind).eq('element_key', key))
    else must(await db.from('shoot_element_overrides').upsert({ shoot_id: shoot.value.id, element_kind: kind, element_key: key, dropped }))
    overrides.value = [
      ...overrides.value.filter(row => !(row.element_kind === kind && row.element_key === key)),
      ...(dropped === null ? [] : [{ element_kind: kind, element_key: key, dropped }])
    ]
  }
  async function setStatus(batch: BatchRow, status: BatchStatus) {
    const at = new Date().toISOString()
    must(await db.from('shoot_shortlists').update({ status, status_at: at }).eq('id', batch.id))
    Object.assign(batch, { status, status_at: at })
  }

  return { manifest, batches, scores, overrides, loading, load, recipes, missing, batched, records, canBatch, used, batchRecipes, scoresOf, setScore, setDropped, setStatus }
}

export type TextBatchLoop = ReturnType<typeof useTextBatchLoop>
