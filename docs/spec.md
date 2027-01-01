# Kreate — Project Spec

Kreate, by UGC Kompany: a web app for UGC teams and agencies, built first for the topdogugc agency. It holds the script **Library** (hooks, CTAs, formats, hook types), the **Brands** pipeline from Trybe, and the **Planner** that turns library items into a shoot day: one shared shot list, a recipe/submission calculator, an on-set checklist, and exports that feed the later processing pipeline.

**Names:** the apps call themselves **Kreate** (this app) and **Klip** (the desktop editor; formerly Pawcessor). They're marketed as **UGC Kreate** and **UGC Klip**, each on a subdomain of the ugckompany site, and those are the names on Stripe's products, checkout and receipts. Code, packages and repos keep `muttiplier` and `pawcessor`. Both share the italic "k" logo (`public/logo.svg`).

This spec covers the Library, Brands and Planner. Ingest, rendering and submissions are later projects. The schema is designed so they plug in without migrations of existing tables.

*Last brought up to date: 2026-11-15, to match the app as built.*

---

## 1. Context

- Kreate is built by UGC Kompany. Its first organisation, topdogugc, is a UGC agency producing ads for brands on Trybe, and the examples below are its own.
- Three creator channels sit under the agency, one per dog combo:
  - `topdognix` (Nix, Doberman)
  - `topdogwhiskey` (Whiskey, Vizsla)
  - `topdogsiblings` (both)
- Several on-camera people (currently 3; must support adding more). Each person films on **their own phone**, at the same time as everyone else.
- Every finished video = **Hook → Body → CTA**:
  - **Hook:** on-camera, sync audio.
  - **Body:** a voiceover (VO) recorded separately, with b-roll laid underneath. The VO follows a **format**, whose script is broken into **beats** (e.g. problem / product / result); b-roll is matched per beat.
  - **CTA:** on camera with sync audio (2026-11-30: the VO-over-b-roll mode is gone; hooks and CTAs always play their own take).
  - By default all three parts come from the same person. On a channel with **linked people** (§9), parts can mix across those people.
- Software later assembles every valid combination ("recipe") and renders only a selected share for submission. The Planner's job is to plan what gets filmed and estimate what that yields.

### Pipeline (for orientation)

1. **Library** — reusable, brand-agnostic templates. *(this project)*
2. **Planner** — build a shoot for one product, run it on set, export shot lists, `shootsheet.json` and folder skeleton. *(this project)*
3. **Dropbox uploads** — clips land in the right shoot folders. *(built; see §12)*
4. **Klip** — edits every clip in a shoot's `raw/` into `edited/` (trims dead space, captions) into building blocks (each take's clip, its captions, and whatever the shoot's treatments need) and indexes them in `edited/_klip.json`; its renderer (ex-Showdog) composes each recipe. The agreement between the two is [docs/contract.md](contract.md). *(separate tool; see §12b)*
5. **Recipes and batches** — Kreate builds every recipe when the shoot goes Live and picks each batch (§12b); **Klip's renderer** composes each recipe exactly as specified, with no rules of its own. There are no human editors.
6. Submission queue + form-filling Chrome extension. *(later)*

---

## 2. Stack

