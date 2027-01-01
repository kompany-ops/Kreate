# Kreate ↔ Klip contract

contract_version: 11

Agreed 2026-11-15 · reviewed by Kreate (kreate-47), decisions by Joe · not yet implemented on either side

This is the agreement between the two tools about the files they share in a shoot folder. Each tool keeps its own spec (Kreate `docs/spec.md` §12b, Klip `spec.md`); where they disagree with this document, this document wins and the spec gets fixed. A copy lives in both repos, identical, with the example index in [contract/_klip.example.json](contract/_klip.example.json); see §9.

## 1. Who does what

| Tool | Reads | Writes | Decides |
|---|---|---|---|
| **Kreate** | `edited/_klip.json` | `manifest.json`, `recipes.json`, `batches/*.json`, `raw/` (uploads) | what was filmed, which treatments are on, which recipes exist and which treatments apply to each |
| **Klip, edit** (`klip shoot`) | `manifest.json` (the plan), `raw/`, the raw b-roll of library clips the plan uses (§6b) | `edited/` (building blocks), `edited/_klip.json`, `edited/_review.md`; library clips' edits and their sidecars (§6b) | how each take is cut, captioned and cut out; the text a treatment needs; whether a library clip's edit is current |
| **Klip, render** (ex-Showdog) | `recipes.json`, `batches/*.json`, `edited/`, `edited/_klip.json`, library clips' edits (§8), the design system | `renders/<batch>/…` | nothing: it composes exactly what the recipe and its treatment say |

Klip never decides which recipes or treated versions exist. Kreate never inspects `edited/` media: everything it needs about an edit comes from `_klip.json`. (It still measures raw clips on the phone at upload.)

## 2. Change from today

Today each treatment gets a **treated copy** of every take it applies to (`H01.search-bar.mp4`), and a treated recipe swaps its files for those copies. That goes away.

Instead Klip makes a small, fixed set of **building blocks** per take, and the renderer composes every treatment from them at render time. A treated recipe keeps pointing at the takes themselves; its `treatment` tells the renderer which blocks to use and how.

Why: combinations need no extra files, a design tweak (box size, caption position, search bar look) needs a re-render instead of a re-edit, the retro look can cover the b-roll too, and Klip makes and uploads only what's expensive (an edit, captions, a cut-out, AI text).

## 3. Takes and their roles

Every filmed take is filmed on camera, VO beats included. A VO beat shown as `screen` (text on a phone screen) is not filmed: it has no take, no spot and no files, and Klip never looks for one.

Klip finds the takes from `manifest.json` → `plan.items`, at the spot Kreate's `takeSpot()` gives, relative to `raw/` and `edited/`:

