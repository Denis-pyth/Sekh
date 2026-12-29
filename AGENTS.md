# AGENTS.md — Development Guide for AI Agents & Contributors

## Project Overview
**SEKH** (*"Your work. Documented."*) is a local-first personal work journal, standup copilot, and career evidence platform designed for working professionals across engineering, product, design, consulting, operations, and business. It turns messy daily notes or voice memos into structured standups, actionable reminders, a searchable proof-of-work journal, and evidence-grounded performance reports.

- **Repository Path:** `C:\Users\Admin\Desktop\Sous`
- **GitHub Origin:** `https://github.com/Denis-pyth/Sekh.git` *(local remote may still point to legacy `Sous-app.git` which redirects on GitHub)*
- **Live Production URLs:**
  - Frontend (Vercel): `https://sekh.app` *(SPA rewrites via `vercel.json`, `VITE_API_URL=https://api.sekh.app`)*
  - Backend + Postgres (Heroku Basic dyno + ACM SSL): `https://api.sekh.app` *(started via `Procfile` + `heroku-postbuild`)*
  - Email Subdomain (Resend magic links): `mail.sekh.app`
  - Public Legal Pages: `https://sekh.app/privacy` · `https://sekh.app/terms`
  - Founder / Privacy Contact: `usesekh.app@gmail.com` *(upgrade to `@sekh.app` alias once Google Workspace Business Plus is claimed)*
- **Primary Tech Stack:**
  - Frontend: React 18 + TypeScript + Vite 7 + Tailwind CSS v4 (`@tailwindcss/vite`) + TanStack Query v5 + React Router v7 + Lucide Icons
  - Backend: Express 4 + TypeScript + Drizzle ORM + PostgreSQL (`pg`) + Zod + `express-rate-limit`
  - Auth: Auth.js (`@auth/express`, `@auth/drizzle-adapter`) — **Google OAuth**, **GitHub OAuth**, **Resend** passwordless email magic links
  - AI Engine: Strategy Pattern (`server/src/services/ai/`) — default **Google Gemini** (`gemini-3.5-flash-lite` with retry/fallback to `gemini-3.5-flash`, strict JSON `responseSchema`); switchable to OpenAI, Groq, DeepSeek, OpenRouter
  - Multi-Tenant OAuth Integrations (all live & verified `true` on `https://api.sekh.app/api/integrations/status`): **Slack**, **Notion**, **Jira Cloud** (Atlassian 3LO + refresh rotation), **Google Calendar** (`calendar.events`)

---

## Architectural & UX Guardrails (DO NOT REGRESS)

1. **Local-First & Offline-Resilient:**
   - Never lose user input. Drafts auto-save locally (`src/hooks/useAutosaveDraft.ts`).
   - Guests use `localStorage` strictly without hitting authenticated CRUD endpoints; signing in migrates local entries/reminders into PostgreSQL with deduplication (`src/lib/guestSync.ts`).
   - Keep `LOCAL_COUNTS_EVENT` dispatched whenever local Journal/Reminders change so sidebar counts stay live.

2. **SEKH v2.1 Design System (`src/index.css`, `.stitch/DESIGN.md`):**
   - Light (Warm Ivory): `#FAFAF7` canvas, `#F3F4F0` sidebar, `#FFFFFF` surface, `#E3E6E1` hairlines, `#14583D` Forest Green accent.
   - Dark (Matte Charcoal): `#111312` canvas, `#0B0D0C` sidebar, `#161918` surface, `#222624` hairlines, `#76C893` Sage Green accent.
   - **Never** render `#76C893` text/icons on light surfaces. No green-tinted dark card mud, no gradient hero boxes, no pill-badge spam.
   - Typography: `Plus Jakarta Sans` + tabular numerals (`.sekh-tabular`).
   - Keep Home (`/`) **public and unauthenticated** (required for Google OAuth verification). Use the dismissible welcome modal (`GuestSignInNudge.tsx`) rather than redirecting `/` to `/auth`.