- **Frontend/app:** Nuxt 4 (SPA, `ssr: false`) + Nuxt UI v4 + Tailwind, deployed on **Vercel**.
- **Database + auth:** **Supabase** (Postgres, Auth, Row Level Security) via `@nuxtjs/supabase`.
- **Auth:** Supabase Auth, with Google or an email and password (Supabase's "Confirm email" must stay on); access comes from membership of an org.
- **Server routes:** Nuxt server (Nitro) API routes for anything needing secrets (billing, licenses, Dropbox, exports). They run as the signed-in user under RLS.
- **No built-in AI.** People use their own AI through Kreate's **AI connector** (§11, planned).
- Mobile-friendly throughout. The checklist is used on phones on set.

### Billing

Every org is on a **plan**: **Free** until the owner chooses **Starter**, **Pro** or **Studio** (`shared/utils/plans.ts`; the database has the same limits in `private.plan_limits`, and `tests/plans.test.ts` keeps them in step). Stripe Checkout with **Managed Payments**: Stripe is the merchant of record and handles sales tax, fraud, disputes and receipts.

  | | Free | Starter | Pro | Studio |
  |---|---|---|---|---|
  | Price (USD a month) | $0 | $59.99 | $99.99 | $199.99 |
  | Team (can plan; the owner included) | 1 | 1 | 2 | 3 |
  | Cast (on camera; always free) | 1 | 2 | 6 | Unlimited |
  | Channels | 1 | 1 | 3 | Unlimited |
  | Own brands (not archived) | 1 | 5 | 10 | Unlimited |
  | Shoots a month | 1 | 4 | 10 | Unlimited |
  | Treatments | Basic | Basic | Moderate | Advanced (not enforced until treatments are tiered) |
  | Klip | Buy | Buy | Buy | Included |

- **Extra team places**: $29.99 a month each on a paid plan (lookup key `kreate_team_member`, a second item on the subscription; `org_subscriptions.extra_team`). The owner sets them in billing (`/api/billing/team-seats`, prorated), or is asked to buy one when adding a team member past the plan's places.
- **Limits** count across the whole org, never per channel, and are enforced by the database (`private.check_plan_limit` on invites and role changes, channels, brands; `private.count_planned_shoot` on shoots), with messages that say what the plan includes and where to upgrade. A shoot counts when it's first marked Planned, in the month it happens (`shoots.plan_counted_at`, `private.org_shoot_counts`); deleting it or taking it back to draft doesn't give it back. After a downgrade nothing is removed: they just can't add more. Billing-exempt orgs (`orgs.billing_exempt`: topdogugc) are on Studio with no limits. `public.my_plan()` gives the current org's plan, limits and usage.
- **Billing** (Settings → Profile for the team; cast see it at `/billing`): on Free, the owner picks a plan, which opens Checkout (`/api/billing/checkout`, `{ plan }`); Pro has a **30-day free trial** the first time (card on file). On a paid plan, **Change plan or manage billing** opens Stripe's Customer Portal (`/api/billing/portal`, configured with the three plan prices) for changing plan, the payment method, invoices and cancelling. Only the owner manages billing.
- **The webhook** (`/api/billing/webhook`, signed) re-reads the subscription from Stripe on every event, so events arriving out of order can't leave `org_subscriptions` stale; it records the plan (from the base price's lookup key) and the extra team places. Only the server writes billing rows, with the service role.
- **Everyone can use the app**: there's no billing wall (`private.org_is_entitled` is always true for an existing org), and anyone can start an org, on Free (`private.platform.org_signup_open`).
- Prices are found by lookup key (`kreate_starter`, `kreate_pro`, `kreate_studio`, `kreate_team_member`; the old `top_dog_kit_monthly` counts as Pro), so the app holds no price ID. Env: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`.
- **Klip** is **$189.99 USD once per org** on any plan, and included in Studio (lookup key `ugc_klip`), bought in billing by the owner (`/api/billing/klip-checkout`: one-time Checkout, Managed Payments). The webhook sets `orgs.klip_purchased_at` on `checkout.session.completed` / `async_payment_succeeded` (re-reading the session) and clears it on a full refund (`charge.refunded`). **Klip access** (`private.org_klip_access`): `purchased`, `exempt` (billing-exempt org), `included` (Studio), `trial` (Kreate trialing: ends with the trial) or `none`; `private.org_can_use_klip` = a live Kreate and access.
- **Klip licenses**: Klip connects with a code, like PyCharm or the GitHub CLI, and never signs in to Supabase. It calls `/api/license/device/start` (returns `deviceCode`, a short `userCode` like `KQ7X-M2PD`, `verificationUriComplete` = `/klip/activate?code=…`, `expiresIn` 600, `interval` 5), opens the activation page, and polls `/api/license/device/poll` (`{ deviceCode }`) every `interval` seconds: `pending`, `slow_down`, `denied`, `expired`, or `approved` with `{ token, license }`, handed over once. On `/klip/activate` a signed-in member checks the code, picks the org and approves (`/api/license/device/approve`). Codes (`license_device_codes`, server only) last 10 minutes and are used once; only a hash of the device code is stored. Klip refreshes with `/api/license/refresh` (`{ token }`, up to 30 days after issue, membership re-checked); past that it connects again. **Sign Klip out everywhere** (admins, Settings → Profile → Klip; `public.sign_out_klip_everywhere()` sets `orgs.klip_signed_out_at`), like signing out of all devices: a licence issued before then isn't refreshed, so every computer connects again with a new code (one that's offline keeps its licence until it expires, 72 hours at most). `/api/license/issue` gives the signed-in Kreate member a token directly. The token is `<payload>.<signature>` (base64url), signed Ed25519; Klip checks it offline with the public key (`/api/license/public-key`). Payload: `v`, `orgId`, `orgName` (display only), `orgLogoUrl` (optional: the org's photo, a public https URL that changes when it's replaced; display only), `userId`, `subscriptionState` (`active`|`lapsed`), `klipPurchased` (has Klip access), `klipAccess`, `trialEndsAt`, `issuedAt`, `expiresAt` (ms since epoch; 72 hours offline, capped at the trial's end when Klip comes from the trial). Klip opens only when `subscriptionState` is `active` and `klipPurchased`. Env: `LICENSE_PRIVATE_KEY` (PKCS#8 DER, base64).

### Design tokens

`shared/design/tokens.ts` holds the look as plain values (Nuxt UI colour names, surfaces, chart colours) so other tools can match it. `app/app.config.ts` reads the colours from it; `main.css` and `nuxt.config.ts` keep their own copies as CSS and meta tags, and `tests/tokens.test.ts` fails if they drift.

### Environment variables

```
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=      # server routes only; not required today
```

---

## 3. Users and access

- **Orgs** (accounts), like Shopify: an org owns everything in the app (`org_id` on every table). Its **owner** pays; the team invites people by email, and only the owner adds team members, who can cost extra (§2, Billing). Cast don't pay. Names, slugs and codes are unique within an org, and each org counts its own shoots (S001…).
- **Account kinds** (`orgs.kind`, chosen at onboarding): a **creator** account shoots (everything below). A **brand** account is free and has exactly one brand: its public profile (`brands.about`, `website_url`, `logo_url`, `guidelines`), its products and its Library, every item of which is its brand's (`brand_id`, set by `private.default_brand_scope`), plus `brands.library_rule` (`mix`, or `brand_only`: its shoots use only its Library). Brand accounts never plan shoots (`private.creators_shoot`), have no plan limits, and see Brand, Library, Chat and Settings (no channels, filming defaults, Dropbox or billing). **Agency** accounts (many brands) come later. Partner creators will see a brand's profile, products and Library through partnerships (docs/restructure plan, Phase 3).
- **Partnerships** (`partnerships`): a brand account's team invites a creator account by email (Creators page; `invite_partner`, emailed by `/api/partnerships/send`). The invitation waits on the creator's Brands page (`my_partner_invites`); accepting it into a creator account they're on the team of (`accept_partnership`, choosing channels) links the brand in as a **linked copy**: a brand row with `source_brand_id`, its products (`source_product_id`), features (`source_feature_id`) and the Library items scoped to it or its products (`source_id`; formats whose code is taken get the brand's slug added). `private.sync_partnership` is the only writer of copied columns and runs whenever the brand changes any of them (`resync_partners` triggers); what the brand removes is archived (Library) or deleted where unused (features). Linked rows are read-only (`guard_linked_rows`, `guard_linked_inserts`) apart from the creator's deal: status, pay, notes, star, archive and channels. Linked copies stay out of the creator's own Library lists and are offered only on that brand's shoots; a `brand_only` brand's shoots take only its hooks and CTAs (`enforce_library_rule`) and formats. Partner brands never count toward the creator's own-brand limit. Either side ends it (`end_partnership`; the creator can decline an invitation): the linked brand is archived, and the creator keeps its shoots.
- **Results** (brand accounts, `/results`): the shoots partner creators make for the brand (`partner_shoots`: code, creator, channels, product, dates, status, clips edited, batches measured and videos batched), filterable by creator and status (`?creator=`, `?status=`; the Creators page links each creator's shoot count here), and how each of its Library items does across them (`partner_item_results`: shoots that used it, and its batch scores there, matched by the code it had on each shoot). Both answer only the brand's own team (`private.owns_brand`), and only about its own shoots: never creators' media, other brands, their own Library or people's names.
- **Seats** (`seats`): a brand (or agency) account's owner pays for a partnered creator account's shoots for its brands (Creators → "Pay for their shoots"; `/api/billing/seats`). Seats are one graduated price per payer (`kreate_brand_seat` $44.99, `kreate_agency_seat` $74.99; 1–9 full price, 10–24 15% off, 25–49 25% off, 50+ 35% off, each step applying only to the seats in it: `SEAT_STEPS`, `seatsTotal`), whose quantity is the payer's seats (`org_subscriptions.seats`, from the webhook), prorated. A seat given before the payer has a live subscription is `pending` and the payer goes through Checkout; the webhook starts it (`activatePendingSeats`). While a seat is live (`private.has_seat`: active, the partnership active, the payer's subscription live), the creator's shoots for the payer's brands skip their plan's shoots a month (they still count; `private.count_planned_shoot`) and the creator has Klip (`org_klip_access` = `seat`, which the licence carries). The creator sees who pays in Billing. Ending a seat removes nothing.
- **Agencies** (`orgs.kind = 'agency'`): many brands, each with its profile, products, Library and the agency's own private deal with it (its deal columns; the sync never copies them). The agency plan (`kreate_agency`, $99 a month, `AGENCY_PLAN`; Settings → Profile → Agency plan) must be live before it invites creators (`invite_partner`); one invitation can cover several of its brands (one partnership each). Its own Library (items for none of its brands) is linked into every partner creator's account marked with it (`partner_org_id`) and offered on the shoots of any brand from it (`libraryFilterFor`, `formatsFor`); its Results page picks a brand (`?brand=`) and counts its own items too. A linked brand records who it's from (`brands.partner_org_id`): a creator's Brands page says "From" a brand and "Via" an agency. Agency seats ($74.99, graduated) go on the same subscription.
- **Guests** (`org_members.shoot_ids`): the team invites someone from outside the account onto a draft shoot, on one of its channels (shoot page → General → Guests; an `org_invites` row with `shoot_ids` and `channel_ids`, emailed as "a guest on one of its shoots"). Signing in makes them cast on just those shoots (`private.join_invited_shoots` adds them to the shoot). A guest sees only what their shoots need: the shoot and what's on it, its brand and product (never the deal), the people and channels on it, and the Library items it uses (`private.guest_sees_*` in every read rule, worked out once per query for everyone else). No chat, other shoots, brands, Library, members or billing; their sidebar is just Shoots. Guests don't count toward the plan's cast; Team and cast shows them as Guest. Removing one ends their access; what they filmed stays.
- **Library scope**: a hook or CTA can be for every brand (general), one brand (`brand_id`), or one product (`product_id`); a shoot's picker and the AI connector offer the general ones, its brand's and its product's (`libraryFilterFor`).
- Sign in with Google, or an email and password (`/login`: sign in, create an account, or reset a forgotten password by email at `/reset-password`). A new email account confirms its address by the emailed link. Not in an org → signed out with a "no access" message. (Starting a new org at `/onboarding` is closed until billing exists: `private.platform.org_signup_open`.)
- **Invites** (`org_invites`): Settings → Team and cast. Inviting someone emails them (`/api/invites/send`, Resend, from `Kreate <hello@kreate.ugckompany.com>`, Reply-To whoever sent it; `org_invites.emailed_at`), and **Resend invite** sends it again. Its button opens `/login?invite=<email>&org=<name>`: joining, with no plans (team and cast don't pay), the email filled in, creating an account or signing in. Env: `RESEND_API_KEY`. An invite becomes a membership (`org_members`) when someone signs in with that email, or straight away if they already have, but only once the account's email is **confirmed** (`auth.users.email_confirmed_at`): Google accounts always are, email accounts once they've opened the confirmation link. Confirming later accepts the invites then.
- **The current org**: `private.current_org_id()` is the `org_id` claim in the access token (`public.custom_access_token_hook`, optional, turned on in the Supabase dashboard), else the org the user last switched to (`profiles.active_org_id`), else their first; always one they're a member of right now. Someone in several orgs picks one in Your account (`/account`; `/orgs` redirects there) and switches from the top bar. Inserts default to it, so app queries don't mention orgs.
- Three roles, per org (`org_members.role`; an invite is for team or cast):
  - **owner** — one per org (`org_members_one_owner`): the team's rights, plus billing and adding or removing team members. Nobody can be made owner or remove the owner through the app (`private.guard_roles`). A new org's creator is its owner.
  - **team** — plans and runs the account: the Library, Brands, planning shoots, and everything that once needed an admin (moving a shoot through its statuses, renumbering, marking it stale, running batches, settings, channels, inviting cast). `private.is_org_admin` means "on the team" (owner or team). The database enforces it.
  - **cast** — on camera, free. They see the org but write only what filming needs: ticking off their own shots (status and take notes: `private.guard_cast_shot_edits`), ticking off b-roll (`private.guard_cast_broll_edits`), their own clips, and chat. Their sidebar shows only Shoots (the ones they're in) and Chat, and the Library, Brands and Settings send them to their shoots. Hiding data from cast at the database level comes with brand and agency accounts.
  - Existing admins and members became team (`20261120000000_team_and_cast.sql`); each org's creator, or its earliest admin, became its owner.
- Enforce with RLS: every org-owned table is readable and writable only in the request's current org, so someone in two orgs never sees them mixed; admin-only tables are writable by that org's admins only. Foreign keys include `org_id`, so a row can only point at rows in its own org, and a person can only be linked to a member of theirs. `supabase/tests/org_isolation.sql` checks orgs can't reach each other.
- `profiles` mirrors each auth user's name and email so the app can show who created or changed things; only people sharing your current org are visible.

---

## 4. App structure

A **top bar** is always there on signed-in pages: the Kreate logo and the current organisation (a switcher, with All organisations and New organisation) on the left, and your photo on the right, which opens a menu: Your account, light/dark/device theme, Sign out. **Your account** (`/account`, no sidebar) has four tabs (`?tab=shoots|organisations|profile|ai`; the UI calls an org an **account** throughout):
- **My shoots** (the default): the shoots you're involved in across every account (`public.my_shoots`): ones you're on camera for, plus your teams' shoots on their way to Live (a guest only their own; never stale). Opening one switches to its account and goes straight to the shoot.
- **Accounts**: a card per account you're in, at a glance (with its kind, and Guest when you're one): its photo and your role (the one you were last in says **Jump back in**); its team as a row of faces (up to four, admins first, then +N) with members, channels and invites; its shoots as one bar, drafts → active (planned to editing) → live, with this month's and the last one; brands and hooks + CTAs as big numbers; billing state; Klip, from `public.my_org_summaries()`; open one (switches to it), or start a new one. Each has its own plan and billing.
- **Profile**: your name and photo (`profiles.display_name`, `photo_url` in the `avatars` bucket at `<user id>/photo`; saved by `public.update_my_profile`, which also sets your name in every org you're in), shown instead of the ones from Google sign-in.
- **Email** (Supabase emails a confirmation link; it changes once confirmed) and **password** (setting one lets a Google account also sign in with email and password).
- **Connect your AI** (§11).

Signing in lands on Your account → Organisations (or back on the page that sent them to sign in, such as Klip's activation link). **Chat** (`/chat`, first in the sidebar, with an unread count there and on each card in Your account → Organisations): one channel per organisation for everyone in it (`org_messages`, live through Realtime; `org_chat_reads`, `mark_chat_read()`, `chat_unread_count()`). People write, @mention each other (highlighted, in the box as they type too), reply, edit and delete their own, and share hooks, CTAs, formats, brands and shoots as cards (**Share to chat** on their rows and pages; a card links back, e.g. `/library?tab=hooks&open=<id>`). Kreate posts its own updates (every shoot status change: planned, being filmed, filmed, in editing, Live, and moving back, e.g. "S008 is back to draft"; someone joining; an AI app adding drafts), each switchable in Settings → Defaults → Chat updates (`settings.chat_events`). The AI connector can read the chat and post to it (marked "via" the app). Emailing @mentions is for later.

Below the bar, an organisation's pages have its sidebar; opening an organisation lands on its Library:

| Tab | Purpose |
|---|---|
| **Library** | Hooks (scripts and types), CTAs, **Formats** (VOs are written in shoots) |
| **Planner** | Shoots list → shoot planner (with calculator) → checklist → exports |
| **Brands** | Brands (Trybe deal data, CSV import, filters), products with slot values, brand → channel assignment |
| **Settings** (team) | Channels and who's on them, team and cast, billing, defaults (time per item, speech pace) |

UI conventions: every destructive or state-changing action asks in an in-app confirm dialog (never a browser alert); collapsible sections start collapsed; long lists paginate and show a spinner while loading; each Library tab has a `?` help popover.

---

## 5. Templating

### Slot syntax

Scripts use double-brace slots: `{{brand}}`, `{{product}}`, the org's channel slots, plus any custom slot.

- `{{brand}}` and `{{product}}` are built in and filled from the product.
- **Channel slots** are the org's own (Settings → Scripts: `settings.channel_slots`, each a name, description and example), filled per channel from that channel's value (Settings → Channels: `channels.slot_values`), e.g. topdogugc's `{{dog}}` is "my Doberman" on one channel and "my two dogs" on another. On items shared by every channel, a channel slot is filled as the channels' values joined with " / " ("my Doberman / my Vizsla"), and only counts as unfilled if a channel on the shoot has no value.
- Custom slots (e.g. `{{benefit}}`, `{{price}}`, `{{offer}}`) are any other `{{name}}`. They aren't defined anywhere first: each shoot fills its own (`shoots.slot_values`), so every shoot starts blank.
- The script editor lists the available slots, and highlights recognised vs unrecognised slots as you type.
- Unfilled slots are flagged in previews and block "Mark as planned".
- On a draft shoot, a **Fill in slots** section in the planner lists every unfilled slot with the codes that use it (hooks and CTAs first). Custom slots are typed in there and saved on that shoot only (`shoots.slot_values`); a channel slot asks for the value of each channel on the shoot that has none (admins, saved to the channel). A line can still be overridden instead.

### Rules

- **Per channel:** every hook, VO and CTA is filmed per person per channel. A script that uses a channel slot needs a separate take for each channel (each says that channel's value); one that doesn't is recorded once and that take fills each of the person's channels. There are no universal hooks: hooks never cross shoots.
- VOs should be written to suit every channel by default so all channels can share them. Not enforced; soft warning if a VO uses a channel slot.
- **Script rules** (Settings → Scripts: `settings.script_rules`): words or phrases the org doesn't want in scripts, each with the warning to show and optionally what to say instead. Matching ignores case, hyphens and plurals. Every script editor underlines them with the warning, and a connected AI is told to avoid them. (topdogugc's: "owner" → "dog parent".)
- Editor UI: highlight slots, show a live preview against a chosen product + channel.

---

## 6. Data model

All tables get `id uuid pk default gen_random_uuid()`, `created_at`, `updated_at`, and `created_by uuid default auth.uid()` (stamped by trigger) unless noted. Library tables get `archived boolean default false` (archive instead of delete, so past shoots keep their references) and an optional `source_url` (must be http/https) for where the idea came from. Lists show "Added by X · date".

### Reference data

**orgs** — `name`, `slug unique`, `next_shoot_number` (each org counts its own shoots)

**org_members** — `org_id`, `user_id`, `role check (role in ('admin','member'))`, `display_name`

**org_invites** — `org_id`, `email`, `role`, `display_name`: an email invited who hasn't signed in yet (§3)

**profiles** — one per auth user, synced by trigger
- `id` (= auth user id), `email`, `full_name`, `avatar_url`

**settings** (single row)
- `default_submission_rate numeric default 0.05` — the default batch size for new shoots (share of valid recipes)
- `minutes_per_hook numeric default 4.5`
- `minutes_per_cta_sync numeric default 3`
- `minutes_per_vo numeric default 9`
- `minutes_per_cta_vo numeric default 3`
- `productive_hours_per_day numeric default 6`
- `words_per_second numeric default 2.5` — speech pace for estimating VO length
- Clip check presets (§10a): `clip_aspect_width int default 9`, `clip_aspect_height int default 16`, `clip_min_width int default 1080`, `clip_min_height int default 1920`, `clip_min_fps numeric default 24`, `clip_max_fps numeric default 60`, `vo_min_share numeric default 0.6`, `vo_max_share numeric default 1.75` (VO length as a share of the script's estimated reading time)

**people** — on-camera talent
- `name text`, `slug text unique` (lowercase kebab, used in folder names), `active boolean`
- `user_id` — optional link to a member's account; that member's checklist shows their own shots. A person belongs to one org: someone in two orgs is a separate person in each
- Everyone on camera has a login. A person isn't managed directly: adding a member to a channel (Settings → Channels) makes their record, named from their display name. Their slug never changes, renaming them in Team and cast renames the person, and taking them off their last channel makes them inactive (they can't join new shoots; past shoots keep them). An invited email can be added to channels too, and joins them on first sign-in (`org_invites.channel_ids`).

**person_channels** — `person_id`, `channel_id`, pk on both. People linked to a channel; recipes on that channel can mix their parts (§9).

**channels**
- `name text` (e.g. `topdognix`), `slug text unique`, `slot_values jsonb` (its value for each channel slot, §5), `folder_slug text` (e.g. `nix`, `whiskey`, `both`), `active boolean`. `dogs text[]` is still sent in the manifest; `dog_phrase` is deprecated (copied into `slot_values.dog`) and will be dropped.

**angles** — **hook types** (the table keeps its old name; editable, title case): the kind of opening a hook uses
- `name text unique`, `description text`. Seed: Curiosity, Problem, Testimonial, POV, Skeptic, Contrarian, Demo, plus Confession, Newness, Price anchor and Offer (the strongest types in the 2025–26 creative benchmarks) and Sign (the hook delivered on a handwritten sign held to camera), each with a description. Set on hooks only (`hook_templates.angle_id`); formats are the *structure* of the video.

### Brands

**brands**
- `name text`, `slug text unique`, `status text check (status in ('prospect','auditioning','piloting','active','paused'))` (piloting: the first sample video is in, to keep the sample rate up, before it's active)
- Trybe deal: `trybe_url text`, `trybe_score numeric` (the marketplace's listing, not the account's terms)
- **The deal** lives in **brand_deals** (one per brand, the team's only: cast and guests never read it): `pay_types text[]`, any of `flat` (`flat_fee`, per approved video), `retainer` (`retainer_fee`, per month), `commission` (`commission_pct`, % of sales) and `ad_spend` (`ad_spend_pct`, % of the brand's ad spend on our videos), `currency` (ISO code, default GBP), and `notes`. An amount is kept only while its type is ticked; no types means not agreed yet. Scrybe imports map their pay figures and labels to these types. A brand shared to chat previews its public `about`, never the notes.
- `starred boolean` marks the particularly good brands: a star on every brand card, row and page, and a Starred filter on Brands.
- `archived_at timestamptz`: archiving hides a brand from Brands (except the Archived status filter) and its products from the pickers for new shoots, hooks and CTAs. Its shoots, products and filmed work stay; Restore on the brand page brings it back. Nothing deletes a brand.
- Import: `trybe_brand_id text`, `trybe_data jsonb` — everything else from the Scrybe export (about text, category, website, earnings, top formats, unrecognised columns under `extra`)
- `videos_required int` — legacy, no longer shown
- New brands are assigned to every active channel by default (trigger).

**brand_channels** — which channels a brand's deal is funnelled to
- `brand_id`, `channel_id`, primary key (`brand_id`, `channel_id`)

**products**
- `brand_id`, `name text`, `slug text`, unique (`brand_id`, `slug`)
- `claims_allowed text`, `claims_forbidden text`, `notes text`

**product_features** — a product's core features, edited with the product on its brand page
- `product_id`, `name text`, `description text`, `sort_order int`
- `slug text` — names the feature's b-roll folder (`b-roll/<beat>/<slug>/`); set from the name when the feature is added and never changed, so renaming a feature keeps its folder. Unique per product.
- Removing one leaves its VOs about the product as a whole (`feature_id` set null), and its b-roll shots become generic

### Library

**formats** — the structure of a video
- `code text unique` (e.g. `F01`), `name text`, `description text`
- `beats text[] default '{problem,product,result}'`
- `kind text` — `modular` (a VO between a Library hook and CTA) or `standalone` (opens and closes itself: its first beat is always `hook` and its last `cta`, filmed as takes like any beat; never paired with Library hooks or CTAs)
- `beat_descriptions jsonb` — beat → guidance: what to write in it (shown under the beat in the VO editor, given to a connected AI, and as `?` help in the b-roll planner)
- `beat_examples jsonb` — beat → an example line (shown in the VO editor, given to a connected AI). Every format has them.
- `beat_display jsonb` — beat → `face` (filmed), `screen` (a text message on a phone screen, not filmed) or `voice_note` (a filmed take played as a voice-note bubble; see Text Thread format). Missing = face. **Formats are footage-agnostic** (Joe, 2026-11-30; `formats_footage_agnostic` check): a format says what's said in each beat, not how its footage is used. Every filmed VO beat is on camera in the untreated version, and the shoot's treatments decide the rest (Over b-roll, greenscreen, picture-in-picture). Hooks and CTAs always play their own take, a standalone format's own too. Beats once set to `broll` became `face` (migration `footage_agnostic_formats`); manifests from before (schema < 16) keep theirs.
- `source_url` — a reference video for the format, shown when writing its VOs
- `target_seconds int`
- `cta_modes text[]` — legacy, no longer used: any CTA can follow any VO

**body_templates** — VO scripts, each belonging to a format. Not in the Library: VOs are only written in a shoot (§9), for its product.
- `format_id` (`angle_id` is legacy: VOs no longer get a hook type)
- `product_id` — the product it sells (required)
- `feature_id` — optional: one of that product's features (a trigger checks it), or null for a VO about the product as a whole. VOs have no title; they're shown by feature (or "<product> as a whole") and script. `title` is legacy.
- `shoot_id` — the shoot it was written in (set null if that shoot is deleted). Later shoots of the same product can use it too.
- `person_id` — who wrote it: the signed-in user's person on the cast (an admin can pick anyone on the shoot). Everyone on its channel reads it (`cast_channel_id`, below), and only they or an admin can edit or delete it (or its links): restrictive RLS policies using `private.is_me(person_id)` / `private.is_admin()`.
- `beats jsonb` — ordered array: `[{ "beat": "problem", "script": "...", "alternates": [{ "script": "..." }] }, ...]`; beat names must match the format's `beats`. `alternates` are other wordings of the beat: each is filmed as its own take and combined into extra versions (wording mixes). On a standalone format's hook beat, each wording can carry a `hook_type`. `parts` (Joe, 2026-12-17) are a beat's further sections when there's more to say than one take holds: `[{ "script": "...", "alternates": [...] }]`, each filmed as its own take (`problem/V01-p2`, its wordings `problem/V01-p2-2`) and played straight after the one before, under the same beat and its b-roll. Each section has its own wordings, mixed like any beat's. A standalone format's hook and cta beats never have parts.
- `est_seconds int` — **computed** from the word count ÷ `settings.words_per_second`, not typed in
- `tags text[]`, `notes text`

**body_template_products** — legacy, no longer used (VOs now belong to a product through their feature).

**hook_templates**
- `script text`, `angle_id` (its hook type), `est_seconds int`, `tags text[]`, `notes text` (`is_universal` is legacy, always false)
- `product_id` — kept for one product: in the Library under it (filterable), offered only on that product's shoots. Null = a general hook, offered on every shoot.
- `shoot_id` — written in that shoot for that shoot only: hidden from the Library and the picker until saved to the product (which clears it and sets `product_id`). At most one of the two is set.
- `filming_notes text` — how to film it (shown on the checklist)
- `caption text` — suggested on-screen caption (may use slots)

**cta_templates** — like hook_templates: `product_id` (kept for one product) or `shoot_id` (written in that shoot only, until saved to the product); at most one.
- `script text`, `mode text check (mode in ('sync','vo'))`, `est_seconds int`, `tags text[]`, `notes text`

**A VO's channel** (`body_templates.cast_channel_id`, one of the writer's): everyone on the shoot who's on that channel reads the VO, beat for beat, there only, and their beats can be mixed there (§14). A channel only the writer is on makes it theirs alone; a shared one (two siblings, a couple) has everyone on it read it. With no channel, it's read on each of the writer's channels by everyone on them. A draft's shot list follows it: changing the channel, or who's on a channel, adds and takes off VO lines when the shoot next opens or the VO is saved. **vo_cast** (`body_template_id`, `person_id`) was the older hand-picked cast; nothing reads it any more.

**vo_hook_links**, **vo_cta_links** — `body_template_id` + `hook_template_id` / `cta_template_id`. A VO linked to hooks (or CTAs) only goes with those; the link is one-way, so they still go with other VOs. No links on a side = any. Links are kept with the VO, so reusing it on a later shoot brings its linked hooks / CTAs too. No longer set in the VO editor (standalone formats cover a VO that needs its own hook and CTA); none exist, and the recipe logic that reads them is inert.

Hooks, CTAs and VOs written in a shoot (`shoot_id` set) can be deleted (RLS), when they come off it and no shoot uses them; Library ones can't.

**treatments** — ways a finished recipe is presented (§12b Treatments). **One set for every account** (no `org_id`): everyone signed in reads them, and only migrations change them. Each shoot can switch any off for itself (`shoots.treatments_off`).
- `name text unique`, `description text`, `source_url`, `sort_order`
- `kind` — `layout` (changes which footage plays), `overlay` (a layer drawn on top) or `footage` (needs Klip to prepare clips)
- `placement` — `hook`, `video` (the whole video) or `cta`
- `needs text[]` — what a recipe must have for it: `text` (AI writes it from the script), `speaker_video`, `old_footage`, `offer`
- `component text`, `settings jsonb` — what Klip's renderer draws it with, and how. Only the contract's components can be drawn (`layout`, `search_bar`, `placed_text`, `retro_look`, `greenscreen`, `picture_in_picture`, and `combo` of those: docs/contract.md §5); any other makes no versions, is flagged in the Library and can't be switched on
- `active` — on: offered to every shoot, and applied to every recipe that has what it needs unless the shoot switches it off; off: kept, not offered
- `system` — built in (Over b-roll; Face to camera until 2026-11-30, archived since the untreated version is face to camera): can't be archived, deleted or changed in kind by people (a trigger enforces it)
- `placement` — where it lands: `hook`, `vo` (every VO beat), `cta`, or `video` (the whole video). **Greenscreen and picture-in-picture are on the VO only** (`vo`, 2026-11-27), never the hook or the CTA; an older manifest that says `video` is read as `vo`. A layout re-lays the VO's beats, so it counts as the VO's.
- **Combinations are automatic** (2026-11-27, manifest 15): every treatment that's on combines with the others that land on a different section, at most one on the hook, one on the VO and one on the CTA (e.g. Search bar + Greenscreen, Unusual text placement + Face to camera). A whole-video treatment (Retro look) combines with nothing. Each combination is its own version (`Search bar + Greenscreen`, slug `search-bar-greenscreen`), applies where every part would, and is scored in the batch loop through its parts. Switching a treatment off for a shoot takes its combinations with it.
- `parts uuid[]` — retired: the **curated combinations** (Search then face to camera, Placed text then face to camera, Search then picture-in-picture) are archived. Live shoots whose manifest is older than 15 keep theirs, and make no automatic ones, so their recipes don't change.
- Seeded: Over b-roll (built in, on the VO only: retired 2026-12-01 and back 2026-11-30 when formats became footage-agnostic; Face to camera archived then), Search bar, Retro look (VHS grain, date stamp, throwback font: Motion's "Nostalgia"; needs nothing), Unusual text placement, Greenscreen, Picture-in-picture. The curated combinations are archived (combinations are automatic). The Offer badge is archived (an offer goes in the script when the brand has a confirmed one), and so is Text thread (it becomes a format: see Planned: Text Thread format).

**template_usage** (view) — `kind`, `template_id`, `shoot_count`, for "used in N shoots".

### Planner

**shoots**
- `code text unique` — auto-assigned sequential `S001`, `S002`, …
- `product_id`, `shoot_date date`, `location_notes text`, `notes text`
- `status text check (status in ('draft','planned','shooting','filmed','editing','edited'))` — `draft` → `planned` → `shooting` → `filmed` (and back, §9) → `editing` (Klip has the manifest) → `edited`, shown as **Live** (recipes built, batches running; §12b). Batches carry their own statuses
- `stale_at`, `stale_by` — set when an admin marks the shoot **stale** (any time, from the shoot page's header; **Not stale** clears it). A stale shoot is archived from view: the shoots list hides it (its **Stale** filter shows only stale shoots) and so does the brand page. Its status and everything else stay as they are.
- `exploit_share numeric default 0.7` — no longer used (batches stopped splitting exploit / explore, 2026-11-25)
- `started_at`, `started_by`, `ended_at`, `ended_by` — stamped by trigger on status changes only
- ~~`broll_variations`~~: b-roll variations are gone (Joe, 2026-12-16; migration `20270102000000` drops `shoots.broll_variations`): they added little variety and had people adding one clip to several slots (S009). Every b-roll shot wants one clip per channel and every hook + VO + CTA gets one b-roll selection; the plan still says `broll_variations: 1` for Klip.
- `vo_variations int default 1` (≥ 0) — **Cast mixes**: mixed versions per VO per channel, beats swapped between the people cast on it (0 = no mixing)
- `treatments_off uuid[] default '{}'` — the treatments this shoot leaves out of its recipes (new ones are on everywhere). Switched on the General tab's Treatments card, or with the connector's `update_shoot`, until the shoot goes to editing (a trigger enforces it); from there Klip's manifest holds the treatments it was given
  - **Does the shoot need b-roll?** (2026-11-30) Each treatment on the card says whether it needs b-roll (Over b-roll, greenscreen, picture-in-picture) or not, and the card names the ones that are on and need it (`brollNeeds`): treatments alone decide it, since formats are footage-agnostic and hooks and CTAs always play their own take. With none, the B-roll tab is greyed out, the checklist leaves structured b-roll out (and its count of what's left) and the calculator doesn't count it. Text video shots are filmed regardless.
- `wording_variations int default 1` (≥ 0) — **Wording mixes**: extra versions per VO per person from combining its beats' alternate wordings, and per hook and CTA pairing from their other wordings (0 = first wordings only). Capped at the most any VO's wordings, or a hook's and a CTA's, combine. It only shapes the recipes, so it can change in Setup until the first batch; on a Live shoot a change writes a new manifest version and rebuilds `recipes.json`
- `submission_rate numeric` — defaults from settings
- `slot_values jsonb default '{}'` — the custom slots filled in for this shoot, e.g. `{"benefit": "calmer walks", "offer": "20% off"}` (the planner's Fill in slots)
- `runway_target int default 60` — target submissions per channel per month, for runway
- `kit text check (kit in ('audition','scale','custom'))` — a tag for the shoot only; it changes nothing
- `hook_allocation text` — legacy, unused: every item is per channel

**shoot_people** — `shoot_id`, `person_id`, pk on both
**shoot_channels** — `shoot_id`, `channel_id`, pk on both. Default: the product's brand's `brand_channels`.
**shoot_formats** — `shoot_id`, `format_id`, pk on both. Formats added to the plan (VOs and b-roll follow them).

**shoot_items** — one row per person per thing to film or record
- `shoot_id`, `person_id`
- `kind text check (kind in ('hook','body','cta'))`
- `hook_template_id` / `body_template_id` / `cta_template_id` (exactly one set, matching `kind`)
- `code text` — shared per template within a shoot: everyone filming the same hook has the same code, on every channel. Hooks `H01…`, VOs `V01…`, CTAs `C01…`. Unique on (`shoot_id`, `person_id`, `channel_id`, `code`).
- `channel_id` — the channel this item is filmed for (every kind of item); a person has one item per code per channel they're linked to
- `channel_id` — null (hooks are used for every channel); kept for older rows
- `script_snapshot` — `text` for hooks/CTAs, `jsonb` beats for VOs: the template at plan time
- `script_override` — same type, nullable: per-person rewording; takes priority over the snapshot
- `alternates text[] default '{}'` — hooks and CTAs only: wordings 2, 3… of the line, for everyone on the shoot (own rewordings are of the first). Each is filmed as its own take beside the first (`H01-2`, `H01-3`; up to 5 more), its slots filled when the shoot is planned, and like the codes they're frozen once it leaves draft (`guard_shoot_item`). Set in the shot list (Edit → For everyone, or Add a wording) and through the AI connector (`edit_shot_list` `other_wordings`, `add_to_shot_list` new hooks' and CTAs' `other_wordings`)
- `caption text` — hooks only: the template's caption, snapshotted
- `cta_mode text` (copied from template for CTAs), `location text`
- `status text check (status in ('planned','filmed','skipped')) default 'planned'`, `sort_order int`
- `take_notes text` — legacy, no longer shown (every clip is the final take)

Snapshots matter: editing a template later must never change a shoot that's already planned.

**broll_shots** — b-roll shot list; each channel films its own clips of a shot, but only channels with a VO it can go under: a format's shot needs a VO with its beat (any format, as beats are filed by name), and a product feature's a VO about that feature. General product shots (no format) are filmed on every channel. With no such VO anywhere nobody films it, and the planner flags it; otherwise the planner says how many channels film it ("1 channel", "2 channels", "All channels")
- **B-roll under the VOs** (Joe, 2026-12-18; migration `20270103000000`): a structured video's shot belongs to one VO's beat on the shoot: `body_template_id` (the VO), `beat`, `part` (the beat's section, §7c of the contract), `position` (the order it plays in under that beat) and `shot_number` (its number there, never changed: its folder `b-roll/<VO>/<beat>[-p<part>]/<NN>`, so reordering never moves footage). It's filmed on every channel with the VO, and goes when the VO comes off the shoot (a trigger). No general shots and no feature tags: the VO says what it's about. Draft shoots moved over (each format-beat shot under the first VO of its format with that beat and feature, copies under the others filmed together, library shots copied with their clip; general shots dropped); shoots past draft keep the fields below.
- `shoot_id`, `format_id` (older shoots; null = general product shots: none are added since 2026-12-02, b-roll is only a format beat's; shoots in editing or Live can still have them), `beat text`, `description text`
- `feature_id` — the product feature the shot is for (set in the planner while the shoot is a draft): its clips go in `b-roll/<beat>/<feature slug>/` and only under VOs about that feature. Null = generic b-roll for its beat, used under any VO.
- **No linked shots** (Joe, 2026-12-11; migration `20261224000000`): `same_as` (the planner's **Also for…**, and a text shot's **Same as…**) is gone, and linked shots became their own shots. One clip that fits several shots, structured or text, is ticked against each on the checklist (the b-roll bin), so it's still filmed once.
  - **Filming shots together** (Joe, 2026-12-12; migration `20261231000000`): shots stay their own shots in the planner (each keeps its beat, format, feature and folder), but an admin can mark shots as filmed together with **Film with…** on a shot (B-roll tab, and a text video format's shots). On the checklist they're one card, under the first one's heading, naming the others ("Also for …"), and a clip added there fills every shot of the card on that channel (one file, as the b-roll bin ticks it); Remove takes it off them all, and Skip skips them all. Only shots filmed the same way can be together (`shared/utils/filmGroups.ts`, and a database check): structured videos' shots with each other, text videos' shots with each other (across text formats too), stills only with stills, never a library shot. `broll_shots.film_group` holds the group; a group left with one shot is no group. The AI connector sets it with `update_broll` `film_with` and `get_shoot` lists each shot's `film_with`.
- `clips_filmed int` — clips saved on set, across all channels (a shot with no `channel_id` is filmed for every channel on the shoot; each channel films as many clips of it as it likes)
- `status text check (status in ('planned','filmed','skipped'))` — `filmed` once every channel it's filmed for has at least one clip
- `channel_id` — null; kept for older channel-specific rows
- `sort_order int`

**shoot_clips** — one row per deliverable with footage on some phone: a shoot item (`item:<id>`) or one b-roll clip for one shot on one channel (`broll:<shot>:<channel>:<n>`; b-roll rows can share a `path`, one file ticked for several shots)
- `shoot_id`, `target text`, unique on both; `file_name`, `size`, `state` (`saved` | `uploaded`), `path` (in Dropbox, once uploaded); `created_by` = whose phone it's on
- Live over Supabase Realtime, so every phone sees a clip as soon as it's added anywhere. The clip itself stays on the phone that added it until it's uploaded.

**shoot_manifests** — every manifest written for a shoot (`shoot_id`, `version`, `data`): the plan when editing starts, the full index when it goes Live (§12b).

**shoot_shortlists** — a Live shoot's batches (§12b)
- `shoot_id`, `code` (`B01`…), `size`, `entry_ids text[]` (recipe IDs; never repeated across batches), `manifest_version`
- `status text check (status in ('batched','rendering','submitted','measured')) default 'batched'`, `status_at` — when it last moved
- `exploit_share numeric` — the exploit share older batches were picked with (null from 2026-11-25)

**batch_scores** — one score per element a measured batch used: `shortlist_id`, `element_kind` (`hook`, `vo`, `cta`, `format`, `hook_type`, `treatment`, `person`), `element_key` (a code, hook type, treatment slug or person slug), `score` (`winner` | `mid` | `loser`), `notes`.

**shoot_element_overrides** — an element dropped (`dropped` true) or kept (false) by hand, overriding the automatic drop: `shoot_id`, `element_kind`, `element_key`.

### Reserved for later (do not build yet; keep names free)

`clips`, `recipes`, `jobs`, `submissions`, `template_stats`.

---

## 7. Library tab

Tabs: **Hooks** (two views: **Scripts**, the hooks themselves, and **Types**, the hook types they're tagged with), **CTAs**, **Formats**, **Treatments** (read only: every account has the same set, and each shoot switches any off on its General tab). Hooks and CTAs written in a shoot only show once saved to a product; both can be filtered by product. VOs aren't in the Library: they're written in each shoot, for its product (§9).

- List view with search, filters (hook type, product, tags, CTA mode, archived) and sort; paginated.
- Tags input autocompletes from tags already used in the Library.
- Create / edit drawer:
  - Script editor with slot palette and slot highlighting.
  - Live preview: pick a product + channel → rendered script with slots filled; unfilled slots flagged.
  - Hooks: filming notes and suggested caption.
  - Validation rules from §5.
- **Formats:** one row per format (description, beats, target), with how many VOs are built on it. The format editor edits beats and each beat's description and example. **No b-roll suggestions** (Joe, 2026-12-11; migration `20261226000000` dropped `formats.beat_broll` and `settings.general_broll`): b-roll shots are written on the shoot.
- Archive / unarchive (with confirm). No hard delete if referenced by a shoot.
- Usage count per template ("used in 4 shoots").
- Duplicate action.
- Seeded starter library: 30 hooks, 15 CTAs, 10 VOs, 5 formats, with starter beat descriptions.

---

## 8. Brands tab

- Brands list with status chips, assigned channels and deal summary; paginated.
- **Filters and sort:** Trybe score, pay model, commission %, flat fee, category, channel, text match.
- **Scrybe CSV import:** accepts any version of the Scrybe export (column names matched by alias, unit words ignored, unknown columns kept in `trybe_data.extra`). Every imported brand comes in as a **prospect**; existing brands (by Trybe id or slug) are updated rather than duplicated. A preview shows what will be created/updated and which columns weren't recognised.
- Brand detail: edit fields and Trybe deal, full Trybe "about" text (with link to the full description on Trybe), assign channels, list products.
- Product detail: name, slot values editor (key/value rows), allowed/forbidden claims, notes, list of shoots for this product.

---

## 9. Planner

### Shoots list

Table of shoots: code, brand, product, date, status, people, channels, estimated recipes, estimated submissions. Filter by brand, product, status. "New shoot" button.

### Shoot planner

A **summary panel** sits above the tabs and updates live: recipes, estimated submissions, hooks · VOs · CTAs, people · channels, the date and shoot days, and how many things need checking (opens General), with a **Calculator** button that opens the full calculator. The open tab is in the URL (`?tab=`). Sections with a **Clear** action confirm first.

1. **General:** what's left before planning, the calculator's warnings, slots to fill, batching (once filmed) and **Setup**: product (locked once the shoot has VOs, which belong to it), date, location, people (add/remove; any active person), channels (default from the brand), batch size (% of valid recipes, default 5%), runway target, **Cast mixes** and **Wording mixes**, kit tag. Everyone must be linked to at least one of the shoot's channels (it blocks planning).
2. **Formats:** add or remove formats on the plan. Removing a format (confirmed) also removes its VOs and its b-roll.
3. **Hooks:** on one shared shot list that **everyone films together**: each person films every hook once per channel they're linked to (the per-person rows show person · channel). Picked from the Library (general hooks and the shoot's product's own), or **Write a hook** right here: it's this shoot's own (badged "Written here", not in the Library). If it works, **Save to [product]** in its Edit menu keeps it in the Library for that product's later shoots. Removing a hook written here deletes it unless another shoot uses it.
4. **VOs:** written here, for the shoot's product, grouped by format (one collapsible panel per format on the plan). **Write a VO** (or **Write F01** on a format) opens the VO editor. Its writer is the signed-in user's person on the cast (someone not linked to the cast, or not on the shoot, can't write one); an admin instead picks anyone on the shoot. Only the writer or an admin can edit it. **Channel** picks one of the writer's channels (empty: all of them); everyone on the shoot who's on it reads the VO there, and the field says who, and their beats can be mixed there (Cast mixes). The editor has what it's about (one of the product's features, or the product as a whole), a format, **Only with hooks** / **Only with CTAs** (links to the shoot's hooks and CTAs: the VO only goes with those; empty = any), one block per beat and the estimated length (computed). Saving puts it on the shot list for everyone who reads it, on its channel; its format joins the plan. **The VO** in a VO's Edit menu (writer or admin only) reopens it; its beats update this shoot's copy. A linked VO's row says "Only with H01, H03". **Earlier VOs** offers the product's VOs from its other shoots (written by someone on this shoot), bringing their linked hooks / CTAs onto the shoot. Removing a VO written here deletes it unless another shoot uses it. For each beat the editor shows the format's guidance and example line, how the beat is shown (face or over b-roll) and the format's reference link; **Another wording** adds an alternate wording of the beat. **Extend this beat** adds a further section below it (Part 2, 3…), with its own text and wordings, for more than one take holds; each part is filmed as its own take and played straight after the one before. A standalone format's hook and CTA can't be extended. In a standalone format the first block is the video's hook and the last its CTA, and each hook wording can be given a hook type. **Copy from** (top right of the editor) lists earlier VOs in the same format (the writer's own first, then everyone's, any product or feature) and copies one's beats and wordings in; the writer, product and what it's about stay as set.
5. **CTAs:** like hooks: from the Library (general CTAs and the product's own), or **Write a CTA** here (script and mode), this shoot's own until **Save to [product]**.
6. **B-roll under the VOs** (Joe, 2026-12-18): on a draft (or any shoot whose b-roll is under its VOs), b-roll is written in the **VOs tab**, under each VO: a **B-roll** panel lists each beat filmed over b-roll (and each section of an extended beat) with its words and its shots in the order they play, numbered. Each beat has **Add shot**, **Use one from another VO** (the same shot under this beat too: filmed together, one clip for both; a library shot's clip is ticked on a library shot here) and **From the library**; shots move with up and down arrows, and each has its description, the product-visible toggle and Film with… ("Filmed with 2": no list of the other VOs' beats, and no per-beat shot count, Joe 2026-12-19). The **B-roll tab** is the filming list, read only: each VO's beats and shots in order, a shot filmed together listed once ("Filmed as V01 problem" on the others), library shots marked not filmed, and older shots under no VO listed to remove. The calculator warns per VO about beats with too few shots. The checklist groups b-roll by VO and beat, in order.
   **Older shoots' B-roll tab** (past draft, b-roll by format): one collapsible panel per planned format (name, description, shot count), a section per beat with its `?` description. **No general product shots** (Joe, 2026-12-02): b-roll only ever goes under a format's beat, so product shots never fill gaps in a problem beat; a format that wants pack shots has a beat for them. Shoots that hadn't gone to editing lost their general shots (migration `20261216000000`); a shot whose format no VO uses any more is listed under **Not in a format**, to remove. Each beat has **Add shot**, written on the shoot (no suggestions, 2026-12-11). A shot is just its description (and, optionally, a product feature). **From the library** on a beat (or **Library** on a shot, to find clips like it) adds library clips as shots of their own (below).

- On the Hooks, VOs and CTAs tabs, every item shows its rendered script (slots filled; `{{dog}}` per §5). One **Edit** menu per line: **For everyone** rewrites the shoot's own copy of a line (every person's snapshot) for this shoot only; the library isn't touched and per-person overrides stay on top. **Permanently** (hooks and CTAs) edits the Library template for later shoots and updates this shoot's copy to match (a planned shoot's copy with slots filled); other shoots keep their own copy, and universal hooks still only allow `{{dog}}`. **Per person** opens each person's own version. Or edit a person's line inline to create a per-person override. Captions on hooks are snapshotted.

- **Codes:** assigned automatically when items are added (H/V/C/U, sequential within the shoot, shared per template). **Re-number** closes gaps while in draft.
- **Status:** every change is on the shoot page's top bar: the next step is its button (Mark as planned, Start shoot, End shoot, Send for editing, Check edits, Go Live) and moving back is in **Actions** (Back to draft, Resume shoot, Revert to planned, Back to filmed, Back to editing). While editing, a collapsible card above the tabs (closed by default, with a badge: Not checked, Checks out or N to fix; a check with problems opens it) shows Klip's manifest and the result of Check edits. Planning and going Live say what they lock in their toasts, and the calculator's warnings stay in the calculator (its button shows how many).
  - Draft → **Planned** (confirm dialog; blocked by unfilled slots; freezes codes and snapshots, enables the checklist and exports).
  - Planned → **Back to draft** to keep editing.
  - Shooting or filmed → **Revert** (confirmed) to planned, as if the shoot never started (`public.revert_shoot`, then the app removes the `shoot_clips` rows): every tick and skip cleared, b-roll counts back to zero, the clip records and the upload request removed, the start / end stamps cleared and `shoots.reverted_at` set. Phones drop clips they saved before `reverted_at`. Anything already uploaded to Dropbox stays. From planned it can then go back to draft.
  - Planned → **Shooting** (Start shoot, or automatically on the first tick) → **Filmed** (End shoot; asks first if shots are still unticked).
  - Filmed → **Resume shoot** (Actions; a button on the checklist), when shots are still unticked. A resumed shoot keeps its original start time.
  - Elapsed time is shown while shooting and once ended.

### Calculator (live)

Recipes follow the batching rules (§14): one hook, one VO and one CTA, **all from the same person and the same channel**. A person only films for the shoot's channels they're linked to. Per person *p* and channel *c* (skipped items ignored):

```
recipes(p,c) = H(p,c) × B(p,c) × C(p,c)        (p's hooks, VOs and CTAs filmed for c; any CTA follows any VO)
recipes(c)   = Σ over p of recipes(p,c)
recipes      = Σ over c of recipes(c)
submissions  = round(recipes × batch size)        (also shown per channel)
concepts(p,c)= H(p,c) × B(p,c)                    (distinct hook × VO pairs)
```

Whether b-roll can cover every beat is only known once the edits are in (§14), so the planner's count is the most a shoot can make.

Time estimates (from settings). Everyone films on their own phone at the same time, so the shoot is as long as the busiest person:

```
on_camera_min(p) = hooks(p) × minutes_per_hook + sync_ctas(p) × minutes_per_cta_sync
vo_min(p)        = vos(p) × minutes_per_vo + vo_ctas(p) × minutes_per_cta_vo
(each counted per recording: a script that doesn't name the dog is recorded once for all of p's channels)
shoot_days       = max over p of on_camera_min(p) / 60 / productive_hours_per_day   (rounded up to 0.5)
```

Panel shows:

- **Per channel:** donut chart of estimated submissions with a legend table (share, recipes, runway).
- **Per person:** stacked bars of on-camera vs VO time, plus clips, recipes and concepts.
- **Totals:** clips, recipes, estimated submissions, on-camera hours, VO hours, shoot days, b-roll clips.
- **Runway:** months of supply per channel at the shoot's `runway_target`.
- **Warnings:** someone has VOs but no CTAs on a channel; items not on one of the shoot's channels; unfilled slots.

Chart colours use a fixed, colour-blind-checked categorical palette (`--chart-1…8`, separate light/dark values); every chart also shows its values as text.

**Text videos** (when the shoot has text formats and text) show as their own card, like Statics: up to the sum over formats with songs of `texts(f, c)` per channel *c*, where `texts(f, c)` is format *f*'s text for every channel plus its text for *c* only (text from before, with no format, counts under every format). It's the most it can make: once filmed, a format with fewer clips than variations makes fewer versions, and a song shorter than a text leaves it out. Their batch is the shoot's batch size of them (`estimateTextVideos`, `shared/utils/textRecipes.ts`).

Test case: Joe on Nix and Whiskey, Sam on Nix, Alex on Both, each with 10 hooks, 4 VOs and 3 CTAs per channel: Nix 240, Whiskey 120, Both 120, total 480 recipes; a 5% batch is 24.

---

## 10. Checklist and exports (available once a shoot is Planned)

### a) Checklist (on set)

Each person sees only what they film: their own hooks, VOs and CTAs, and b-roll for the channels they're on. Admins see everyone's and can filter by person. Someone who isn't on the shoot's cast (and isn't an admin) sees nothing to film.

Route: `/shoots/[code]/sheet?person=[slug]&show=[hook|cta|body|broll]&left=1`. The filters are optional and combine (e.g. one person's CTAs still to film); the URL can be shared. **Not done** (`left=1`) hides every shot and b-roll shot that's filmed or skipped, so only what's left to do shows; one worked on while it's on (a clip added or removed, a skip) stays until it's switched again, and with nothing left it says everything here is done. Section counts stay out of everything. An admin linked to a person opens on their own shots.

- Mobile-first, large tap targets. Updates save immediately.
- Header: shoot, product, brand, date, elapsed time, progress for what's showing, Start / End / Resume.
- Sections: **Hooks** (used for every channel), **CTAs**, **VOs** (recorded off set), then **B-roll** by beat.
- **One item per thing to film:** each hook, each CTA, and each wording of each VO beat (`V01 problem`, `V01 problem (2)` for its second wording, `V01 problem, part 2` for a further section), so progress is tracked take by take. A standalone VO's hook and CTA beats are items in **Hooks** and **CTAs** only (badged "Opens / Closes a standalone VO"); its other beats are in **VOs**. A beat shown on screen isn't filmed, so it isn't an item.
- **Only what recipes use:** hooks and CTAs go with modular VOs, so a hook or CTA shows only where a modular VO is filmed for its channel (`usedByRecipes`). A shoot of standalone VOs alone films none, and can be planned without them.
- Each item: code (and beat), rendered line, hook type, location, and filming notes ("How to film"). Skipping someone on a VO beat skips their whole VO (status is per VO).
- **Every deliverable gets its clip from the checklist** with **Add clip**, which picks a video from the phone. Every take is filmed, VOs and VO CTAs included: they're recorded on camera (selfie), so their picture is there for treatments such as greenscreen and picture-in-picture, and their sound plays over b-roll as before. A voiceover's length is checked against its script's reading time (Settings → Defaults). Clips are filmed and recorded in the phone's own apps (iOS compresses video its camera hands straight to a web page). **Takes:** each person films every item once per channel they're on; a line that doesn't say `{{dog}}` is one take for all of their channels (saved once, filling each channel's spot, uploaded once and copied in Dropbox to the other channels' folders), one that does is a take per channel. A VO is recorded **beat by beat**, one file per beat; the checklist asks for each beat to be filmed with the dog, doing something real, since any VO can play face to camera. An item is ticked off once every spot it has (every beat of a VO) has a clip; nothing can be ticked by hand. Removing a clip unticks it. Skip / unskip stays manual, and only an admin (the team) can do it (a trigger enforces it); cast just see what's skipped. Every wording of a beat is its own take (`problem/V01-2` beside `problem/V01`). A standalone VO's hook-beat takes are listed under **Hooks** and its CTA-beat takes under **CTAs**; only its other beats are under VOs.
  - **Everyone view:** each hook / CTA / VO once, with a row per person: their takes as Add clip buttons labelled by channel ("Nix + Whiskey", or a beat for a VO), Skip / Unskip for their whole entry, and their clips below. Per-person rewordings are listed under the item.
  - **Person view:** the same cards, just that person's row.
- **B-roll:** a row per channel that films the shot (only channels with a VO it can go under), each with an Add clip button (press it as often as you like) and its clips shown below once saved; each channel's clips go to that channel's b-roll folder. The shot is filmed once every channel has a clip (b-roll variations are gone, 2026-12-16; a second slot is for different footage, and the same video twice in one shot is refused). Filtered to a person, only the channels they're linked to show (shots with none are hidden). A shot shows green once the channels in view have their clips, and says which channels still need it ("Still needed from topdognix"), since it's only filmed once every channel has; its count is channels filmed, not clips. Skip covers the whole shot.
- **B-roll bin** (2026-11-25): a b-roll clip is one file in Dropbox (in the folder of the shot it was added for) that can be ticked against any b-roll shots, on any channel (**Use for more shots** on the clip, or **Shots** in the **B-roll clips** list at the top of the section). Each tick is its own `shoot_clips` row with the same `path`; nothing is uploaded or copied again. Picking a file that's already a b-roll clip for another shot offers to tick that clip instead. Removing it from a shot takes only that tick while others remain; the last one deletes the file. The manifest lists the file under every channel, beat and feature it's ticked for (schema 14), so recipes there can use it, and Klip edits it once. Each shot is its own card (shots are never linked, 2026-12-11): a clip that fits structured and text shots alike is ticked for each here.
- **B-roll libraries** (Joe, 2026-11-30): b-roll outlives its shoot. When a shoot goes Live, each edited b-roll file in its manifest is copied in Dropbox (nothing downloaded) into its product's library, `<brand>/<product>/b-roll/{raw,edited}/<channel>/<shoot>_<file>`, or the general library `_b-roll/…` when no shot it was filmed for has the product in it (the planner's **No product** toggle on a b-roll shot, `broll_shots.product_visible`). The raw and edited copies share the `<shoot>_<file>` stem, so Klip sees them as edited. Each is one row of `broll_library` (`shared/utils/brollLibrary.ts`): its library (product or general), the channel that filmed it (`channel_id`, its folder) and the channels it's for (`channel_ids`; empty for every channel: hands only, a neutral pack shot), its description, length, Dropbox content hash, Klip's `edit_version` (opaque, from contract v6) and where it came from. A Live shoot whose b-roll isn't in yet (Live before the libraries, or the copy failed) has **Add to the library**. Library → **B-roll** lists them by library and channel, with a preview link, **Edit** (the team fixes a clip's channels and description, which later shoots match it on; library clips have no features (Joe, 2026-12-11) and no beats (Joe, 2026-12-12, migration `20261230000000` drops `sections`): a shoot sets the beat and feature of the library shot it uses one as; the tags live only in Kreate, with no tag files in Dropbox, 2026-12-01) and archiving: clips are archived, never deleted, since recipes written earlier may still play them.
  - **Bringing in earlier b-roll** (Joe, 2026-12-11): Library → B-roll → **Bring in earlier b-roll** (the team) puts b-roll from before the libraries into the **general** library, for users to fix the descriptions over time. Two sources: Kreate's Live shoots with no clips in a library yet (copied as Add to the library is, `libraryEntries` with `general`), and footage from before Kreate under a Dropbox folder inside the Kreate folder, with the channel that filmed it (or any channel). That footage is copied in raw to `_b-roll/raw/<channel or any>/OLD<yymmdd>_<file>`, described by its folder and file names (`descriptionFromPath`), and edited by Klip the first time a shoot uses it, as an upload is. Nothing is moved, and a file whose content hash is already in a library is skipped.
  - **Uploading clips** (Joe, 2026-12-07): the team can also put b-roll it already has (stock it owns, footage from before Kreate) straight into a library: Library → B-roll → **Upload clips**, one or several files with one set of tags (library, channel or every channel, description). Only the raw file goes up, to `<library>/raw/<channel or any>/UP<yymmdd>_<file>`; its `edited_path` is where Klip will write the edit (same stem, `.mp4`), and the first shoot that ticks the clip has Klip edit it from the raw file (contract §6b, a missing edit). A file whose content hash is already in a library is skipped. The clip has no source shoot (shown as Uploaded), and **View** opens the raw file until the edit exists.
  - **Planning from the libraries** (step 2): in the planner's B-roll tab each shot has **Library** ("3 in the library" when good matches exist): the clips that fit it (`libraryFits`: this product's or general, not archived, for one of the shoot's channels (`channel_ids`, empty for every channel)), best first (`libraryMatches`: the most alike description, then this product's before general), with a preview, a search of the descriptions, filters (library, channel, chosen), pages of 25 and **Edit** (the clip's channels and description). Ticking clips only chooses them, and the footer adds them. **Library clips are shots of their own** (Joe, 2026-12-11; migration `20261227000000`): in the B-roll tab each chosen clip becomes a shot on the list under that beat, as if added by hand (`broll_shots.from_library`, the clip's description, the clip ticked on it in `shoot_library_broll`), shown as a library shot with its channel, **View**, **Edit** (the clip's channels and description; its shots take the new description) and remove, until the shoot goes to editing. A library shot is never filmed: the checklist and the calculator leave it out (`brollWanted`), and the plan hands Klip its clip as before. A clip already on the shoot can't be added twice. Draft shoots' clips ticked on written shots became library shots of their own; a text format's shot (a fixed place in its order) still has clips ticked on it, listed under it. A library clip fills the shot on the channels it's for (`channel_ids`: at first the channel that filmed it; Edit can add channels, or empty it for every channel, Joe 2026-12-11), or every channel the shot is filmed for when it's for none in particular. `channel_id` stays the channel that filmed it (its folder). Where a ticked clip covers a shot on a channel (`libraryCoveredChannels`), that channel doesn't film it: the checklist leaves it out (the card says how many clips come from the library) and so does the calculator.
  - **Library shots in the planner** (Joe, 2026-12-11): a library shot's feature (the VOs it plays under) can be changed on the list while the library is open, never so the clip plays twice in one video. The AI connector does all of this too: `use_library_broll` takes a library shot's `feature`, `update_broll` changes a library shot's beat and feature, and it can look after the whole library (Joe, 2026-12-12): `list_broll_library` lists every clip (by library, channel, source shoot, search, ids, archived or unused, a page at a time, with the shoots using each) and `update_library_clip` (admins) changes a clip's channels and description, or archives or restores it. Uploading and bringing in earlier b-roll stay in Kreate (they copy files in Dropbox from the browser). Written shots have no Library button: library clips are added from the beat's **From the library**.
  - **Klip and the manifest** (step 3, contract v6, manifest 17): the plan lists the ticked clips as `library_broll` by full Dropbox path (with the shot and the channels they fill), and the plan hash includes them when there are any. Klip brings each up to date while it edits the shoot (re-editing a stale one from its raw file) and keeps its edit in a sidecar beside it, `<file>.klip.json`. Check edits reads the sidecars (a missing or failed one is a problem), and the Live manifest lists each clip as b-roll by full path under the shot's beat and feature on each channel it fills, so recipes pool it with that beat's clips; its length and edit version go back on the library record. A path starting with `/` is read from there by the renderer.
  - **The same clip again** (step 4): the library keeps each clip's raw file content hash too (`raw_content_hash`). When a phone adds a b-roll clip on the checklist, it works out the file's Dropbox content hash (`dropboxContentHash`: the SHA-256 of each 4 MB block's SHA-256, joined; only when the library has hashes to match) and, when it's already in a library, offers that clip instead: ticking it for the shot (anyone filming can) rather than uploading it again.
  - **The AI connector** (step 5): `get_broll_library` lists, for each of a shoot's b-roll shots, the library clips that fit it, best first (`good` ones worth suggesting, `on_shoot` ones already on it), and marks library shots; `use_library_broll` (until editing) adds a clip as a library shot of its own under a named shot's beat (or a section and beat), or fills a text video format's shot with it, and takes them off (a library shot is deleted), refusing a clip that doesn't fit or is on the shoot already; `get_shoot` shows each shot's library clips (`from_library`).
- **Sanity checks** before a clip is saved, with presets in Settings → Defaults → Clip checks:
  - Video: aspect ratio (default 9:16 vertical), resolution (default at least 1080×1920) and frame rate (default 24–60 fps, measured by playing the clip briefly; skipped if the browser can't measure it).
  - VO recordings and VO CTAs: length against the script's estimated reading time at the speech pace (default 60%–175% of it); under a second counts as empty.
  - Anything off shows the problems and asks **Save anyway** or cancel. The clip card shows what was measured (e.g. `1080×1920 · 9:16 · 30 fps` or `0:42 · script ~0:38`) and how many checks failed.
- **Every phone sees every clip.** A clip added on one phone ticks its slot off on every other phone straight away ("Added", with whose phone it's on), so nobody films the same thing twice. Adding one anyway asks first ("Already added on Joe's phone") and takes over the slot. B-roll counts come from which slots have footage on any phone.
- **Clips are saved on the phone first** (IndexedDB, with persistent storage requested), so they survive reloads, closing the app and a flat battery. **Each clip then goes to Dropbox straight away**, one at a time with progress, while the app is open and online; clips saved offline, or whose upload failed, go the next time the checklist opens or the phone is back online, or with **Try again**. Each clip is let go from the phone once its upload is confirmed. An uploaded clip has a **View in Dropbox** button (its Dropbox shared link, made on first use), on the phone that added it and on everyone else's. Adding a file that's already the clip for a different shot on the shoot (same name and size, on any phone) asks first, naming where it's used ("V06 real reason · Joe · topdogwhiskey"); the same take on the person's other channels, and the same b-roll shot on another channel, aren't different shots. For b-roll it offers to use the existing clip for this shot too (the B-roll bin). **Replace** (a new take) and **Remove** take an uploaded clip out of Dropbox too, with its copies on the person's other channels (`shoot_clips.path` holds each spot's own file); a clip replaced or removed while it's still going up is deleted once it lands. Once the shoot is ended, **Upload all phones** (`shoots.upload_requested_at` / `upload_requested_by`) nudges every phone with the checklist open, or that opens it later, to send anything it still has. The checklist lists each phone's progress (e.g. Joe 3/7 uploaded) from `shoot_clips`. Failed uploads stay on the phone and **Try again** retries them.
- **Live on every phone:** `shoots`, `shoot_items`, `broll_shots` and `shoot_clips` are on Supabase Realtime, so ticks, skips, b-roll counts, starting/ending and the upload request show without reloading; coming back to the app reloads the checklist (iOS drops the connection in the background).
- There is no test mode: clips only ever upload to Dropbox (§12). Without it, Upload refuses and touches nothing, so the clips stay on the phone; a shoot can't end until Dropbox is connected (the app checks, and a database trigger refuses `shooting` → `filmed`), and starting one without it warns. Clips the old test mode marked uploaded (relative paths) go back to waiting if the phone still holds them, else show as lost, to add again.
- No notes: every clip is treated as the final take. No print view.
- When everything is ticked off, a toast offers to end the shoot.

### b) CSV

One row per shoot item and b-roll shot (a shared shot gets a row per channel that films it): `shoot, person, kind, code, channel, hook_type, cta_mode, location, script, status, raw_path`, where `raw_path` is where the clip is uploaded: the file (without extension) for hooks, VOs and CTAs, the folder for b-roll. For VOs, beats joined as `[problem] … [product] … [result] …`.

### c) The plan (in `manifest.json`)

The contract with the future worker. Download from the shoot page. Skipped items and shots are left out.

```json
{
  "schema_version": 1,
  "shoot": {
    "code": "S014",
    "date": "2026-10-20",
    "brand": { "name": "PawCo", "slug": "pawco" },
    "product": { "name": "Calming Chews", "slug": "calming-chews" },
    "broll_variations": 3, "vo_variations": 1,
    "submission_rate": 0.15,
    "slot_values": { "benefit": "calmer walks" }
  },
  "people": [{ "slug": "joe", "name": "Joe", "channels": ["topdognix"] }],
  "channels": [{ "slug": "topdognix", "folder_slug": "nix", "dogs": ["nix"] }],
  "formats": [{ "code": "F02", "cta_modes": ["sync", "vo"], "beats": ["problem", "product", "result"] }],
  "items": [
    {
      "code": "H01", "kind": "hook", "person": "joe", "channel": null,
      "template_id": "uuid", "hook_type": "curiosity",
      "script": "Nobody told me Calming Chews could do this…",
      "caption": "…",
      "file": "pawco/calming-chews/shoots/S014/edited/hooks/joe/H01",
      "raw_file": "pawco/calming-chews/shoots/S014/raw/hooks/joe/H01"
    },
    {
      "code": "V01", "kind": "body", "person": "joe", "channel": null,
      "template_id": "uuid", "format": "F02",
      "beats": [
        { "beat": "problem", "script": "…" },
        { "beat": "product", "script": "…" },
        { "beat": "result", "script": "…" }
      ],
      "file": "pawco/calming-chews/shoots/S014/edited/vo/joe/V01",
      "raw_file": "pawco/calming-chews/shoots/S014/raw/vo/joe/V01"
    },
    {
      "code": "C01", "kind": "cta", "person": "joe", "channel": null,
      "template_id": "uuid", "cta_mode": "sync", "script": "…",
      "file": "pawco/calming-chews/shoots/S014/edited/ctas/joe/C01",
      "raw_file": "pawco/calming-chews/shoots/S014/raw/ctas/joe/C01"
    }
  ],
  "broll": [
    {
      "channel": "topdognix", "general": false, "beat": "problem", "description": "anxious pacing",
      "folder": "pawco/calming-chews/shoots/S014/edited/b-roll/nix/problem",
      "raw_folder": "pawco/calming-chews/shoots/S014/raw/b-roll/nix/problem"
    }
  ]
}
```

Items: `file` is the edited clip (what the worker reads) and `raw_file` where Kreate uploads it, both without extension (the extension can differ between them). B-roll: `folder` / `raw_folder`, holding loose clips under their own names; `broll` has one entry per shot per channel (a shared shot is listed for every channel), `general` marks general product shots. `people[].channels` lists the channels a person is linked to; recipes on those channels can mix their linked people's parts. `formats[].cta_modes` is legacy and can be ignored.

### d) Folder skeleton (zip)

Download a zip of empty folders (each with a `.keep` file) plus the plan's `manifest.json`, to unzip into the Dropbox `UGC/` root folder. With Dropbox connected, the same tree is created directly in Dropbox instead (§12).

Everything from a shoot lives in its shoot folder, and everything a shoot produces is split by channel first: clips, recipes and renders. `raw/` and `edited/` have exactly the same tree: Kreate only uploads to `raw/`; Klip edits each take into the same place under `edited/`, with its blocks beside it (§12b).

```
UGC/
  [brand]/[product]/
    shoots/[S###]/                         named by the shoot code
      manifest.json                        the plan; the full index of every clip once Live
      raw/
        [channel]/                         topdognix/, topdogwhiskey/, topdogsiblings/: split by channel first
          hooks/[person]/H##.mov           one file per hook, named by code
          vo/[person]/[beat]/V##.mov       a VO filmed beat by beat, a folder per beat as in b-roll:
                                           problem/V01.mov, product/V01.mov…
          ctas/[person]/C##.mov
          b-roll/[VO]/[beat]/[NN]/         a VO shot's clips (b-roll under the VOs): its VO, beat
                                           (problem-p2 for a further section) and number
          b-roll/[beat]/                   older shoots: the channel's own b-roll, loose under the clips' own names;
                                           beats filed by name across formats. Generic: any VO
          b-roll/[beat]/[feature]/         b-roll for one product feature (its slug): only under
                                           VOs about that feature
          b-roll/general/                  general product shots (a feature folder works here too)
      edited/                              same tree as raw/
      batches/                             B01.json, B01.csv… (recipe references, grouped by channel)
      recipes.json                         every valid recipe, grouped by channel
      renders/
        B01/                               one folder per batch
          [channel]/[recipe id].mp4        each recipe's video, in its channel's folder
          report.json                      the stitcher's run report, entries grouped by channel
```

- **Hooks, VOs and CTAs are files named by code**, keeping their own extension. Re-adding one replaces the file. Klip saves the edited clip under the same name in `edited/` (the extension can differ).
- **Captions** are Klip's: it makes each take's captions as a block beside the edited clip (`H01.captions.webm`), from what was said. Kreate writes nothing beside the clips it uploads.
- **B-roll under the VOs** goes in its shot's own folder (`b-roll/V03/problem/02`): one shot, any number of clips, and the folder never changes when the shot moves in the order.
- **Older shoots' b-roll** is per shoot and loose: any clip in a beat folder can go under any VO with that beat, so clips keep their own names and a clash gets a number rather than overwriting. Beats are filed by name, so the same beat in two formats (e.g. `product`) shares a folder; general product shots go in `general/`. `shared` stands in for the channel only when a shoot has no channels.

All slugs lowercase kebab-case; generate once and never change after a shoot is planned.

---

## 11. AI connector

Kreate has **no built-in AI**: no drafting, rewording or b-roll suggestions, and no AI keys or usage to manage. People use their own AI (Claude, ChatGPT and others) through Kreate's **AI connector**, an MCP server their AI app connects to, on **Pro** and **Studio**.

- **Signing in:** the AI app signs in to Kreate as the person (OAuth). On the consent page they tick which of their organisations it may use (all, to start with; `connector_org_access`, set by `public.set_connector_orgs`, editable in Your account → Connect your AI). Each tool call names its organisation (`organisation`; `list_organisations` lists them), sent as the `x-kreate-org` header: `private.current_org_id()` honours it only for an organisation the person is in and, for an AI app's token (it carries `client_id`), only one that app was allowed. An app connected before this, with none picked, works in the person's current organisation.
- **What it can read:** brands, products and their allowed and forbidden claims, the Library (hooks, CTAs, formats with beat guidance and examples, hook types), a shoot's plan, and the organisation's **voice**: its preamble, channel slots and script rules.
- **What it can write:** hooks, CTAs and VOs as drafts (on a shoot or in the Library), which a person reviews and saves in Kreate. No deleting, planning or billing at first.
- **Chat:** it can read the organisation's chat and post to it when asked (`read_chat`, `post_to_chat`, labelled with the app's name); adding drafts posts a note there.
- **Tools:** `list_organisations`, `get_workspace`, `list_brands`, `get_library`, `search_library`, `list_shoots`, `get_shoot` (`list_brands` gives each brand's income, star and channels, and leaves archived brands out unless asked); writes: `add_hooks`, `add_ctas` (Library, tagged `ai-draft`), `add_vo` (on a shoot in one of its formats, every beat; tagged `ai-draft` and not on the plan until a person opens its link and saves it; a non-admin's AI writes as them, as the database requires), `draft_shoot` (a draft for a product, with formats; channels from the brand); shoots, everything the shoot page can change, through the same shared code (`shared/utils/shootPlan.ts`) and the same database rules: `get_shoot` (setup, people, channels, custom slots, formats, the shot list with locations and per-person wording, b-roll, and what still stops a draft being planned), `update_shoot` (product, date, people, channels and formats by name or code, custom slots, batch size, target, variations and mixes, kit, notes, treatments on or off by name until editing; draft-only fields refused once planned), `add_to_shot_list` (Library hooks / CTAs and the product's VOs by id, or hooks and CTAs written for the shoot), `edit_shot_list` (location, wording for everyone, a hook's or CTA's other wordings on a draft, a person's own wording, Library wording, keep for the product), `remove_from_shot_list`, `update_vo` (beats with alternates, title, feature, channel, put on the shot list; `add_vo` takes `on_plan` too), `add_broll` (custom shots per section and beat, optionally for a feature, or the section's suggested shots), `update_broll`, `remove_broll`, `set_shoot_status` (admins: planned, back to draft, start filming, end filming (Dropbox must be connected), resume a filmed shoot, stale; uploads, editing, going Live and making batches stay in Kreate and Klip), `get_batches`, `score_batch` (winner, mid or loser per element of a batch, and the batch's status) and `set_element_dropped` (drop or keep an element by hand, or back to the rule) on a Live shoot, `add_brand` and `update_brand` (every brand field: status, notes, income types and amounts, currency, Trybe page and score, star, channels by name, and archive or restore; income changes merge onto what's set), `add_product` (with claims and features; not on an archived brand), `add_features`, `update_product` (name, claims, notes; rename, describe, remove or reorder features, refusing to remove one a VO or b-roll shot is about); Library: `update_hooks` and `update_ctas` (wording with its length re-estimated, caption, hook type, filming notes, notes, tags, product, archive or restore; not a shoot's own items), `add_format` and `update_format` (name, description, class, beats with guidance, example, how each is shown and suggested b-roll, target length, source, brand, archive or restore; written out in full as the format editor does, `shared/utils/formatBeats.ts`, and a standalone format's hook and cta are never over b-roll). A partner brand's linked items can't be changed through any of them; account (the team only, as in Settings): `update_workspace` (profile, voice, channel slots, script rules, speech pace, planning defaults, general product shots), `add_hook_types`, `update_hook_type`, `list_treatments` (read only: the shared set; `update_shoot` switches them per shoot), `list_channels`, `add_channel` and `update_channel` (slot values, who films for it by name or invite, in use). Inviting people, roles, billing, partnerships and the Dropbox and Klip connections are never connector tools; chat: `read_chat`, `post_to_chat`, `share_to_chat` (a card for a hook, CTA, VO, format, brand, product or shoot).
- **Text videos:** `get_text_videos` (the Library's text video formats with their shots, suggested text and songs, text not in a format yet, and the music library); the team only: `add_text` (for a `format`, into the Library tagged `ai-draft`, or with `shoot` onto a draft shoot too, with its format), `update_text` (also gives text with no format one), `add_text_format` (with suggested `texts`), `update_text_format` (shots, songs by title, archive or restore), `search_music` (Openverse, CC0 and public domain only) and `import_music` (into Dropbox `_music/`; Dropbox must be connected). `update_shoot` takes `add_text_formats`, `remove_text_formats`, `add_texts` (Library T## codes; a text's format goes on with it; hooks can't be text any more), `remove_texts` and `text_channels`; `get_shoot` shows `text_videos`; the batch tools take medium `text` (TB01…). New text and formats post an `ai_drafts` note to the chat.
- **Links:** everything the connector returns carries its own `link` into Kreate: `/library?tab=hooks|ctas|formats&open=<id>`, `/shoots/<code>?tab=vos&vo=<id>` (opens the VO in the editor), `/brands/<id>?product=<id>` (opens the product), `/brands/<id>`, `/shoots/<code>`. Links in chat messages are clickable (Kreate's own open in place).
- **Voice** (Settings → Scripts): the org's **preamble** is its own wording (`settings.ai_preamble`) or, when that's empty, the recommended one written from its **profile** (`settings.org_profile`: what it does, what the ads sell, who films them, who they're for, how they should sound, spelling). The profile is asked for when the org is started (`create_org(p_name, p_slug, p_profile)`). The connector hands this over with the channel slots and script rules, so the AI writes in the org's voice.
- **Klip** keeps its own AI on the desktop (treatment text, captions), which isn't affected.

**As built (first version):**
- **Endpoint:** `/mcp` (MCP, stateless, both the 2026-07-28 protocol and 2025-era clients, via `@modelcontextprotocol/server`). Unsigned requests get `401` with `resource_metadata` → `/.well-known/oauth-protected-resource/mcp` (also at the root), which names Supabase Auth (`<supabase>/auth/v1`) as the authorization server.
- **Sign-in:** Supabase's OAuth 2.1 server (Dashboard → Authentication → OAuth Server: on, authorization path `/oauth/consent`, dynamic client registration on). Only tokens issued through it (they carry `client_id`) are accepted; requests run as the person, under the database's rules.
- **Consent:** `/oauth/consent` shows the app, the organisation it will work in (pick another to switch to it) and what it can do; Approve or Cancel.
- **Tools:** `get_workspace` (voice, profile, channel slots, script rules, hook types, formats), `list_brands` (products, claims, features), `get_library` (hooks, CTAs or formats), `list_shoots`, `get_shoot` (the shot list with scripts), `add_hooks` and `add_ctas` (into the Library, tagged `ai-draft`, with hook types matched by name). Only while the organisation's subscription is live.
- **Connect your AI** (in Your account, `/account?tab=ai`; opening an organisation without an AI app connected shows a toast pointing here, until it's closed; `/settings?tab=ai` redirects there): the connector's address, the steps, and the AI apps the person has connected, each with Disconnect.
- Not yet: writing VOs, and limiting it to Pro and Studio (tiers aren't built).

---

## 12. Dropbox uploads

Goal: clips go straight from the shoot into the right Dropbox folders (§10d), so nobody sorts footage by hand.

- **One connection for the team**, to a personal Dropbox for now. A Dropbox app (App Console: scoped access, Full Dropbox, `files.metadata.*` and `files.content.*` scopes) with `DROPBOX_APP_KEY` / `DROPBOX_APP_SECRET` in the env and redirect URIs `<origin>/api/dropbox/callback` (production and `http://localhost:3000`).
- **Settings → Dropbox** (admins): **Connect Dropbox** signs in on Dropbox (`token_access_type=offline`) and comes back connected; **Choose folder** browses the Dropbox to pick the root folder everything goes under (default `/UGC`); **Disconnect** revokes and forgets it.
- **`dropbox_connection`** (one per org): account id / name / email, `root`, and the refresh token **encrypted by the server** (AES-GCM, key derived from `DROPBOX_APP_SECRET`), so reading the row gives nobody Dropbox access. Readable by the org's members; written by its admins.
- **Server routes** (`/api/dropbox/…`): `connect`, `callback`, `status`, `folders` (admins), `disconnect` (admins), and `token`, which hands a signed-in member's phone a short-lived access token (about 4 hours). The refresh token never leaves the server.
- **Uploads go from the phone straight to Dropbox** (not through Vercel), into `<root>/<path>` (§10d), in 8 MB pieces through an upload session (one request for small files), each piece retried on dropped connections, rate limits and server errors; an expired token is renewed. Hooks, VOs and CTAs overwrite (re-added clips replace the file); b-roll is added with autorename, never overwriting. Dropbox creates missing folders on upload.
- Clips upload from the checklist as they're saved (§10a). Until Dropbox is connected, nothing uploads (clips wait on the phone) and the shoot can't end.
- **The shoot's whole tree is built in Dropbox** (`/api/dropbox/tree`): every clip folder under `raw/` and `edited/`, `renders/`, and the current `shootsheet.json` (overwritten each time so it matches the plan). It runs when a shoot is marked as planned, before a phone's first upload for a shoot each session, and from **Export → Create folders in Dropbox**. Folders are created with autorename off, so ones that already exist are left exactly as they are and only missing ones are added; safe to run again and again. Not for drafts, whose codes can still change. The skeleton zip still works without Dropbox.

---

## 12b. Editing, going Live and the manifest

Once a shoot is **filmed**, its General tab shows **Filmed? Send it for editing**.

- **Send for editing** (confirmed) writes the plan's manifest (a new version, no clips) to `manifest.json` and sets the shoot to `editing`. It's what **Klip** works from: the plan, the treatments that are on and can be drawn (combinations with their parts), and `plan_hash`, a hash of the takes (spot and role) and those treatments, which doesn't change as the shoot is filmed. **Back to filmed** undoes it.
- **Klip** (docs/contract.md) finds each take from the plan, edits it into building blocks in the same place in `edited/` (the `clip` and its `captions`, plus a `cutout` or `captions-retro` where a treatment needs them) and writes text some treatments need (a `search_query`, `placed_text`). What a treatment needs follows from its component, over the takes its placement covers (hook, CTA, or every take; a standalone VO's hook and CTA beats count as a hook and a CTA). It indexes everything in `edited/_klip.json`, with each take's length and anything a person should look at. Klip knows nothing about recipes.
- **Check edits** (runs in the browser, talking to Dropbox directly): reads Klip's index and checks it's for this plan (`plan_hash`, the one in the manifest Klip was given) and a contract version Kreate knows; that every filmed take was edited, with its clip and captions in `edited/`; that every treatment that's on has its ingredients on every take it covers; that every raw clip is accounted for (edited, still waiting, or set aside by Klip as a duplicate or at no spot; a file at no spot that's filed under a take skipped on the checklist, same channel, person and code, is only a warning naming the take, Joe 2026-12-26); and that no clips are still on phones. Lengths come from the index; Kreate never reads `edited/` media. What Klip flags for a look shows as a warning and never blocks. Any problem blocks going Live, unless someone goes Live anyway (whatever's missing is left out and the problems are noted in the manifest).
- **Go Live** writes the full **manifest** and every recipe (`recipes.json`), and sets the shoot to `edited`, shown as **Live**. The treatments are the ones Klip was given, even if the Library changed since. From here the recipes are fixed: batches reference them by ID. **Back to editing** (the shoot's menu, owner or team) takes a Live shoot back to `editing`, only once it has no batches (reset them first; the database enforces it); going Live again rebuilds the manifest (a new version) and `recipes.json`.
- **The manifest** (`manifest.json` in the shoot folder, and a copy in `shoot_manifests` with a version number) indexes every clip once, so batching never re-reads Dropbox: the plan, and for every take its kind, channel, person, code, beat and wording (VOs), how it's shown, format, CTA mode, hook type, the script read, its role, its `edited/` and `raw/` file, its `blocks` (captions and what the treatments need) and `text`, and its length; for every b-roll clip its channel, beat folder (or `general`), feature folder and the shot it was filmed for. Before that, `manifest.json` holds just the plan. Every manifest carries `plan_hash`.

### Recipes and batches

Once a shoot is Live its details lock (nothing in the plan's tabs can change), the summary's calculator becomes a **usage bar** (one colour per batch, adding up to the share of the recipes used so far, with "% used") and a **Batches** tab opens first. It works from the Live manifest (no Dropbox reads; it only writes the results).

**A valid recipe** (`shared/utils/recipes.ts`):

- Exactly **Hook → VO → CTA**: one hook (on camera, its own sync audio), one VO (every beat filmed on camera; the untreated version shows the speaker, and treatments such as Over b-roll, greenscreen and picture-in-picture put b-roll under it; the VO is the spine and sets the body's length) and one CTA (on camera, sync). Any CTA follows any VO.
- **One person and one channel throughout**: the person's hook, VO and CTA filmed for that channel (people only film for channels they're linked to). Never across people or channels; never across shoots.
- **Linked VOs**: a VO linked to hooks and/or CTAs (`hooks` / `ctas` on its items in the plan and its clips in the manifest, as codes; null = any) only goes with those. The calculator counts it the same way and warns when none of its links are on the shoot.
- **Mixed VOs**: a VO on a channel several people are on is read by each of them; on a channel where two or more of them recorded every beat, up to `vo_variations` mixes are made, each taking every beat from one of them but never all from one person (picked in a fixed order). A mixed recipe's hook and CTA come from anyone on that channel; `person` lists everyone in it (`joe+sam`), `mixed` is true, and each beat, the hook and the CTA say whose they are. Solo recipes are made as well.
- **Wording mixes**: a VO whose beats have alternate wordings makes up to `wording_variations` extra versions per person, each a different combination of wordings (never all first wordings: that's the base version). Their IDs add the wordings after the VO code (`…_V02.1.2.1_…`); the base version's ID doesn't change. A hook or CTA with other wordings does the same with each VO's first wordings: up to `wording_variations` extra versions per hook and CTA pairing, each another combination of their wordings, named in the ID (`…_H01-2_V01_C01-3_…`) and carried as `hook.option` / `cta.option` (recipes.json 4). They're scored as the one hook or CTA. The calculator counts each wording as a take to film and its mixes as recipes.
- **Beat sections** (recipes.json 8, contract §7c): a beat with further sections is an entry per section in `vo.beats`, in order, each with its `part`, its own take and its own b-roll from the beat's clips (none repeated). A version needs every section of every beat edited. recipes.json is written as version 8 only when a recipe has sections, so older Klips keep rendering other shoots.
- **Standalone VOs**: the VO is the whole video. Its `hook` beat is the recipe's hook and its `cta` beat its CTA, both always their own take on camera (from manifest 16 no treatment lays them over b-roll); it's never paired with Library hooks or CTAs. IDs: `S001_topdognix_joe_V05_<hash>` (plus wordings). Each hook wording counts as its own hook in a batch.
- **How beats are shown**: untreated, every filmed VO beat is face to camera, with no b-roll; the Over b-roll treatment lays every VO beat over b-roll, covered as below (older manifests: beats the format put over b-roll too).
- **One b-roll selection**: each hook + VO + CTA gets one b-roll selection (b-roll variations are gone (Joe, 2026-12-16; migration `20270102000000` drops `shoots.broll_variations`): they added little variety and had people adding one clip to several slots (S009)); a manifest's `broll_variations` is ignored, so an older Live shoot's extra selections are no longer made (the first keeps its ID).
- **B-roll under the VOs** (manifest 20): each beat (section) plays its own shots in the order written, one clip each on the channel (the first, in the recipe's fixed order, the video hasn't played), as many as fit at Klip's shortest hold (0.8 s each, so a 3 s beat takes 3); Klip cuts them to fit. Nothing comes from other VOs or beats, hooks and a VO CTA have none (the speaker), and the speaker shows where a beat's shots run out (the manifest 18 rules). **From manifest 21 a beat keeps every shot it has** (Joe, 2027-01-01, after S016 lost V03's and V05's b-roll to one missing shot): never the speaker throughout because its shots cover under half of it, and when they end within 1.5 s of its end the speaker starts 1.5 s before the end and Klip cuts them down to fit, instead of the last being dropped. Live shoots before 21 keep their recipes.
- **Older shoots' b-roll per beat**: covered by that channel's clips filed under the beat (beats are filed by name across formats): its generic clips plus any filed for the feature the VO is about (`b-roll/<beat>/<feature>/`; other features' b-roll is never used), added clip by clip in a fixed order until their combined length covers the beat's recording; before manifest 18, **general product shots** and then the channel's other b-roll top a beat up when its own clips run short; **from manifest 18 a beat only ever plays its own clips** (Joe, 2026-12-02), and the speaker shows where they run out. Never looped or slowed. **A clip never plays twice in a video** (Joe, 2026-11-30): only clips the video hasn't played go in (the beat's own, then product shots, then the channel's other b-roll, such as clips filmed for its other beats). Where they run out, **the speaker shows full frame** for the rest of the part (the beat's take, untreated: no cut-out or corner box), from `speaker_from` seconds in; where they'd cover less than half of a part, it's the speaker throughout and its clips stay unused; a shortfall under 0.5s is held on the last clip's last frame instead (recipes.json 5). From manifest 18 a part **never holds its last frame** (Joe, 2026-12-02): any shortfall goes to the speaker; and the speaker never shows for under 1.5s at the end of a part (Joe, 2026-12-02, after split-second flashes before the CTA in S006): the part's last clips are dropped, and stay free for later in the video, until it has 1.5s; if that leaves under 0.8s of b-roll, it's the speaker throughout. Klip's renderer applies the same rule as a safety net for older recipes. **Greenscreen and picture-in-picture** (on the VO only) play b-roll under every VO beat, face beats too, so their versions get b-roll for each beat, picked across the VO the same way, falling back to the speaker the same way; a version with no b-roll at all is left out (it would be the untreated one). Until filming ends, the calculator warns where a VO's b-roll would run short: each over-b-roll beat's script length (at the speech pace) beyond its own shots, against the general product shots, at about 1.8s a clip, and, with greenscreen or picture-in-picture on, all of a VO's beats against all the channel's b-roll (`brollShortfalls`). The Batches tab warns when videos in the next batch run out of b-roll (the speaker shows there), or clips are in more than one video; the batch picker spreads clips across a batch (each clip two videos share counts toward how alike they are, then fewest reused clips). A **VO CTA** is covered the same way, product shots first.
  - **One piece of footage once a video** (Joe, 2026-12-16, after S009): b-roll is known by its footage, not its file (`footageKey`: the camera's name, without Dropbox's " (1)", a library prefix or a beat-folder prefix), so the same video added to several clip slots, or re-exported a few bytes apart, never plays twice in a video, in talking and text videos alike. The checklist refuses the same footage twice in one shot on one channel (`sameFootage`: the camera's name and about the size, or exactly the size and the same Dropbox content hash, reading the file only when a size matches), and offers the clip already uploaded for another shot as before.
- **Treated versions** keep the untreated version's takes: Klip's renderer composes the treatment from their blocks. One is made only when every take the treatment covers has its ingredients. Every take in `recipes.json` (version 3) carries its `blocks` and `klip_text`. B-roll selection is all Kreate's: exact picks per beat, deterministic.
- Every clip must be in the manifest with a length. The stitcher trims (evenly, proportionally, head and tail; ~1.2 s minimum) and offsets the per-clip captions; hook, VO and CTA clips are never trimmed.
- **Recipe IDs are deterministic**: `S001_topdognix_joe_H01_V02_C01_<hash of the b-roll picks>`, or for a mixed VO `S001_topdognix_mix_joe-H01_V02-joe.sam.joe_sam-C01_<hash>` (whose hook, whose beat in order, whose CTA). The same inputs give the same ID, which is also the render's file name.

**Batches** (a batch is what gets rendered and submitted to the brand; `shared/utils/batchLoop.ts`):

- **The loop**: each batch goes **Batched** → **Rendering** (Klip) → **Submitted** (to the brand) → **Measured**. The next batch can only be made once every batch before it is measured, so each learns from the last.
- **Size** = the shoot's batch size (default 5%) × all valid recipes, at least one. It's set in Setup and, for the next batch, in the Batches tab (the same setting; it shows how many recipes that is).
- **Never batch a recipe ID twice** (`shoot_shortlists.entry_ids`): no recipe is in more than one batch.
- **Measuring** scores every element the batch used (`batch_scores`): its treatments, hooks, formats, hook types, VOs, CTAs and people (b-roll isn't scored; a standalone VO's hook and CTA are scored with the VO), each **Winner**, **Mid** or **Loser**, by Motion's benchmark definitions, judged on the ads that used it once they've had time to spend:
  - **Winner**: at least one ad with it spent 10× the account's median ad, and at least $500;
  - **Mid**: its ads kept spending for 28+ days, but none became a winner;
  - **Loser**: its ads got little or no spend.
  A batch is marked measured once every element is scored.
- **Undo and reset** (owner or team): **Undo** on the latest batch deletes it and its scores (`undo_batch`), so its recipes can be batched again and the next batch reuses its code. Only the latest, since each batch was picked from the scores before it. **Reset all batches** deletes every batch and score (`reset_batches`), starting again from B01. Either way their `batches/Bxx.json` and `.csv` and `renders/Bxx/` (with anything rendered) go to Dropbox's deleted files; elements dropped or kept by hand stay as they are.
- **Drop** (only measured batches' scores count): an element with 2+ losers and no wins is dropped automatically, and any element can be dropped or kept by hand in the **Elements** panel (`shoot_element_overrides`). Recipes with a dropped element are left out.
- **Spread** (Best in Show): after the treatment mix (and any winners preferred), the VO counts most (Joe, 2026-12-17): no VO comes back until every VO has been in. Then every hook + VO pair goes in before any comes back (as another CTA, treatment or b-roll version), and a batch fills to its size (no longer one recipe per pair, 2026-11-27). Above even that, every pick is a version whose treatment its channel has had least, so each channel's batch is an even mix of its treatments (untreated face to camera counts as one; Joe 2026-12-01, after client feedback on S008 B01: one channel was mostly talking, another mostly b-roll). The search bar and unusual text placement are companions: they go into a batch only combined with another treatment (on the VO or CTA), never on their own; on its own a companion plays over the Face to camera version, so it is the combination Search bar + Face to camera (same slug and recipe IDs as before, scored through both parts), batched like any other. Then each pick is the most different video, sharing the fewest parts (hook, VO, CTA, treatment, person, format, hook type, any b-roll) with its closest match already in the batch, then the fewest across the batch; after that the recipe whose person, then format, then hook type has been used least so far; then recipes with the most winning elements (treatments, hooks and formats counting double); CTAs and b-roll only break the remaining ties. A mixed VO is its own VO here, and mixed recipes count as one more "person". There's no exploit / explore split (removed 2026-11-25).
- **Size**: a batch takes the batch size's share of the recipes (at least one), however few hook + VO pairs there are.
- **Channels** (2026-11-28): each channel gets the share of the batch that its recipes are of all the shoot's recipes, rounded so the shares add up to the size; a channel with too few recipes left gives the rest to the others. The spread above happens within those shares.
- **Files**: `recipes.json` (every valid recipe, written when the shoot goes Live), `batches/B01.json` (the recipe IDs grouped by channel, in pick order within each, with the manifest version; plus `B01.csv` for people, in the same order) and an empty `renders/B01/<channel>/` for each channel in the batch. Klip's renderer renders each recipe to `renders/B01/<channel>/<recipe id>.mp4` from `edited/` and writes `renders/B01/report.json`.

### Treatments

A treatment is a way a finished recipe is presented: a layout (Over b-roll: every VO beat over b-roll; the untreated version is face to camera), an on-screen layer (search bar, retro look, unusual text placement) or footage Klip prepares (greenscreen, picture-in-picture). Each tool does only its own part:

- **Kreate (the Library and the rules).** The treatments are one set for every account, shown read only in the Library's **Treatments** tab: each has a name, its kind, where it goes (hook, whole video or CTA), what it needs, its component and settings and a source link. Each shoot can switch any off. Built in and always on: **Face to camera**. A shoot being edited with Over b-roll in Klip's manifest leaves it out when it goes Live. The plan lists the treatments that are on (`treatments`), and the recipe builder applies them:
  - every recipe also gets **one version per treatment that applies** to it, alongside the untreated one (one treatment or combination per version, so they add rather than multiply). A combination's version carries its parts, each with its own spec. Each version is its own recipe: its ID is the untreated one's plus the treatment's slug (`…_<hash>_search-bar`), and `recipe.treatment` says which (null = untreated). Untreated IDs don't change;
  - a **layout** treatment re-lays the VO's beats (and a standalone VO's own hook and CTA; Library hooks and CTAs keep their own mode) and is covered again with b-roll. It's skipped where it changes nothing; where its b-roll runs out the speaker shows instead;
  - any other treatment applies when the recipe has what it needs: **text** (always: Klip writes it), the **speaker's video** (every take is filmed; an audio-only take doesn't qualify), the shoot's **offer** (`{{offer}}` filled in); **old footage** isn't tracked yet, so those don't apply;
  - Best in Show spreads picks across treatments too, and never puts two versions of the same hook + VO in one batch;
  - the calculator counts every treated version, and the shoot's **General** tab has a collapsible **Treatments** card ("N of M applied") listing every treatment with a switch for this shoot (until it goes to editing), how many recipes each adds, or why it doesn't apply (for a combination, which part), or that it's off for this shoot.
- **Klip (makes the content).** For every take a treatment covers, it makes the treatment's ingredients (docs/contract.md §5): its AI writes the text (a search query, the hook as placed text) from the treatment's description and the take's script, and it makes any blocks (a cut-out of the speaker, retro captions). It never decides which treatments apply to which recipes.
- **Klip's renderer (composes them).** A treated recipe carries its treatment (component and settings) and its takes' blocks and text; the renderer composes exactly that, with no rules of its own.

### Text Thread format (F21)

Motion's pet data gives **Text message** the highest spend use ratio of any format (12.0; few ads, heavily scaled); its format library calls it an "SMS/chat-style mockup" for "a friend recommending a product, or a 'did you see this?' style referral". It's mostly not footage: a phone screen with messages arriving. So it's a **standalone format**.

- **Two more ways a beat is shown** (`formats.beat_display`), beside `face` and `broll`:
  - `screen`: the beat's text is a message bubble on a phone screen. It **isn't filmed**: no take, nothing to film in the checklist (shown there marked "On screen: not filmed"), no b-roll, no file in the plan. In the manifest it's a clip with no file (`file` ''), its text in `script` and its length its reading time (words ÷ speech pace, plus a second for the typing dots).
  - `voice_note`: a voice-note bubble on that screen, playing the take's sound. Filmed like any VO beat (length-checked against its script), no b-roll.
- **F21 Text Thread:** `hook` (screen) → `messages` (screen, one text per line) → `voice note` (voice_note: the other person) → `reply` (voice_note: you) → `cta` (screen: the link). About 8–12 seconds. Two voice notes, so a **cast mix** is two people's voices in one thread.
- **Writing it:** the writer types every message in the VO editor, beat by beat; alternates and hook types work as usual (the first message is the hook).
- **Recipes:** a standalone VO's hook and CTA can be screen beats (`hook.text`, `cta.text`, `cta.mode` "screen"; no file). Cast mixes only vary filmed beats (a message reads the same whoever wrote it). Layout treatments leave screen and voice-note beats alone, so they skip a text thread; overlays that need nothing (Retro look) still apply; greenscreen and picture-in-picture don't (no face or b-roll beat to show the speaker).
- **Showdog:** a chat-screen component draws the bubbles (with typing dots between), plays each voice note's sound in a waveform bubble, and ends on the CTA message.

### Text videos

Videos with **no talent and no voiceover**: lines of on-screen text over an ordered list of shots, with music (docs/contract.md §7b; Klip 8 renders them).

- **Everything lives in the format** (Joe, 2026-12-09, replacing separate Text and Music tabs and hooks as text). **Library → Text videos** has one tab, **Formats** (`text_formats`, TF##). Each format holds:
  - its **shots** in order, each a clip or a still (a still never moves), with an optional share of the video;
  - the **text** suggested for it (`text_templates`, T##, `text_format_id`): lines in order, each with an optional role (hook, body, cta), words to emphasise and a hold in seconds (otherwise Klip times it from reading speed); slots fill as in scripts. A text belongs to one format and plays only over it. **Copy to another format** makes a new text (its own code) for the same words over other footage;
  - its **songs** (`text_format_tracks`) from the music library (`music_tracks`), opened from the format's editor (**Upload or find songs**): team uploads with licence proof, or CC0 / public domain tracks found in Openverse and imported into Dropbox `_music/` (`server/utils/music.ts`). Only those licences go in paid ads without credit. A song uploaded or imported there goes on the format.
  - Text from before has no format: the Formats tab lists it to move into one (or archive). The migration put each used text under the format it was used with most, with a copy (next T## code) in each other format it was used with.
- **On a shoot** (Text videos → Formats), while it's a draft, like scripting a structured format: add formats, then for each pick its text from the format's suggestions (or **Add all**), or **Write text** (it's suggested for the format in the Library too). A text's wording can be changed for this shoot only, and a text can be for one channel. Each format's songs can be switched off for the shoot (`shoot_text_formats.skipped_track_ids`); the rest rotate. A format's shots become b-roll shots (`broll_shots.text_format_id`, `position`, `still`), **filmed on every channel** into `b-roll/_text/<format>/<position>`; stills are photos on the checklist. They're planned in the format's card (Joe, 2026-12-11: the B-roll tab is structured videos' only): describe each, mark whether the product is in it, and tick library clips for a clip shot. Planning waits for text and at least one song for each format. Taking a format off takes its text and shots.
  - Shoots planned before 2026-12-09 keep their text as it was: it has no format (`shoot_texts.text_format_id` null) and plays over every format on the shoot, including hooks used as text (scored as that hook). On a draft, such text is listed apart, to put under one format or take off. Hooks can no longer be added as text.
- **Recipes** (manifest 19, `recipes.json` 7): one per channel × format × each of its texts (one version; never the same footage twice in a video), with one of the format's songs in turn, skipping songs shorter than the text. `kind: "text"`, in the same `recipes.json`. The plan's text carries its `format` code (absent on text from before, so older plans keep their hash).
- **Batches** (Batches tab → Text videos): their own TB01… batches (`batches/TB##.json`), scored apart from structured and static batches on text, format, song and hook. A hook's scores and drops count in both. Text batches stay off until the shoot's `_klip.json` is Klip 8 or later.

## 13. Build phases and acceptance criteria

**Phase 0 — Foundation** ✔
- Nuxt + Nuxt UI app, Supabase connected, Google sign-in, allowlist enforced, admin seeded, RLS on all tables.
- ✅ A non-allowlisted Google account cannot see any data.

**Phase 1 — Reference data** ✔
- Settings: people (linked users, channels), channels, allowlist, defaults. Brands: brands with Trybe deal, CSV import, filters, products with slot values, brand → channel assignment.
- ✅ Can create a brand, a product with custom slots, and assign channels.

**Phase 2 — Library** ✔
- CRUD for formats & VOs, hooks, CTAs, hook types; slot highlighting; live preview; archive; usage counts; duplicate; seeded starter library.
- ✅ Preview flags unfilled slots.

**Phase 3 — Shoot planner** ✔
- General, then Structured videos (Formats / Hooks / VOs / CTAs / B-roll), Text videos and Statics tabs under a summary panel, VOs written in the shoot, shared shot list, auto codes, inline overrides, status flow including back to draft, start/end/resume.
- ✅ Editing a template after a shoot is planned does not change that shoot's scripts.

**Phase 4 — Calculator** ✔
- Live panel per §9, including linked-people mixing, time estimates, runway, charts and warnings.
- ✅ The §9 test case produces 40,500 recipes / 6,075 submissions.

**Phase 5 — Checklist and exports** ✔
- Checklist (mobile, live ticks, filters, per-clip b-roll), CSV, `shootsheet.json`, folder skeleton zip.
- ✅ Unzipping the skeleton gives the folder of every clip in `shootsheet.json`, under both `raw/` and `edited/`, plus the shoot's `renders/`.

**Phase 6 — AI drafting** ✔, then removed: Kreate relies on people's own AI through the connector (§11).

**Phase 7 — Dropbox uploads** per §12, once the open questions are answered.

---

## 14. Conventions

- TypeScript throughout; Supabase types in `shared/types/database.types.ts`.
- Database changes as SQL migrations in the repo (`supabase/migrations`).
- Pure, unit-tested modules in `shared/utils/` (Vitest, `tests/`), shared by the UI and server routes:
  - `calculator.ts` — recipes, submissions, time, runway
  - `slots.ts` — slot rendering, VO length estimate
  - `shootsheet.ts` — shot list grouping, folders, CSV, `shootsheet.json`, skeleton
  - `brandImport.ts` — Scrybe CSV parsing and import planning
- No hard deletes on library or shoot data; archive instead. (Removing items from a draft shoot is allowed.)

## 15. Out of scope (later projects)

- Local worker (Windows now, VPS later): ingest, auto-tagging, conformance checks, caption alignment, recipe generation, selection, rendering.
- Submission queue and form-filling Chrome extension (linked to Dropbox).
- Performance tracking per template / hook type once brand data is known.
- Interactive checklist ideas beyond ticking (parked).
