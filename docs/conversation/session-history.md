# Sous Architecture & Development Conversation History

**Session Date:** November 2026  
**Project:** Sous (Standup Copilot & Proof-of-Work Journal)  
**Repository:** [github.com/Denis-pyth/Sous-app](https://github.com/Denis-pyth/Sous-app)  
**Location:** `C:\Users\Admin\Desktop\Sous`

---

## 1. Initial Project Inspection & Vision Refocus

### The User's Goal & Context
The user is located in Nigeria and targeting the working class—busy professionals, software engineers, and remote workers who finish long shifts (e.g. 6:00 PM – 12:00 AM) and are too exhausted to write corporate standups or log tickets.
* **The Problem:** Undocumented work is invisible work. Workers need a quick way to braindump what they solved that day, retain permanent evidence of their accomplishments, and extract actionable next steps for reminders or Jira/Notion.
* **Original Codebase Audit (`Sous-app`):**
  * Mixed domains: had a task reminder list, a food/chill-spot finder (`FindNearby.tsx`), and a capture page calling an expired Supabase Edge Function (`ai-chat` returning `ENOTFOUND`).
  * Layout was constrained to a mobile phone frame (`max-w-lg`).
  * Fragile state management: no local autosave drafts, risking data loss during network drops or power outages.

---

## 2. Architectural Transformations Implemented

### A. Frontend Architecture
1. **Pruned Dead Weight:** Removed `FindNearby.tsx` and all references in `App.tsx` and `Layout.tsx`.
2. **TanStack Query (React Query):** Integrated `QueryClientProvider` in `main.tsx` for server-state caching, automatic retries with exponential backoff, and optimistic updates.
3. **Local-First Resilience (`useAutosaveDraft.ts`):** Debounced (400ms) persistence to `localStorage` so tired users never lose typed notes during browser crashes or power cuts.
4. **Feature-Driven Modularization (`src/features/capture/`):**
   * `BraindumpEditor.tsx`: Responsive textarea, starter chips, live autosave status ("Draft saved locally ✓"), and keyboard shortcuts (`Ctrl+Enter`).
   * `StandupResultCard.tsx`: Formatted Markdown output with 1-click copy, celebration confetti (`canvas-confetti`), and Jira/Notion push buttons.
   * `ExtractedTodoList.tsx`: Checkbox list of next steps with "Select All" and "Add to Reminders" triggers.
5. **Responsive Command Center (`Layout.tsx`):** Sleek desktop header navigation for laptops and monitors + ergonomic bottom navigation bar for mobile devices.
6. **Guest-First Access Model:** Removed the blocking `<AuthGate>` from `App.tsx`. Guests can explore and test the braindump freely; only when saving to history, adding to reminders, or syncing to Jira/Notion does the sleek `SignInModal.tsx` appear.

---

### B. Backend Architecture (Monorepo in `server/`)
1. **Drizzle ORM & PostgreSQL Schema:**
   * Tables: `users`, `accounts` (Auth.js OAuth), `sessions`, `work_logs` (daily proof of work with JSONB accomplishments, blockers, and next steps), `reminders` (actionable tasks), and `integration_connections` (Jira, Notion, Slack tokens).
   * Drizzle ORM client created in `server/src/db/index.ts`.
2. **Switchable Multi-Model AI Engine (Strategy Pattern):**
   * Location: `server/src/services/ai/`
   * Clean `AIProvider` interface with zero fake fallbacks (genuine errors returned with HTTP 500).
   * `GeminiProvider`: Native Google Gemini (free tier: 1,500 requests/day).
   * `OpenAICompatibleProvider`: Connects to OpenAI, Groq (Llama 3), DeepSeek, or OpenRouter via a single environment variable change (`AI_PROVIDER=...`).
3. **Auth.js with Graceful Error Handling (`server/src/auth.ts`):**
   * Express middleware with `@auth/express`.
   * Providers dynamically registered only when environment credentials exist.
   * Graceful fallback when unconfigured in development.
4. **Shared Type Contracts:**
   * `server/src/contracts/index.ts` mirrored directly to client `src/types/contracts.ts` for end-to-end type safety.

---

### C. The 6-Month Work Review: Why RAG is Over-Engineering
* Gemini 2.5 Flash has a 1-million-token context window.
* 6 months of daily work entries (~180 days) is only ~30,000 to 50,000 tokens (less than 5% of Gemini's capacity).
* Instead of maintaining vector databases and embeddings pipelines, a simple SQL query aggregates the date range, and Gemini generates an executive performance review, resume brag sheet, or recommendation letter in 2 seconds.

---

## 3. Raw Transcript Logs
The complete system-generated JSONL event streams are also preserved in this directory:
- `transcript.jsonl`: Compact machine-readable action stream.
- `transcript_full.jsonl`: Full payload logs including code diffs and responses.

---

## 4. December 2026 Update — SEKH v2.1, Live Production Launch & Phase 6/7 Handoff

- **Rebrand & Repo:** Unified brand from *Sous / Logit* to **SEKH** (*"Your work. Documented."*). GitHub moved to `https://github.com/Denis-pyth/Sekh.git`.
- **Live Stack:** Frontend on Vercel (`https://sekh.app`), backend + Postgres on Heroku (`https://api.sekh.app`, Basic dyno + ACM SSL), Resend magic links on `mail.sekh.app`, contact email `usesekh.app@gmail.com`.
- **Production Status Verified:**
  - `GET /api/auth-meta/providers` → Google, GitHub, and Email Magic Link live.
  - `GET /api/integrations/status` → `notionOAuthConfigured`, `jiraOAuthConfigured`, `slackOAuthConfigured`, and `googleCalendarOAuthConfigured` all `true`.
  - Gemini default model updated to `gemini-3.5-flash-lite` (with transient retry/fallback to `gemini-3.5-flash`).
  - Public `/privacy` and `/terms` deployed (`3e8669e`), covering Nigeria **NDPA 2023 + GAID 2025**, **Google API Limited Use** (`calendar.events`, zero AI training), **EU/UK GDPR**, and **US CCPA/CPRA**.
  - Domain ownership verified in Google Search Console; Branding verified & published. Google `calendar.events` **Sensitive Scope** review submitted (no restricted scopes → **no CASA security assessment needed**).
- **Major Frontend & UX Shipped (`acf9872` .. `264fc1a`):**
  - Full SEKH v2.1 Warm Ivory / Matte Charcoal redesign, `Plus Jakarta Sans`, `236px` sidebar + mobile bottom bar, `⌘K` search, `V`/`N` hotkeys, flat matte journal-page checkmark SVG on open Home header.
  - Pure-JSX `MarkdownDocument` renderer + 100% client-side exports (**Vector PDF**, HTML-based **Word `.doc`**, **Markdown `.md`**, **JSON**).
  - Flexible **Reporting Window** picker (`DateRangePicker.tsx`, `calendarDate.ts`, defaults to **Last 7 days**, `Last N days`, entry-dot calendar, Reset, backend `startDate`/`endDate`/`rangeLabel`).
  - Real Web Audio `AnalyserNode` mic-reactive voice waveform (2-min cap), Capture/QuickVoice **Reset**, persistent **`Pushed to Reminders`** confirmation + instant sidebar counts, mobile Calendar button visible on `ReminderItem`.
  - Instant-paint Auth UI (no loading spinner), 3-stage guest funnel (dismissible welcome modal with inline Google/GitHub → 10-min active nudge → 3-hour active gate), calm dismissible **`InlineNotice`** + **`toFriendlyError`** everywhere.
  - `README.md` fully updated (`08dfa00`).
- **Key Billing & Credits Research Locked for Next Agent:**
  - **Do NOT use Lemon Squeezy** (sunsetting March 31, 2027). Recommended: **Paystack** (Nigeria/Africa NGN) + **Paddle** (global USD/EUR/GBP MoR).
  - **Google credits clarification:** Consumer Google AI Pro includes **`$10/mo`** developer credits (`developers.google.com/program`), NOT `$300`. The `$300` GCP trial does not cover standalone AI Studio keys. Use **Google for Startups Cloud Start Tier (`$2,000` + 12 mo Workspace Business Plus)** + **Microsoft Founders Hub** (Azure OpenAI).
  - **Full next steps (Phase 6 Billing + Phase 7 Credits/Grants/Distribution/Ops)** are maintained in **`AGENTS.md`**.

---

## 5. December 29, 2026 Update — Phase 6: Pluggable Dual-Rail Billing & Monetization

- **Pluggable Billing Strategy Pattern (`server/src/services/billing/`):** Built provider-agnostic `BillingProvider` interface + dynamic `BillingProviderRegistry` (`registry.ts`) routed by env vars (`BILLING_PROVIDER_GLOBAL=polar`, `BILLING_PROVIDER_NGN=paystack`, plus per-currency overrides) so any gateway (Paddle, Stripe, Flutterwave, etc.) can be swapped or added without schema changes, and existing subscribers keep working via generic `POST /api/billing/webhooks/:provider` and provider-stored portal routing.
- **Built-In Adapters:** **Polar.sh** (Global USD/GBP/EUR MoR, Standard Webhooks HMAC-SHA256, Customer Portal) + **Paystack** (Nigeria NGN Bank Transfer / USSD / OPay / Card as 30-day & 1-year Pro passes with day stacking, HMAC-SHA512 webhook + `/api/billing/verify`).
- **Database & Server-Side Enforcement:** Added `subscriptions`, `billing_events` (idempotent ledger), and `ai_usage_events` (persistent daily/weekly/monthly + salted-hash 30-day Guest IP quotas) in `schema.ts` & `schema.sql`. Enforced Guest (`2 tries/30d`, `2m` voice, no AI reports) → Free (`2 AI captures/day`, `5/week`, `3m` voice, `4 reports/mo <= 30d`, Standup summary & Activity overview, `.md`/JSON exports, `1 active integration`) → Pro (`$9/mo` / `$79/yr` · `£7` / `£62` · `€8` / `€72` · `₦7,500` / `₦65,000`, `15 AI captures/day`, `75/week`, `5m` voice @ 32 kbps Opus, `50 reports/mo`, unlimited windows, all 5 formats, Vector PDF & Word `.doc`, all 4 integrations). Voice transcribe + standup compile within 15 min counts as 1 AI capture credit.
- **Frontend & Compliance:** Shipped `BillingProvider` (`useBilling.tsx`), localized `PricingModal.tsx`, Claude-style dual cadence meters + payment return verification + self-serve **Delete Account** (`DELETE /api/account`) in `Settings.tsx`, live daily/weekly readouts across `Capture`, `QuickVoiceSheet`, `Reports`, `HomeOverview`, desktop sidebar + mobile top bar in `Layout.tsx`, Free value prop in `Auth.tsx`, subtle Pro locks in `Reports.tsx`, `DateRangePicker.tsx`, `Home.tsx`, and **Paid Plans, Billing & Refunds (7-day refund policy)** in `Terms.tsx`.