3. **Instant-Paint Auth & Calm Error Handling:**
   - Auth UI (`Auth.tsx`, `GuestSignInNudge.tsx`) renders Google, GitHub, and Email **immediately** with zero `/api/auth-meta/providers` loading spinner.
   - All errors use calm, minimal, dismissible **`InlineNotice`** (`src/components/InlineNotice.tsx`) + **`toFriendlyError`** (`src/lib/friendlyError.ts`) — **no** loud glaring red slabs and **no** raw developer messages (`Failed to fetch`, `Cannot reach backend`, `HTTP 502`, etc.).

4. **Security & Compliance:**
   - OAuth access/refresh tokens encrypted at rest with **AES-256-GCM** (`server/src/utils/tokenCrypto.ts`, `enc:v1:...`).
   - OAuth CSRF `state` signed with **HMAC-SHA256** + `crypto.timingSafeEqual` + 15-min TTL (`server/src/utils/oauthState.ts`).
   - Production returns `401` on `/api/work-logs`, `/api/reminders`, and `/api/integrations/*/push` without a valid Auth.js session. Zero OAuth secrets in the browser.
   - AI rate limits (`server/src/middleware/aiRateLimit.ts`): Guest `3/24h` per IP per bucket (`transcribe`, `capture`, `report` → `429` prompting free sign-in); Signed-in `30/hour`. Currently **in-memory** — replace with Postgres counters in Phase 6 (Billing).
   - **Google OAuth Compliance:** Only uses `openid email profile` (non-sensitive) + `https://www.googleapis.com/auth/calendar.events` (**sensitive, NOT restricted — NO CASA audit needed**). Never add Gmail/Drive restricted scopes without explicit founder approval. Never train AI/ML models on Google user data.
   - **Exports stay 100% client-side** (`src/lib/exportDocument.ts`): vector PDF (hidden print iframe), HTML-based Word `.doc` (UTF-8 BOM + Word XML namespaces), Markdown `.md`, and JSON backup/import.

---

## Folder Structure
```text
Sous/
├── public/                         # SEKH favicons, SVG marks, app icons
├── src/
│   ├── components/                 # Layout, ModalDialog, InlineNotice, DateRangePicker,
│   │                               # MarkdownDocument, QuickVoiceSheet, GuestSignInNudge,
│   │                               # ReminderItem/List/AddReminderBar/FilterTabs, SekhLogo
│   ├── features/
│   │   ├── capture/                # hooks: useCaptureMutation, useVoiceDictation,
│   │   │                           #        useIntegrationDispatch
│   │   │                           # components: BraindumpEditor, StandupResultCard,
│   │   │                           #             ExtractedTodoList
│   │   └── journal/                # useWorkJournal, types
│   ├── hooks/                      # useAuth (AuthProvider), useAutosaveDraft, useTheme
│   ├── lib/                        # calendarDate, exportDocument, friendlyError, guestSync
│   ├── pages/                      # HomeOverview, Capture, Home (Journal), Reports,
│   │                               # Reminders, Settings, Auth, Privacy, Terms
│   ├── types/                      # Shared API contract re-exports & Reminder types
│   ├── App.tsx                     # Routes (public /auth, /privacy, /terms + shell routes)
│   └── index.css                   # SEKH v2.1 tokens, Tailwind v4 theme, dialog/popover CSS
├── server/
│   ├── src/
│   │   ├── contracts/index.ts      # Shared Client/Server TypeScript contracts
│   │   ├── db/                     # Drizzle client & PostgreSQL schema (7 tables)
│   │   ├── middleware/             # aiRateLimit, userContext
│   │   ├── routes/                 # workLogs, reminders, slackOAuth, notionOAuth,
│   │   │                           # jiraOAuth, googleCalendarOAuth
│   │   ├── services/
│   │   │   ├── ai/                 # gemini.ts, openaiCompatible.ts, types.ts
│   │   │   └── integrations/       # slack.ts, notion.ts, jira.ts, googleCalendar.ts
│   │   ├── utils/                  # tokenCrypto.ts (AES-256-GCM), oauthState.ts (HMAC)
│   │   ├── auth.ts                 # Auth.js config (Google, GitHub, Resend)
│   │   └── index.ts                # Express API entry point
│   ├── drizzle.config.ts
│   └── .env.example
├── docs/conversation/              # session-history.md & raw transcripts
├── Procfile                        # `web: cd server && npm start`
├── vercel.json                     # SPA fallback rewrites
├── AGENTS.md                       # Context, guardrails & live roadmap (keep updated)
└── README.md                       # Public documentation
```