- hook: `<channel>/hooks/<person>/<code>`; its other wordings (the plan item's `alternates`, each with its `option`) are `<code>-<option>` beside it
- CTA: `<channel>/ctas/<person>/<code>`; its other wordings likewise `<code>-<option>`
- VO beat: `<channel>/vo/<person>/<beat folder>/<code>`, where the beat folder is `slugify(beat name)`; wordings 2+ are `<code>-<option>`
- a VO beat's further sections (version 9, §7c): `<code>-p<part>` in the same beat folder, their wordings 2+ `<code>-p<part>-<option>`. Each plan beat entry gives its own `file` and `raw_file`, so Klip can take every spot from there

Each take's **role** sets the editing rules Klip applies (length, camera move, sound effect, captions):

| Take | Role |
|---|---|
| a hook item (every wording) | `hook` |
| a CTA item (every wording) | `cta` |
| a standalone VO's beat named `hook` | `hook` |
| a standalone VO's beat named `cta` | `cta` |
| any other VO beat shown `face`, `broll` or `voice_note` | `beat` |

The role comes from the plan, never from the folder name (this matches Kreate's `sidecarClipOf()`).

Files in `raw/`:

- A raw media file at a take's spot (any extension) is that take.
- **Two or more** media files at one spot: Klip edits neither and lists each under `unknown` with reason `duplicate`.
- A raw media file under `<channel>/b-roll/…`, at any depth, is b-roll. Its folder path (`<channel>/b-roll/<VO code>/<beat>[-p<part>]/<NN>` from version 10, §7d; an older shoot's `<channel>/b-roll/<beat>[/<feature>]` or `…/general`) is kept unchanged in `edited/`; only the extension changes.
- Any other media file is listed under `unknown` with reason `no spot` and not edited.
- Non-media files (`.srt` and the like) are ignored.

## 4. Building blocks

All in `edited/`, at the take's spot. `<spot>` is the path without extension.

| Block | File | What it is | Made for |
|---|---|---|---|
| `clip` | `<spot>.mp4` | The edited take: trimmed, camera move baked in, voice and sound effects mixed and loudness-normalised. **No captions burned in.** H.264 + AAC, 1080×1920. | every take, always |
| `captions` | `<spot>.captions.webm` | The take's captions alone on transparency. No person, no audio. VP9 with alpha. | every take, always |
| `cutout` | `<spot>.cutout.webm` | The speaker alone, background removed, full frame, in place. No audio. VP9 with alpha. | takes in scope of a treatment that needs it |
| `captions-retro` | `<spot>.captions-retro.webm` | The captions in the retro look's throwback style. | takes in scope of a treatment that needs it |
| `words` | `<spot>.words.json` | The take's captions as data: each caption page with its words, timed in seconds on the `clip`, the caption style and where the captions sit, and a hook's text hook. Not media: for revising a video by hand (Klip's Revise in CapCut). | every take, always |
| b-roll | `<same path>.mp4` | Graded, trimmed, muted. | every b-roll clip |

Rules:

- `captions`, `cutout` and `captions-retro` have exactly the `clip`'s length and frame rate, frame for frame, so they can be laid over it (or over anything of the same length) without retiming.
- Picture-in-picture needs no block: the renderer scales the `clip` into the box.
- The block names (`captions`, `cutout`, `captions-retro`) are reserved: Kreate never counts `<spot>.<block>.<ext>` as a clip. New blocks come with a contract version bump.
- B-roll gets no blocks.
- `words` matches the `captions` block: the same pages at the same times, with none past the `clip`'s end. A take with no captions has an empty `pages` list. Kreate never reads it and never counts it as a clip.
- On a hook, the `captions` block also draws the hook's text hook: a short line Klip writes, shown still for the whole hook, clear of the captions. It's in `words.json` as `textHook`.

## 4a. The words file (version 11)

`<spot>.words.json`, beside the take's other blocks:

```json
{
  "schema_version": 1,
  "duration": 4.2,
  "style": "bold-pop",
  "placement": { "x": 0.5, "y": 0.85 },
  "pages": [
    {
      "start": 0.1,
      "end": 0.65,
      "words": [
        { "text": "Meet", "start": 0.1, "end": 0.4 },
        { "text": "Whiskey.", "start": 0.4, "end": 0.6, "emphasis": "color-swap" }
      ]
    }
  ],
  "textHook": { "text": "he has never cared about a toy before", "placement": { "x": 0.5, "y": 0.15 } }
}
```

- `duration` is the `clip`'s length in seconds. `style` and `placement` are the caption style and where its pages sit (0–1 across the safe area); both are null when the take has no captions.
- Each page shows from `start` to `end`. Its words keep their own times, and `emphasis` names the design system's treatment on an emphasised word.
- `textHook` is only on hooks, and only when the design system has the text hook on. It's absent everywhere else.
- It's written whenever the take is edited. A take edited before Klip wrote words files has none, so a revision falls back to the `captions` block as a picture.

## 5. Which blocks a shoot needs

Treatments are identified by their **`component`**, never by name (teams name their own). Each component's **ingredients** are fixed by this contract:

| `component` | What the renderer draws | Ingredients |
|---|---|---|
| `layout` | `settings.show`: `face` (every VO beat on camera) or `broll` (every VO beat over b-roll) | — |
| `search_bar` | a search bar typing the query over the hook as it plays | `search_query` |
| `placed_text` | the hook line as large text at a chosen spot, instead of captions | `placed_text` |
| `retro_look` | the throwback look over the whole joined video | `captions-retro` |
| `greenscreen` | on each VO beat, the cut-out speaker over a backdrop | `cutout` |
| `picture_in_picture` | on each VO beat, the `clip` in a corner box over b-roll | — |
| `combo` | its `parts`, each on its own section of the video | the union of its parts' |

These are the **only** components the renderer supports. Kreate treats any other component (including the archived `text_thread`, `then_now_labels`, `offer_badge`) as "can't be drawn": it doesn't offer it and makes no versions for it. A new component comes with a contract version bump.

A treatment's **scope** is the takes it covers, from its `placement`: `hook` = takes with role `hook`, `cta` = role `cta`, `vo` = role `beat` (every VO beat), `video` = every take. A combination's ingredients are its parts' ingredients, each over its own part's scope.

**Footage treatments are VO-only** (version 4): `greenscreen` and `picture_in_picture` have `placement: vo`, and both tools treat them as covering role `beat` only even where an older manifest says `video`. So a cut-out is made only for VO beat takes, never for hooks or CTAs; a standalone VO's `hook` and `cta` beats have those roles (§3), so they get none either. A cut-out made anyway is harmless.

Klip makes the union over the shoot: for each treatment in `manifest.json` → `plan.treatments`, every ingredient for every take in its scope. A shoot with only the two built-in layouts gets `clip` and `captions` and nothing else.

`settings` choose between variants the renderer supports (which corner, which backdrop, top or bottom). How each variant looks (sizes, fonts, colours, animation) is the design system's. Supported settings:

| `component` | Setting | Values |
|---|---|---|
| `layout` | `show` | `face`, `broll` |
| `search_bar` | `position` | `top`, `bottom` |
| `greenscreen` | `background` | `broll` (`product_page` once Kreate has product images; until then it's treated as `broll`) |
| `picture_in_picture` | `corner` | `bottom-right`, `bottom-left`, `top-right`, `top-left` |

## 6. `edited/_klip.json`

Klip's index of everything it made. Written after every take, atomically (write `_klip.json.partial`, then rename), so it is always valid and always current. Paths are relative to `edited/` (the same base as Kreate's manifest), forward slashes. Example: [contract/_klip.example.json](contract/_klip.example.json).

```ts
interface KlipIndex {
  /** always this document's contract_version */
  schema_version: 6
  /** Klip's own version, for support */
  klip_version: string
  /** the manifest's `plan_hash` Klip worked from (§7) */
  plan_hash: string
  shoot: string                       // "S001"
  updated_at: string                  // ISO 8601
  /** true when every take and b-roll clip in raw/ is edited or failed and every ingredient is made */
  complete: boolean
  takes: KlipTake[]
  broll: KlipBroll[]
  /** raw media files Klip didn't edit, and why */
  unknown: { raw_file: string; reason: 'duplicate' | 'no spot' }[]
}

interface KlipTake {
  spot: string                        // "wellbymak/vo/makayla/hook/V01"
  raw_file: string                    // relative to raw/
  role: 'hook' | 'cta' | 'beat'
  status: 'edited' | 'failed'
  /** null until made; a block this shoot doesn't need is absent */
  files: {
    clip: string | null
    captions: string | null
    cutout?: string | null
    'captions-retro'?: string | null
  }
  /** seconds and frames of the clip (the blocks match it) */
  duration: number | null
  frames: number | null
  fps: number | null
  /** text ingredients; absent when not needed */
  text?: {
    /** search_bar: the query typed, as a viewer would search it */
    search_query?: string
    /** placed_text: the line shown and where (0–1 of the frame, the text's centre) */
    placed_text?: { text: string; x: number; y: number }
  }
  /** a human should look at it; never blocks going Live (§7) */
  review: { needed: boolean; reasons: string[]; notes: string[] }
  /**
   * version 5: true when the take was recorded without picture (a VO sent as sound only, against §3). Its `clip` is
   * then captions over a plain backdrop, not the speaker, so the speaker can't be shown under it (§7, `speaker_from`).
   * Absent otherwise.
   */
  audio_only?: true
}

interface KlipBroll {
  file: string | null                 // "wellbymak/b-roll/problem/IMG_7687.mp4"
  raw_file: string
  status: 'edited' | 'failed'
  duration: number | null
  frames: number | null
  fps: number | null
}
```

`edited/_review.md` stays, for people. `_klip.json` is for tools.

`complete` (version 6) is also false until every library clip in `plan.library_broll` has a sidecar with `status` `edited` (§6b). The index lists no library clips: their sidecars are the record.

## 6b. Library b-roll (version 6)

B-roll outlives the shoot that filmed it. When a shoot goes Live, Kreate copies its raw and edited b-roll into a library with a Dropbox server copy: the product's (`/UGC/<brand>/<product>/b-roll/raw|edited/<channel or any>/<shoot code>_<file>`) or the general one (`/UGC/_b-roll/raw|edited/...`, clips tagged "no product visible"). The raw and edited copies keep the same stem (`S008_IMG_1.mov` ↔ `S008_IMG_1.mp4`), so Klip sees the copied edit as its own. Library clips are archived, never deleted: a recipe written earlier may still use one.

**The plan names the library clips a shoot uses** (manifest `schema_version` 17): `plan.library_broll`, present only when the shoot ticked any.

```ts
interface LibraryBroll {
  /** absolute Dropbox path of the edited clip, in Dropbox's case */
  file: string                        // "/UGC/vitalpaws/daily-multivitamin-chews/b-roll/edited/topdogarlo/S008_IMG_1.mp4"
  /** absolute path of its raw copy; null when there is none (then Klip can't re-edit it) */
  raw_file: string | null
  /** the b-roll shot it fills */
  shot: string
  /** the shoot channels it fills: its own, or every channel the shot is filmed for when it's marked "any channel" */
  channels: string[]
}
```

When `library_broll` is present, `plan_hash` also covers the sorted list of its `file`s, so ticking or unticking a clip after Klip ran is a different plan. Shoots without library clips keep their hash.

**Klip keeps each one current** while it edits the shoot, never at render:

- if the edited file is missing, or its sidecar's `edit_version` isn't the one Klip would edit with now, Klip edits it again from `raw_file`, writing over the library's edit;
- with no `raw_file`, a missing edit is `failed`, and a stale one is kept as it is with a note in `review`;
- either way Klip writes or refreshes the sidecar.

**The sidecar** sits beside the edited clip, named for it in full plus `.klip.json` (`S008_IMG_1.mp4.klip.json`). One per edited file, whichever shoots use it, so no file is shared between Klip runs: two shoots refreshing the same clip at once write the same edit and the last sidecar stands. Written in one step (a Dropbox overwrite), so a reader never sees half a sidecar.

```ts
interface LibrarySidecar extends KlipBroll {
  /** KlipBroll's `file` and `raw_file` here are absolute Dropbox paths */
  /** what the edit was made with: opaque, only Klip compares it (a change to Klip's b-roll edit, or to the parts of
   *  the organisation's design system a b-roll edit uses, makes a new one) */
  edit_version: string
  /** Klip's suggestion from the frames it looked at; Kreate uses it when the shot didn't say. Absent when unsure */
  product_visible?: boolean
  updated_at: string                  // ISO 8601
  review: { needed: boolean; reasons: string[]; notes: string[] }
}
```

A library's design system is its organisation's: a library never serves another organisation's shoots.

## 7. What Kreate does with it

**Plan hash.** Every manifest Kreate writes carries `plan_hash`: a hash of `plan`, which is frozen once the shoot is planned. (`version` doesn't work for this: the plan manifest Klip reads is always `version: 0`, and real versions only exist once the shoot is Live.) Klip copies `plan_hash` into `_klip.json`.

**Check edits** reads `_klip.json` instead of listing and measuring media. It reports a problem when:

- `_klip.json` is missing, its `schema_version` is one Kreate doesn't know, or its `plan_hash` isn't the current manifest's;
- a filmed take's spot isn't in `takes`, or its `status` is `failed`;
- a take's `clip` or `captions` is null, or the file isn't in the `edited/` listing;
- a treatment that's on is missing an ingredient for a take in its scope (named by treatment, as now);
- a raw media file isn't in `takes` or `broll` (still being edited), or is in `unknown` (naming the reason: duplicate files at a spot, or a file at no spot).

`review.needed` is a warning shown beside the take. It never blocks going Live.

Lengths come from `duration` in the index.

**Library clips** (version 6): Check edits also reads the sidecar of each `plan.library_broll` clip and reports a problem when it's missing, its `status` isn't `edited`, or its `file` is null. It takes the clip's `duration` from the sidecar and copies `duration`, `edit_version` and `product_visible` onto Kreate's library record. In the Live manifest each library clip is a `BrollClip` in `manifest.clips`, once per channel it fills: `file` and `raw_file` absolute, `channel` that channel, the shot's `section` and `feature` (so it pools with that beat's own clips), `duration` from the sidecar, and `shot`. Recipes carry the absolute `file` in their `broll` lists; no clip repeats in a recipe, as in version 5.

**Other wordings** (version 3): a hook or CTA in the plan can carry `alternates`, its other wordings, each a take of its own at `<code>-<option>` (§3) with the hook's or CTA's role. In the manifest each is a take clip with `option` 2, 3…; in `recipes.json` (version 4) `hook.option` and `cta.option` say which wording a recipe uses, and recipe IDs name it `<code>-<option>`. The index is unchanged, so Kreate still reads a version 2 index: a Klip that old leaves those takes unedited, and Check edits reports them (at no spot).

**The manifest** (`TakeClip`): `file` is the `clip` block. `caption` and `sidecars` are replaced by `blocks` (the `files` map minus `clip`) and `text`. `MANIFEST_SCHEMA_VERSION` goes to 11.

**Treatments in the plan**: `sidecar` and `applies_to` go. Kreate derives ingredients from `component` (§5).

**Recipes** (`recipes.json`):

- `hook.caption`, `cta.caption` and `vo_captions` (today the `.srt` paths) are replaced by each take's `blocks` and `text`, so the renderer reads them from the recipe.
- A treated recipe keeps the untreated recipe's files (no swapping; `withSidecars` goes). It is made only when every take in the treatment's scope has the treatment's ingredients.
- The recipe's `treatment` object drops `sidecar` and `applies_to`.
- **B-roll under footage treatments** (version 4): a `greenscreen` or `picture_in_picture` version (on its own or as a part of a combination) lists b-roll for **every** VO beat in `vo.beats[i].broll`, `face` beats included; `hook.broll` and `cta.broll` are empty. Kreate picks the clips so none repeats until every clip on the channel has played.
- `recipes.json` is rewritten each time Kreate makes a batch (same recipe IDs), not only at go-live, so the renderer always gets the current b-roll picks.
- **No repeated b-roll; the speaker where it runs out** (version 5, `recipes.json` `schema_version` 5): no b-roll clip appears twice in a recipe. Each part that plays over b-roll still takes the beat's own clips first, then product shots, then the channel's other b-roll, but only clips the recipe hasn't used yet. Where they run out, the video cuts to the speaker. Every part that can play over b-roll carries `speaker_from: number | null`, in seconds from the start of that part: `hook`, every `vo.beats[i]`, and `cta`.
  - `null`: the b-roll covers the whole part, as before. A gap under 0.5 s can remain at the end; the last clip holds its last frame over it.
  - `s` over 0: the part's `broll` plays from 0 to `s`, the last clip trimmed at `s`. From `s` to the end of the part, the part's own take (the hook's or CTA's `file`, a beat's `vo`) plays full frame, in sync with its sound (from `s` into the take).
  - `0`: the speaker shows for the whole part, and `broll` is `[]`. Kreate does this when the clips would cover less than half the part.
  - Kreate never sets `speaker_from` other than `null` on a take whose index entry has `audio_only` (it has no speaker to show).
  - A version 4 `recipes.json` has no `speaker_from`: the renderer reads a missing value as `null`, and plays version 4 files as before (§8). Kreate writes version 5 from this contract on; the renderer reads both.
- **Footage-agnostic formats** (manifest `schema_version` 16, shipping with version 5; Live shoots keep their manifests): a format no longer decides face or b-roll. A filmed take's `show` is `face`, `screen` or `voice_note`, never `broll` (older manifests can still have `broll`), so the untreated version is face to camera. **Over b-roll** is a built-in treatment again (`component: layout`, `settings.show: broll`, `placement: vo`, `needs: []`; Klip makes nothing for it): it lays the VO beats over b-roll, with their own `broll` and `speaker_from` as above, and never the hook or CTA, a standalone VO's own hook and CTA beats included. **Face to camera** is archived (and back as a built-in treatment from version 7, below). CTAs are always `sync`: no `vo` mode in new manifests, so `cta.broll` is empty and `cta.speaker_from` is null.
- **Face to camera is a treatment** (recipes.json `schema_version` 6, contract version 7): every recipe has a non-null `treatment`. The version that used to be untreated carries the built-in Face to camera: `{ name: 'Face to camera', slug: 'face-to-camera', kind: 'layout', component: 'layout', placement: 'vo', settings: { show: 'face' }, needs: [] }`. Klip draws it exactly as untreated (§8): each part as its own `show` and `speaker_from` say. Its recipe IDs keep no treatment suffix, as before, so batches written earlier still match. In a combination it is a part like any layout (`Search bar + Face to camera`). A recipes.json before version 6 may have `treatment: null`, which means the same; Klip keeps reading it.

**Automatic combinations** (manifest `schema_version` 15): Kreate combines the treatments that are on when they sit on different sections: at most one on the hook, one on the VO (layouts count as VO) and one on the CTA. Whole-video ones (`retro_look`) combine with nothing. A recipe's `treatment` for one has the same shape as a curated combination: `component: 'combo'`, `placement: 'video'`, `settings: {}`, its `parts` (each with its own `slug`, `component`, `placement` and `settings`) and `auto: true`; its `name` and `slug` join the parts' (`Search bar + Greenscreen`, `search-bar-greenscreen`). The curated combination rows are archived; manifests before 15 keep theirs unchanged.

**Uploads**: Kreate stops writing `<spot>.srt` beside raw clips (`useClipUpload.ts`).

**Never a held last frame** (manifest `schema_version` 18): a part's `broll` never runs short of its `speaker_from`. Where the clips fall short, Kreate sets `speaker_from` where they end, dropping the last clips until the speaker shows for at least 1.5 s, and gives the part to the speaker throughout (`speaker_from: 0`, `broll: []`) when under 0.8 s of b-roll would be left. `speaker_from: null` only ever means the b-roll covers the part to its end. The one exception is a take with `audio_only`, which has no speaker to cut to: there the last clip still holds.

## 7b. Text videos (version 8)

A **text video** has no talent and no voice: lines of on-screen text over an ordered list of shots, with music. Kreate plans them in their own Library and shoot sections (Videos: Structured and Text). **Text** (the words) and a text-video **format** (the shots behind them, one or more, in order, with the songs that suit it) are separate, and recipes combine them as structured recipes combine hooks and VOs. A Library hook can be used as text: it keeps its code, so it's scored as that hook.

**Recipes** (`recipes.json` `schema_version` 7): text recipes sit in the same file as structured ones, marked `kind: "text"`. A recipe with no `kind` is structured. They go in their own batches (`batches/TB##.json`, same shape as `B##`), never mixed with structured recipes. A text format's shots are filmed per channel, like b-roll, so each text recipe belongs to the channel whose footage it uses.

```ts
interface TextRecipe {
  kind: 'text'
  id: string; slug: string; title: string
  channel: string                     // the channel whose footage it uses (shots are filmed per channel, like b-roll): renders go to renders/<batch>/<channel>/
  text: {
    id: string; code: string          // a Library hook used as text carries the hook's code
    lines: {
      text: string                    // one screen-sized line, as Kreate wrote it (Klip splits a too-long one only as a safety net)
      role?: 'hook' | 'body' | 'cta'  // cta: the design system may style it differently and hold it longer
      emphasis?: string[]             // whole words or phrases in this line, matched case-insensitively; every match is emphasised
      hold?: number                   // seconds on screen; overrides Klip's reading-speed timing
    }[]
  }
  format: { code: string; name: string }
  shots: {                            // in order
    path: string                      // clip: shoot b-roll relative to edited/, as in structured recipes. still: relative to the shoot folder, raw, e.g. raw/<channel>/b-roll/_text/TF01/2/<file>.jpg (never in edited/). Library clips and stills: absolute (§8)
    kind: 'clip' | 'still'
    from?: number; to?: number        // seconds in the edited clip; with no from, the slot starts at 0
    seconds?: number                  // this shot's share of the video; otherwise the length is split evenly
  }[]
  music: { path: string; start?: number }   // absolute Dropbox path in the organisation's music library; start: offset in seconds
}
```

- **Timing.** Klip times each line from reading speed (with a minimum hold), and `hold` overrides it. The video's length is the sum of the holds. Shots share that length in order, evenly unless one gives `seconds`. Klip moves a cut to the nearest line change when it's within about 0.5 s. Both sides compute the length exactly this way, so Kreate can choose songs and footage long enough:
  1. A line over 48 characters is split at word breaks into the fewest, most even pieces of up to 48 characters. Each piece is its own screen line with the line's role; a `hold` is shared out between the pieces by character length.
  2. Each screen line is held for its `hold` when that's over 0. Otherwise it's held for max(1.6, 0.6 + 0.32 × words) seconds, plus 0.6 for role `cta`.
  3. Each hold is rounded to frames at 60 fps (at least 1), and the frames are summed.
  
  Kreate keeps 0.5 s of margin on songs (track duration and Klip's probe can differ slightly). Where no shot is a still, Kreate also checks that the clips together cover the length: each counts as (min(`to`, its duration) − `from`) less one frame.
- **Never a frozen frame.** A clip shorter than its slot ends early and its time goes to the later shots (or the earlier ones, for the last shot). A still fills any slot and is shown completely still: no push, pull, punch or other movement. If all the shots together are shorter than the video, the recipe fails ("not enough shot footage").
- **Music.** Kreate picks one track per recipe from the format's songs, rotating through them. The track must run at least the video's length from `start`: a short one fails the recipe (never looped). Klip fades in (about 0.1 s) and out (about 1 s) and normalises to the speech target (-14 LUFS). Paths are absolute, so the manifest needn't list them. Every track has licence proof in Kreate, uploaded by the team or from a free database that allows commercial use in paid ads without attribution.
- **Stills** are jpg, png or webp (Kreate flags a HEIC photo on upload and asks for a JPEG), at least 1080 px on the short side (Kreate warns below that; Klip scales up), and are cropped to fill 9:16 around the centre. They're never in `plan.library_broll` or the takes Klip edits, and need no sidecar.
- **In the plan**, a text format's shots are `plan.broll` entries like any b-roll (folders `b-roll/_text/<format code>/<position>`, one per channel), with `text_format` (its code), `position` and `kind` (`clip` or `still`) added. Klip edits the clips as b-roll and leaves `kind: "still"` folders unedited. Only text shots have these fields, so other plans and their hashes don't change.
- **No VO, no captions.** The text is the picture, so there's no SRT. The look (fonts, animation, position, SFX) is the design system's; the recipe names no style.
- **9:16 only**, like every recipe.
- **Results.** `_klip.json` doesn't change (it has no recipes). `renders/<batch>/report.json` gives a text entry `kind: "text"` and `{ text: { id, code }, format: { code }, music, shots }` in place of hook, VO and CTA, plus the style used. Kreate reads results for scoring from there.
- **Older Klip builds.** A Klip before version 8 doesn't check `recipes.json`'s `schema_version` and would fail on a text recipe. Klip from version 8 refuses a `recipes.json` newer than it knows, saying to update Klip. Kreate puts no text recipe in a batch until the organisation confirms a version 8 Klip is installed. Batches with only structured recipes are unaffected.

## 7c. Beat sections (version 9)

A VO beat can have more to say than one take holds (Joe, 2026-12-17), so it can be extended with further sections. Each section is its own take, played straight after the one before, under the same beat.

**The plan.** In `plan.items[i].beats`, a section after the first is an entry with the same `beat` and `part: 2`, `3`… (no `part` means 1). It has its own `option`, `script`, `file` and `raw_file`, at the spot in §3 (`problem/V01-p2`, its second wording `problem/V01-p2-2`). The role is the beat's (§3): a section of a `problem` beat is `beat`. A standalone VO's `hook` and `cta` beats never have sections.

**Klip** edits each section like any other take: same role, same rules, its own captions and blocks. The index is unchanged (`schema_version` 9 for a Klip that has this contract; Kreate also reads 2–8).

**The manifest.** A section's `TakeClip` has `part` (absent or null means 1) and `parts`, the number of sections its beat has (absent means 1).

**Recipes** (`recipes.json` `schema_version` 8). `vo.beats` lists every section in order, each as its own entry with the same `beat` and `part: 1`, `2`… Every entry now carries `part`; a beat without sections is just `part: 1`. The renderer plays each entry as it plays a beat today, with its own `vo`, `blocks`, `broll`, `speaker_from` and `show`, and never keys anything by `beat` alone: two entries can share a beat name. B-roll comes from the beat's own clips, and no clip plays twice in the video (as §7). A recipe is made only when every section of every beat is edited. A version 7 recipe has no `part`, which the renderer reads as 1. Kreate writes `schema_version` 8 only when a recipe in the file has a section after the first; otherwise it writes 7 (with `part: 1` on every beat), so a Klip before version 9, which refuses a newer file, keeps rendering every shoot without sections and refuses, with its message to update, one that has them.

## 7d. B-roll under the VOs (version 10)

B-roll is written under the VOs (Joe, 2026-12-18): a structured video's b-roll shot belongs to one VO's beat (and one section of it, §7c), in the order it plays. It's filmed on every channel with that VO. Hooks and CTAs have no b-roll, and there are no general product shots or feature folders. Shoots planned before keep their b-roll as it was.

**Folders.** A VO shot's clips go in `<channel>/b-roll/<VO code>/<beat>[-p<part>]/<NN>/`, NN being the shot's number under that beat (01, 02…). The number never changes, so moving a shot only changes the order, never the folder. A shot used under two VOs is filmed once, into one of their folders, and the checklist ticks the file for both.

**Klip** edits these clips as any b-roll (§3): the folder path is kept in `edited/`. Nothing else changes: the index is unchanged (`schema_version` 10 for a Klip that has this contract; Kreate also reads 2–9), and recipes are unchanged.

**The plan.** A VO shot's `plan.broll` entries (one per channel) add `vo` (the VO's code), `part` (its beat's section, 1 when there's one) and `position` (its place in the order, from 1). Only VO shots have them, so older plans and their hashes don't change.

**The manifest** (`schema_version` 20). A VO shot's clips carry the same `vo`, `part` and `position`, with `section` the beat and `feature` null.

**Recipes.** Each VO beat (section) plays its own shots, in order, one clip each, never a clip from another VO or beat, and never one already played in the video. Kreate lists as many as fit at the renderer's shortest hold (0.8 s each); the renderer cuts them to fit as it does today (§8), so a beat with more shots than that loses the last ones, and one with too few shows the speaker where they run out (§7). A CTA in `vo` mode has no b-roll: the speaker plays it.

From manifest `schema_version` 21 (Kreate's picks only; nothing changes for the renderer) a beat keeps every shot that fits: its shots are never all given to the speaker for covering under half of it, and when they end within 1.5 s of its end, `speaker_from` is 1.5 s before the end and the renderer cuts them to fit, rather than Kreate dropping the last ones. Shoots already Live keep their recipes.

## 8. What the renderer composes

Captions are always laid on last, over whatever picture plays, unless the treatment hides them.

A path in a recipe that starts with `/` (version 6) is an absolute Dropbox path, a library clip, read from there; every other path is relative to the shoot's `edited/`, except a text recipe's `kind: "still"` shot (§7b), which is relative to the shoot folder. The leading `/` is the only marker.

Wherever b-roll plays, it plays the part's own `broll`, in order, and the renderer never loops, repeats or borrows a clip from another part. If the clips run short of where the part needs them to, they play longer (up to their whole length). From manifest 18 Kreate never lets them run short of `speaker_from` (§7); before it, the last one could hold its last frame over a gap under 0.5 s.

A text recipe (§7b) is its shots in order, cut to the timing, with the text drawn over them by the design system and the music under them. Nothing from a structured recipe applies to it: no takes, treatments or captions.

From a part's `speaker_from` on (§7, version 5), the picture is the part's own take, full frame and in sync, with no treatment: no cut-out over b-roll, no corner box. With `speaker_from: 0` the whole part plays untreated, like a face beat. This applies to every part that plays over b-roll: an untreated or `layout` broll beat, a standalone VO's hook shown over b-roll, a CTA in `vo` mode, and the VO beats of `greenscreen` and `picture_in_picture` (`face` ones included). Captions carry on over the speaker as usual. A version 4 recipe has no `speaker_from` and plays as before: an untreated beat's b-roll may still repeat to fill it.

| Version | Picture under each part | Captions |
|---|---|---|
| Face to camera (`layout` face; `null` before recipes.json 6) | face beat: `clip`; b-roll beat: b-roll (sound from `clip`), then `clip` from `speaker_from` | `captions` |
| `layout` broll | VO beats only: each over b-roll, then `clip` from `speaker_from`. Hook and CTA: as untreated | `captions` |
| `picture_in_picture` | VO beats (`face` ones too): the beat's own b-roll, with `clip` scaled into the corner box, until `speaker_from`; then `clip` full frame, no box. Hook and CTA: as untreated | `captions` |
| `greenscreen` | VO beats (`face` ones too): the beat's own b-roll as the backdrop, with `cutout` placed by the design system, until `speaker_from`; then `clip` full frame, no cut-out. Hook and CTA: as untreated | `captions` |
| `search_bar` | the hook as usual, with the search bar typing `search_query` over it | `captions`, the bar over them |
| `placed_text` | hook as usual | hook: none; `placed_text` drawn at its position. Rest: `captions` |
| `retro_look` | as untreated, then the look over the whole joined video, b-roll included | `captions-retro` |
| `combo` (curated or automatic) | each part on its own section: the hook's part on the hook, the VO's on the VO beats, the CTA's on the CTA | as its parts |
| `voice_note` beat | not drawn yet: the renderer fails the recipe with a clear message | — |

## 9. Changing this contract

- The `contract_version` line at the top changes with every change. Both copies of this file and the example change together.
- Each repo has a test that:
  - checks its copy of this file has the same `contract_version` as the example's `schema_version` and the other repo's copy where it can see it;
  - loads `contract/_klip.example.json`: Klip checks it against the type it writes; Kreate parses it with its zod schema and runs Check edits and the manifest builder on it.
- Kreate refuses an index with a `schema_version` it doesn't know, with a clear message, rather than guessing.

## 10. Decisions

- **Cut-out scope** (Joe, 2026-11-15; changed 2026-11-27, version 4): scope follows `placement` for every treatment. Greenscreen and picture-in-picture are VO-only (`placement: vo`), so cut-outs are made for VO beats only; the hook and CTA play untreated.
- **Product-page backdrop** (Joe, 2026-11-15): greenscreen uses b-roll for now. `product_page` waits for a product image upload in Kreate.
- **Retro captions**: a second captions block, which keeps Klip's emphasis and corrections.
- **Master copy**: identical copies in both repos plus the shared example, with drift tests.
- **Beat sections** (Joe, 2026-12-17, version 9): a VO beat can go on in further sections, each its own take (`<code>-p<part>`), played in order under the same beat with its b-roll (§7c). Each section has its own wordings, mixed like any beat's.
- **B-roll under the VOs** (Joe, 2026-12-18, version 10): b-roll is written under each VO's beats, in the order it plays, so the VO reads as the video it makes (§7d). Each beat plays its own shots in order; hooks and CTAs have none; there are no general product shots or feature tags. Draft shoots moved over; shoots past draft keep their b-roll.
- **Hook and CTA wordings** (Joe, 2026-11-20, version 3): a hook or CTA can have more than one wording on a shoot, each filmed as its own take at `<code>-<option>`, mixed into recipes up to the shoot's wording mixes and scored as one hook or CTA.
- **B-roll never repeats** (Joe, 2026-11-30, version 5): b-roll never repeats in a video; the speaker shows full frame, untreated, where it runs out.
- **B-roll libraries** (Joe, 2026-11-30, version 6): b-roll outlives its shoot. Recipes play library clips from the library (no copy into the shoot); library clips are archived, never deleted; Klip re-edits a stale one when it edits a shoot that uses it, never at render.
- **Every video is treated** (Joe, 2026-12-01, version 7): what was untreated is the built-in Face to camera treatment, balanced and scored like any other; recipes.json carries it as a `layout` treatment instead of `null`. The search bar and unusual text placement are companions: batched only in a combination with a VO or CTA treatment.

- **Text videos** (Joe, 2026-12-04, version 8): no talent and no voiceover, only text and music over shots. Text and format are separate and written in the Library or a shoot. A format carries a set of songs that suit it, and each recipe gets one of them. Stills are allowed and never move. The look is Klip's design system's. Shots are filmed per channel, and text videos get their own batches (TB##).
- **Text hooks** (Joe, 2026-12-26, version 11): every hook gets a short line of text Klip's editor writes, shown still for the whole hook and clear of the captions, in the design system's text hook style (an Instagram look by default). It's drawn in the `captions` block and given as data in `words.json`.

No open questions.
