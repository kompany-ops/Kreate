# Kreate ↔ Kanvas contract

contract_version: 3

The agreement between **Kreate** (which decides which static ads exist) and **Kanvas** (which prepares assets and renders them). This file is identical in both repos: Kreate's `docs/contract-kanvas.md` and Kanvas's `docs/contract.md`, each with the example index beside it (`contract-kanvas/_kanvas.example.json` here, `contract/_kanvas.example.json` there). It works like the Kreate ↔ Klip contract (`docs/contract.md`) and sits beside it: Klip edits a shoot's video, Kanvas makes its static ads, and they share the shoot folder.

## 1. Who does what

| Tool | Reads | Writes | Decides |
|---|---|---|---|
| **Kreate** | `edited/_kanvas.json` | `manifest.json` (`plan.static`, `static_assets`), `statics.json`, `batches/SB##.json`, `raw/…/stills/` (photos from the checklist) | which static formats, variants, copy and wordings exist; which static recipes exist; what each flag means |
| **Kanvas, prep** | `manifest.json`, `raw/`, `edited/` (Klip's takes, for frames) | cut-outs and frames in `edited/`, `<root>/_kanvas/plates/`, `edited/_kanvas.json` | how assets are cut out; which frames make good avatars |
| **Kanvas, render** | `statics.json`, `batches/SB##.json`, `edited/`, `_kanvas.json` | `renders/SB##/…`, `edited/_kanvas.json` | how each ad looks; nothing about which ads exist |

Kanvas has no rules of its own about which ads to make, and Kreate never reads Kanvas's images except to show them for review.

## 2. Folders

Additions to Kreate's folder tree (spec §10d), relative to the Dropbox `UGC/` root:

```
UGC/
  _kanvas/plates/<format code>/<reference hash>.png     plates, per format, shared by every shoot
  [brand]/_kit/                                         the brand kit's files in Dropbox: logo/, fonts/, packshots/
  [brand]/[product]/shoots/[S###]/
    raw/stills/product/<photo>                          product stills: the shoot's, one photo each, taken once by anyone (v3)
    raw/[channel]/stills/avatar/<photo>                 avatar stills: one photo each on every channel (v3)
    edited/stills/product/…                             <photo>.cutout.png (product stills' cut-outs)
    edited/[channel]/stills/…                           <photo>.cutout.png, frame-<take>-<n>.png
    edited/_kanvas.json                                 Kanvas's index (§5)
    statics.json                                        every valid static recipe, grouped by channel (§4)
    batches/SB01.json, SB01.csv                         static batches (§6)
    renders/SB01/[channel]/[recipe id].<size>.png       e.g. ….4x5.png; sizes 1x1, 4x5, 9x16
```

Kreate makes the shoot's still folders and the brand's `_kit/` folders when it builds the shoot's folders. Packshots go in `_kit/packshots/` by hand.

## 3. The static plan (`manifest.json` → `plan.static`)

Present when the shoot has static formats; absent otherwise. It's written when the shoot is planned and again when it's sent for editing (the plan Kanvas preps from), and in every Live manifest. `plan_hash` covers it (without the signed links), so Kanvas copies the manifest's `plan_hash` into its index as Klip does.

```ts
interface PlanStatic {
  wording_variations: number            // extra recipes per copy from mixing its slots' other wordings
  formats: {
    code: string                        // "SF03"
    name: string
    description: string | null          // what it is
    mechanism: string | null            // why it works
    slots: { key: string, label: string, max_words: number | null, guidance: string | null, example: string | null, required: boolean,
             kind?: 'text' | 'thread' }[]   // kind: 'text' when absent; 'thread' is a text conversation (§3a)
    variants: ('text' | 'text_product' | 'text_avatar' | 'text_product_avatar')[]
    rules: { always: string[], never: string[] }
    references: { path: string, source_url: string | null, url?: string }[]   // example ads; url: a signed link, valid 30 days
    plate: boolean                      // work from a blank plate of the reference
    text_render: 'ai' | 'overlay' | 'template'   // the image model writes the copy, Kanvas sets it in type, or a built-in screen (§3a)
    template: 'ios-notes' | 'ios-airdrop' | 'ios-messages' | null   // set exactly when text_render is 'template'
    sizes: ('1x1' | '4x5' | '9x16')[]
  }[]
  brand_kit: {                          // null: no kit; take the look from the references and the stills
    colors: { name: string, hex: string }[]
    fonts: { role: 'headline' | 'body', family: string, file: string | null, url?: string }[]   // a file only for overlay formats
    logos: { path: string, use: 'light' | 'dark' | 'mark', url?: string }[]
    style_notes: string | null
    rules: { always: string[], never: string[] }   // on top of every format's
    dropbox_path: string | null         // the brand's _kit/ folder (packshots in packshots/)
  } | null
  copies: {
    code: string                        // "A02"
    format: string                      // its static format's code
    channel: string | null              // the channel it's for; null: every channel on the shoot
    feature: string | null              // the product feature it's about
    slots: { slot: string, text: string, alternates: { text: string }[] }[]   // as written
    filled: Record<string, { slot: string, text: string, alternates: string[] }[]>   // per channel slug, slots filled
  }[]
  stills: { id: string, kind: 'product' | 'avatar', description: string, feature: string | null }[]   // one photo each (v3): product for the shoot, avatar on each channel
}
```

### 3a. Template formats

A template format is one of Kanvas's built-in phone screens, drawn by code and filled with the copy: no image model, no example ad needed, and no cost. People can't make new templates; a new one comes with a Kanvas release and a change to this table. Kreate's format editor offers **Made as: AI / iPhone template**; picking a template fixes the format's slots, variants and sizes to the template's, as below.

| `template` | What it shows | Slots (key, kind, limit) | Variants | Sizes |
|---|---|---|---|---|
| `ios-notes` | an iPhone Notes page, no branding | `title` (text, about 80 characters), `body` (text) | `text` | `9x16` |
| `ios-airdrop` | an AirDrop request offering the product photo, over a blur of it | `sender` (text, about 28 characters) | `text_product` | `9x16` |
| `ios-messages` | an iMessage conversation | `contact` (text, about 24 characters), `thread` (thread) | `text`, `text_product` | `9x16` |

A **thread** slot holds one message per line, each starting `them:` or `me:` (a line without one continues the message before it). A line that is only `[photo]` is a picture message of the product, allowed only on `text_product`; a message that is only one to three emoji is shown large, as iOS does. Kreate's copy editor shows a thread slot as a conversation and checks each line starts with `them:` or `me:`.

```
them: is that the stuff for joint pain?? 🐶
me: yes!! 3 weeks in and he's running again
me: [photo]
```

Copy longer than the screen holds is shrunk to fit; past the smallest size it is cut off and flagged `copy_too_long`.

A Live manifest also has `static_assets`: each still's photos as filed, relative to the shoot folder.

```ts
static_assets: { product: string[] /* the shoot's */, avatar: Record<string /* channel */, string[]> }
```

## 4. `statics.json` (Kreate writes, when the shoot goes Live)

```ts
interface StaticsFile {
  schema_version: 1
  shoot: string
  manifest_version: number
  generated_at: string
  plan_hash: string | null
  channels: Record<string, StaticRecipe[]>
}

interface StaticRecipe {
  id: string                    // "S001_topdognix_SF03.text_product_A02.1.2_<hash of asset picks>";
                                // a person variant from a take adds the person: "S001_topdognix_joe_SF03.text_avatar_A02_<hash>"
  channel: string
  person: string | null         // the person whose take shows them; null on text and text_product, and when the channel's avatar still shows
  format: string                // static format code, "SF03"
  variant: 'text' | 'text_product' | 'text_avatar' | 'text_product_avatar'
  copy: { code: string, wordings: number[],          // "A02", which wording of each slot (1 = the first)
          slots: Record<string, string> }            // slot key → final text, slots filled
  assets: { product?: string[], avatar?: string[] }  // picks, relative to the shoot folder
  sizes: ('1x1' | '4x5' | '9x16')[]
}
```

- **Which recipes exist** (Kreate's rules): one format, one variant, one copy (one wording of each slot), for one channel. `text` is always made. `text_product` (and `text_product_avatar`) is made on every channel when the shoot has a product still, with one of them, rotated across recipes: Kanvas never draws the product itself, so with no product still there is no product recipe. Person variants are made once on a channel with an avatar still (`person` null, `assets.avatar` that still); on a channel without one, once per person on it with a filmed hook or CTA (their first wordings, `assets.avatar` a take in `edited/` to take a frame from).
- **Asset paths** are relative to the shoot folder: `raw/…/stills/…` for photos as filmed, `edited/…` for takes. Kanvas maps a photo to its own cut-out (in `edited/`, listed in its index) when it renders.
- The format's definition and the brand kit are in `manifest.json` → `plan.static`: a recipe only names them.
- Same inputs, same IDs. Recipes are fixed once Live; batches name them by ID.

## 5. `edited/_kanvas.json` (Kanvas writes)

```ts
interface KanvasIndex {
  schema_version: 1             // this contract's version
  kanvas_version: string
  plan_hash: string             // the manifest's plan_hash Kanvas worked from
  shoot: string
  updated_at: string
  assets: { file: string, kind: 'cutout' | 'frame', of: string, person?: string }[]   // file and of: relative to the shoot folder
  renders: {
    recipe: string
    batch: string               // "SB01"
    status: 'rendered' | 'failed'
    files: Partial<Record<'1x1' | '4x5' | '9x16', string | null>>   // relative to the shoot folder
    product: 'from_still' | 'none'
    flags: { code: 'text_mismatch' | 'rule_breach' | 'composition' | 'copy_too_long', size?: string, note: string }[]
    attempts: number
    model: string
  }[]
}
```

Kanvas rewrites the whole file each time; renders from every static batch stay in it.

## 6. Static batches (Kreate writes)

`batches/SB01.json`:

```ts
{ schema_version: 1, shoot: string, batch: 'SB01', medium: 'static', manifest_version: number, generated_at: string,
  statics_file: 'statics.json', renders_folder: 'renders/SB01', recipes: string[] }
```

and `batches/SB01.csv` for people. Kanvas renders each recipe into `renders/SB01/<channel>/<recipe id>.<size>.png`, in every size its recipe lists.

## 7. What Kreate does with the index

- **Review before submitting.** A static batch reads `_kanvas.json` and shows each of its ads with its sizes and flags. Every flag is a warning beside the ad and none blocks: `text_mismatch` (the text isn't quite the copy), `rule_breach` (may break a rule), `composition` (layout looks off), `copy_too_long` (the copy didn't fit and was cut off, or is too long to read easily).
- Kreate refuses an index with a `schema_version` it doesn't know, or one that isn't valid, with a clear message, rather than guessing. An index for another `plan_hash` is shown with a warning: the plan changed after Kanvas ran.

## 8. Trying a format (Kreate → Kanvas, by file)

A format can be tried before any shoot uses it. Kreate's Library has **Try in Kanvas** on each format that's on, which asks for a brand (for its kit) and saves a file, `<format code>.kanvas-try.json`; Kanvas opens it (`kanvas try <file>`, or drop it on the app) and makes one draft ad, for a few cents. Nothing is written back, and no account or Dropbox link is needed.

```ts
interface TryFile {
  kind: 'kanvas-try'
  contract_version: number              // this contract's version
  generated_at: string
  format: PlanStatic['formats'][number] // as in §3, references with signed links (valid 7 days)
  brand: { name: string } | null
  product: { name: string } | null      // the brand's product chosen with it, if any
  brand_kit: PlanStatic['brand_kit']    // the brand's kit, as in §3; null without one
  copy: Record<string, string>          // slot key → sample text: each slot's example, else its label
}
```

Kanvas makes the format's first variant that needs no photo; for a product variant it asks for a product photo on the spot. If the example ad or the rules don't work, the person sees it before a shoot is planned around the format.

## 9. The catalogue of tested formats

Organisations use only static formats Kanvas has tested (2026-12-11). Kanvas keeps the list in `docs/catalogue.json`; Kreate copies it to `docs/kanvas-catalogue.json`, with each format's example ad (`example`) in its `public/kanvas/`.

- Each format has a stable `id` (e.g. `sale-banner`) and everything §3 has for a format: `name`, `description`, `mechanism`, `text_render`, `template`, `slots`, `variants`, `sizes`, `rules` and `plate`. `catalogue_version` goes up with every change.
- Kanvas adds a format once it passes its quality bar, and changes one only to what it has tested again. Nobody makes or proposes formats in Kreate.
- An organisation turns catalogue formats on. Each gets an SF code there, and Kreate always reads its definition from the catalogue, so the plan (§3) has the catalogue's definition under that organisation's code. An AI format's example ad is its reference.
- Formats from before the catalogue are archived as untested, and a draft shoot with one can't be planned until it's taken off.

The plan and the files Kanvas reads don't change, so this doesn't change `contract_version`.

## 10. Changing this contract

- The `contract_version` line at the top changes with every change. Both copies of this file and the example change together.
- Kreate's tests check its copy has the same `contract_version` as the example's `schema_version` and as Kanvas's copy where it can see it (`../Kanvas/docs/contract.md`), and read the example the way this file says. They check the catalogue against Kanvas's (`../Kanvas/docs/catalogue.json`) the same way.

## 11. Decisions

- **Assets relative to the shoot folder** (2026-11-20): recipes name photos as filmed in `raw/` (or takes in `edited/`); Kanvas maps them to its cut-outs, so Kreate builds recipes without waiting for Kanvas's prep.
- **Avatar stills under one channel** (2026-11-20; replaced in version 3): a person's avatar stills were filed under the first of their channels on the shoot.
- **One photo per still** (2026-12-12, version 3): a still is one photo. A product still is the shoot's, taken once by anyone (`raw/stills/product/`), and every channel's product recipes use it; an avatar still is each channel's (`raw/<channel>/stills/avatar/`), so a person variant there shows the channel's face. `plan.static.stills` has no `count`, and `static_assets` is `{ product: string[], avatar: Record<channel, string[]> }`.
- **Scores**: static batches are scored apart from video's. Elements are the static format, the variant, the copy (with its wordings) and the person in a person variant, kept as `avatar` so it never mixes with video's `person`.
- **No drawn products** (2026-12-09, version 2): the product always comes from a photo, never drawn by the image model, since a drawn label can't be checked against anything. No product still, no product recipe; `generated_product` and `product: 'generated'` are gone.
- **Template formats** (2026-12-09, version 2): iPhone screens drawn by code (§3a), 9x16 only, with a `thread` slot kind for conversations, and the `copy_too_long` flag.
- **Trying a format** (2026-12-09, version 2): by a file Kreate saves and Kanvas opens (§8), so a try needs no sign-in or API between the two.
- **Only tested formats** (2026-12-11): organisations turn on formats from Kanvas's catalogue (§9) and can't make or propose their own.