---

## Common Commands
- `npm run dev`: Frontend Vite dev server (`http://localhost:5173`)
- `npx tsc --noEmit`: Frontend TypeScript check
- `npm run build`: Frontend production bundle
- `cd server && npm run dev`: Backend Express API (`http://localhost:5000`)
- `cd server && npm run build`: Backend TypeScript compile
- `cd server && npm run db:push`: Push Drizzle schema to PostgreSQL

---

## AI Agent Collaboration Rules (MANDATORY)

1. **Act as a Senior Engineer, Product Manager & Designer — Never a Yes-Man:**
   - Challenge scope creep, premature scaling, weak UX patterns, and security/legal gaps honestly.
   - Explain trade-offs clearly (speed to launch vs. long-term scale) and recommend the sharpest decision.
2. **Communication Style:**
   - Keep replies **concise and direct** — the founder explicitly dislikes verbose walls of text.
3. **Stay Anchored to the Core Product Loop & Phase Plan:**
   - Core loop: **Raw Braindump (Voice or Text) → Crisp Standup → Proof-of-Work Journal + Reminders → Evidence-Grounded Report (Any Window) → Workspace Dispatch**.
   - Read `docs/conversation/session-history.md` and this file before proposing new work. Do **not** invent parallel sprint numbering.
4. **Update the Live Roadmap Below** at the end of every phase or significant change.

---

## Live Roadmap (Phases 1–7 — ALWAYS KEEP UPDATED)

### Completed (Live on `https://sekh.app` & `https://api.sekh.app`)
- [x] **Foundation:** Local-first autosave (`useAutosaveDraft`), TanStack Query, Express + Drizzle PostgreSQL schema (`users`, `accounts`, `sessions`, `verification_tokens`, `work_logs`, `reminders`, `integration_connections`), switchable AI Strategy Pattern, Auth.js middleware.
- [x] **Phase 1 — Proof-of-Work Journal:** Chronological timeline, grouping, search, inline editing, `.md`/`.json` export/import, initial review generator.
- [x] **Phase 2 — Interactive Reminders & Auto Roll-In:** Filters, edit modal, deduplication (`dedupeReminders`), auto roll-in of completed tasks into Today's Journal.
- [x] **Phase 3 — Live Integrations & DB Persistence:** PostgreSQL CRUD routes, Auth.js session unification, Notion/Jira/Slack dispatchers, AES-256-GCM token encryption, HMAC CSRF OAuth state.
- [x] **Phase 4 — Voice Note Braindump:** `MediaRecorder` → Gemini multimodal transcription (+ Web Speech API fallback), 2-minute (`120s`) cap, pause/resume, Auto-compile, **real Web Audio `AnalyserNode` mic-reactive waveform** (flattens in silence).
- [x] **Phase 5A & 5B — Multi-Tenant OAuth Suite:** 1-click encrypted OAuth for **Slack**, **Notion**, **Jira Cloud** (auto refresh rotation), and **Google Calendar** (`calendar.events` push from Reminders & Capture). All 4 verified `true` on `https://api.sekh.app/api/integrations/status`.
- [x] **Phase 5C — SEKH v2.1 Redesign & UX Polish:**
  - Warm Ivory light / Matte Charcoal dark tokens, `Plus Jakarta Sans`, brand assets in `public/`, `236px` desktop sidebar + mobile bottom bar, `⌘K` search, `V`/`N` hotkeys, open Home canvas with flat matte journal-page checkmark SVG.
  - Pure-JSX `MarkdownDocument` renderer (no raw `###`/`**`), 100% client-side exports (**Vector PDF**, **Word `.doc`**, **Markdown `.md`**, **JSON**).
  - Flexible **Reporting Window** picker (`DateRangePicker.tsx`, `calendarDate.ts` with `Temporal.PlainDate` + UTC fallback): defaults to **Last 7 days**, supports quick ranges (`3d/7d/14d/30d/3m/6m`), rolling `Last N days`, entry-dot calendar, 1-click **Reset**, backend `startDate`/`endDate`/`rangeLabel` support.
  - Capture/QuickVoice **Reset** button & `resetDispatchStatuses`, persistent **`Pushed to Reminders`** confirmation + per-item *Saved* badges + instant sidebar counts, mobile Calendar button visible on `ReminderItem`.
  - **Instant-paint Auth & 3-stage guest funnel:** Welcome modal (once/session, inline Google/GitHub buttons, dismissible) → 10-min active nudge (repeats every 15 active min) → 3-hour active gate (with PDF/MD export).
  - Calm dismissible **`InlineNotice`** + **`toFriendlyError`** replacing loud red slabs and raw developer messages across all screens.
