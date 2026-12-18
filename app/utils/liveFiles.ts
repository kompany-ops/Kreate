import type { Manifest } from '#shared/utils/manifest'

/**
 * recipes.json: every recipe the manifest makes. Written when the shoot goes Live, and again with
 * each new batch, so the renderer gets the recipes as Kreate builds them now (ids stay the same; a
 * fix to how b-roll is picked reaches the next batch).
 */
export async function writeRecipesFile(base: string, shootCode: string, manifest: Manifest, recipes = buildRecipes(manifest), textRecipes = buildTextRecipes(manifest).recipes) {
  await dropboxUploader.writeText(`${base}/recipes.json`, JSON.stringify({
    // 8 only with beat sections (contract §7c): older Klips refuse a newer file
    schema_version: recipesFileVersion(recipes),
    shoot: shootCode,
    manifest_version: manifest.version,
    generated_at: manifest.generated_at,
    // file paths are relative to the shoot's edited/ folder; a treated version uses the same takes,
    // and the renderer composes the treatment from their blocks (b-roll under every take it covers
    // for greenscreen and picture-in-picture)
    // Face to camera written out as a treatment (recipes.json 6): every video is treated. Text videos
    // (recipes.json 7, contract §7b) sit beside them, `kind: "text"`, batched on their own (TB##)
    recipes: [...recipesForFile(recipes), ...textRecipes.map(textRecipeForFile)]
  }, null, 2))
}

/**
 * A Live manifest's files in the shoot's folder: `manifest.json`, every recipe (`recipes.json`) and,
 * for a shoot with static formats, every static recipe (`statics.json`, docs/contract-kanvas.md).
 * Written when the shoot goes Live, and again when a setting that only shapes the recipes (wording
 * mixes) changes before the first batch. Returns the recipes.
 */
export async function writeLiveFiles(base: string, shootCode: string, manifest: Manifest) {
  const recipes = buildRecipes(manifest)
  const text = buildTextRecipes(manifest)
  if (!recipes.length && !text.recipes.length) {
    throw new Error(`These edits make no recipes: check the problems above${text.missing.length ? ` (text videos: ${text.missing.join('; ')})` : ''}`)
  }
  await dropboxUploader.writeText(`${base}/manifest.json`, JSON.stringify(manifest, null, 2))
  // every recipe, b-roll and all: batches reference them by id
  await writeRecipesFile(base, shootCode, manifest, recipes, text.recipes)
  // static ads (Kanvas): every static recipe, grouped by channel
  const statics = staticInputFromManifest(manifest)
  if (statics) {
    await dropboxUploader.writeText(`${base}/statics.json`, JSON.stringify(staticsFile({
      shoot: shootCode,
      manifestVersion: manifest.version,
      generatedAt: manifest.generated_at,
      planHash: manifest.plan_hash,
      recipes: buildStaticRecipes(statics)
    }), null, 2))
  }
  return recipes
}