- [x] **Phase 5D — Production Deployment, Legal Pages & Verification:**
  - Deployed frontend on **Vercel** (`https://sekh.app`) and backend + Postgres on **Heroku** (`https://api.sekh.app`, Basic dyno + ACM SSL) with Google, GitHub, and Resend (`mail.sekh.app`) Auth.js live.
  - Verified domain ownership for `sekh.app` in **Google Search Console**; Google Branding verified & app published.
  - Shipped public unauthenticated **`/privacy`** and **`/terms`** (`src/pages/Privacy.tsx`, `src/pages/Terms.tsx`) covering **Nigeria NDPA 2023 + GAID 2025**, **Google API Limited Use** (`calendar.events`, zero AI training), **EU/UK GDPR**, and **US CCPA/CPRA** using `usesekh.app@gmail.com`. Linked on Home, Auth, Settings, and Sign-In modal.
  - Confirmed **no CASA security assessment required** (only `calendar.events` sensitive scope, zero restricted scopes). Submitted Google Sensitive Scope verification (justification + demo video).
  - Updated `README.md` (`08dfa00`) for SEKH v2.1 and production setup.

---

- [x] **Phase 6 — Pluggable Billing & Monetization (Free vs. Pro):**
  - **Pluggable Strategy Architecture (`server/src/services/billing/`):** Zero hardcoded gateways — `BillingProvider` interface + dynamic `BillingProviderRegistry` (`registry.ts`) routed by env vars (`BILLING_PROVIDER_GLOBAL=polar`, `BILLING_PROVIDER_NGN=paystack`, plus per-currency overrides). Legacy providers remain registered for full backward compatibility on webhooks (`POST /api/billing/webhooks/:provider`) and customer portals (`POST /api/billing/portal` reads `subscription.provider`).
  - **Dual-Rail Built-In Adapters:** **Polar.sh** (Global USD/GBP/EUR MoR, Standard Webhooks HMAC-SHA256 supporting `polar_whs_` UTF-8 & legacy `whsec_` base64, Customer Portal) + **Paystack** (Nigeria NGN — Pay with Bank Transfer, USSD, OPay, Cards as 30-day/1-year Pro passes with early-renewal day stacking, HMAC-SHA512 webhook + server-side `/api/billing/verify`).
  - **Provider-Agnostic Postgres Schema (`schema.ts` & `schema.sql`):** Added `subscriptions`, `billing_events` (idempotent `(provider, provider_event_id)` ledger), and `ai_usage_events` (persistent monthly + salted-hash 30-day Guest quotas surviving dyno restarts; voice transcribe + standup compile within 15 min = 1 AI capture credit).
  - **Server-Side Enforcement:** Guest `2 AI tries / 30 days` (`2m` voice, no AI reports) → Free `2 AI captures/day` (`5/week`, `3m` voice), `4 AI reports/mo` (`<= 30 days`, *Standup summary* & *Activity overview*), Markdown/JSON exports, `1 active integration` → Pro (`$9/mo` / `$79/yr` · `£7` / `£62` · `€8` / `€72` · `₦7,500` / `₦65,000`) `15 AI captures/day` (`75/week`, `5m` voice @ 32 kbps Opus), `50 AI reports/mo` (unlimited windows, all 5 formats), Vector PDF & Word `.doc`, all 4 integrations. `/api/work-logs/generate-review` queries signed-in user's Postgres logs strictly within `[startDate, endDate]`.
  - **Frontend UX & Compliance:** `BillingProvider` (`useBilling.tsx`), localized `PricingModal.tsx` (Monthly/Annual, USD/GBP/EUR/NGN switcher), Claude-style dual meters (Today / This week / Reports / Integrations) + billing return verification in `Settings.tsx`, live daily/weekly cadence readouts in `Capture.tsx`/`BraindumpEditor.tsx`, `QuickVoiceSheet.tsx`, `Reports.tsx`, `HomeOverview.tsx`, desktop sidebar & mobile header in `Layout.tsx`, clear Free value prop in `Auth.tsx`, quiet Pro locks in `Reports.tsx`, `DateRangePicker.tsx`, `Home.tsx`, self-serve **Delete Account** (`DELETE /api/account` + confirmation modal), and **Paid Plans, Billing & Refunds (7-day refund policy)** in `Terms.tsx`.
  - *Go-Live Ops Remaining:* Run `npm run db:push` (or `npm run db:init`) on Heroku Postgres, add live `POLAR_*` & `PAYSTACK_*` env vars, and register webhook URLs (`https://api.sekh.app/api/billing/webhooks/polar` & `/paystack`).

---

### Next Up — Phase 7: Executive Stage, Startup Credits, Distribution & Ops Hygiene
- [ ] **Ops & Legal Hygiene:**
  - [ ] Run `heroku run "cd server && npm run db:init"` (applies new `subscriptions`, `billing_events`, `ai_usage_events` tables idempotently) and set `POLAR_*` / `PAYSTACK_*` config vars once accounts are ready.
  - [ ] Switch production Gemini API key to a **billed (non-training) tier** via Cloud Billing Account before onboarding external users (note: Google AI Pro consumer plan gives **`$10/mo`** developer credits via `developers.google.com/program`, NOT `$300`; the `$300` GCP trial generally does NOT cover standalone AI Studio keys).
  - [ ] Await Google `calendar.events` Sensitive Scope approval email at `usesekh.app@gmail.com`. *(Also verify sender/support email in Google Branding shows `usesekh.app@gmail.com` instead of personal Gmail if desired.)*
  - [ ] Check **Heroku → Resources** and remove the unused empty Postgres add-on (`postgresql-concave-03422`, 0 tables) if both DBs are still attached.
  - [ ] Optionally update local git remote: `git remote set-url origin https://github.com/Denis-pyth/Sekh.git`.
  - [ ] Archive vendor DPAs (Polar, Paystack, Google, Heroku, Vercel, Resend) for NDPA 2023 / GAID 2025.
- [ ] **Startup AI & Cloud Credits (No VC Required for Entry Tiers):**
  - [ ] **Google for Startups Cloud (Start Tier):** `$2,000` GCP/Gemini/Vertex credits + 12 mo free Google Workspace Business Plus (`hello@sekh.app` / `privacy@sekh.app`) — open to Nigerian startups (`startup.google.com/programs/cloud`).
  - [ ] **Microsoft for Startups Founders Hub:** Up to `$150k` Azure + Azure OpenAI credits (plugs into `OpenAICompatibleProvider`), no investor referral needed.
  - [ ] **AWS Activate Founders Tier:** `$1,000–$5,000` credits for self-funded startups with live site.
  - [ ] **Vercel for Startups & Notion for Startups:** Free Pro/Business months for scaling.
- [ ] **Grants & Accelerators (Nigeria / Africa / Global):**
  - [ ] **Tony Elumelu Foundation (TEF):** `$5,000` equity-free seed capital (opens ~**January 1** via TEFConnect).
  - [ ] **Nigeria Student Venture Capital Grant (S-VCG):** Up to `₦50M` equity-free milestone grant (check eligibility if 300L+ STEMMS student).
  - [ ] **Google for Startups Accelerator: Africa**, **Google Africa Applied AI Lab**, **Antler Lagos** (~`$100k` solo-founder friendly), **Y Combinator** (`$500k` standard deal).
- [ ] **Distribution & Marketplaces (Post-Billing):**
  - [ ] Submit SEKH to **Slack App Directory**, **Notion Integration Gallery** (+ free "Annual Proof-of-Work Brag Doc" template funnel), **Atlassian Marketplace**, and **Google Workspace Marketplace**.
  - [ ] Launch sequence: 25–50 closed beta users → **BetaList** → **Show HN** → **Product Hunt** → 30s vertical demo reels (messy voice note → Promotion Packet PDF) → career-coach / LinkedIn creator affiliates (20–30% share) targeting Q4/Q1/mid-year review seasons. *(If using AppSumo later, cap monthly AI credits on LTDs to protect API margins.)*
