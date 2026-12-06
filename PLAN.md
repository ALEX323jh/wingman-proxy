# PLAN — Wingman — standalone desktop app

Project root: `C:\Users\alexd\wingman` (new, from scratch — NOT a fork).

> Note: the previous PLAN.md described the completed "Offline Games Desktop App" project. It was
> replaced by this plan; ask me to restore it if still needed.

Decisions locked by user:
- Product name: **Wingman**.
- Shape: **A2 — native Windows desktop app** (single-user GUI; not a browser-hosted product).
- Backend sources v1: **B1 — GitHub Copilot internal endpoints only** (no GitHub Models, no third-party providers in v1).
- Network: **strictly local**. Nothing exposed to the internet and no LAN sharing. The embedded API is
  reachable only at `127.0.0.1:<port>` (this machine).
- Built from zero (we read public projects for protocol knowledge only; no code copied/forked).

---

## 1. Goal and scope

Wingman is a standalone Windows desktop application that turns the user's GitHub Copilot account(s) into
OpenAI- and Anthropic-compatible HTTP endpoints, with a GUI to manage accounts, routing and logs.
It is the "FreeLLMAPI for Copilot accounts": one gateway key, a pool of Copilot accounts, quota-aware
routing and failover, usable from **Claude Code** (`/v1/messages`) and (phase 2) **Codex** (`/v1/responses`).

### In scope (v1)
- Desktop app (Electron) with embedded local HTTP gateway.
- Add/remove/enable/priority multiple Copilot accounts (GitHub tokens), each with live quota.
- Unlimited accounts; add in the same style as the copilot-control skill (name + token validated via GitHub API, priority, manual/main flag, per-account threshold).
- Token exchange + auto-refresh (short-lived Copilot bearer).
- Account pool router: priority + least-remaining quota, cooldown on 429/quota, sticky per conversation,
  failover **before the first streamed byte**.
- Ingress: `POST /v1/chat/completions`, `GET /v1/models`, `POST /v1/messages`, `POST /v1/messages/count_tokens`.
- Protocol translation Anthropic Messages <-> OpenAI Chat (messages, system, tools, streaming SSE, usage).
- Gateway API key(s) generated in-app (accounts never exposed to clients).
- Encrypted at rest token storage (Electron `safeStorage` / Windows DPAPI).
- Request log + per-account usage counters.
- NSIS installer via electron-builder.

### Non-goals (v1)
- No internet access, no LAN sharing, no multi-user, no SaaS. **Local-only** (`127.0.0.1`).
- No third-party providers (GitHub Models, OpenAI, Anthropic...) — later phase, pluggable providers.
- No bandit/scoring router (FreeLLMAPI-style Thompson sampling) — v2; interfaces must allow it later.
- No Codex `/v1/responses` in v1 (phase 2).
- No macOS/Linux packaging in v1, no auto-update, no telemetry.

### Networking terminology (for the user)
- **Port**: the numeric "door" on which Wingman listens on this machine. Clients call
  `http://127.0.0.1:4141`. `127.0.0.1` = this computer; `4141` = Wingman's door. Configurable if busy.
- **LAN/exposure**: NOT used. Wingman never opens a port to the network or the internet.

---

## 2. Architecture and stack

| Choice | Reason |
|---|---|
| Electron 30+ (Node 26 + Chromium) | Native Windows window + embedded Node HTTP server; no Rust/Go installed |
| TypeScript (strict) | Safety for protocol translation; matches reference ecosystem |
| electron-vite | Fast dev/build for main/preload/renderer |
| React + Vite (renderer) | Quick, maintainable GUI |
| Fastify (embedded server) | Pure-JS, first-class streaming/SSE, easy routing + hooks |
| JSON store encrypted with `safeStorage` | No native modules (avoids electron-rebuild); DPAPI-encrypted tokens |
| vitest + fake upstream server | Core logic testable in plain Node without Electron |
| electron-builder (NSIS) | Reproducible Windows installer |

### Process / module layout
```
src/
  main/                      electron main process + embedded server
    index.ts                 app lifecycle, single-instance, window, server start/stop
    ipc.ts                   IPC handlers (accounts, settings, status, logs, import)
    config.ts                app paths, defaults, settings load/save
    server/
      index.ts               fastify factory, auth hook, health/status, start/stop
      openai.ts              /v1/chat/completions, /v1/models
      anthropic.ts           /v1/messages, /v1/messages/count_tokens
    copilot/
      token.ts               mint + cache + refresh Copilot bearer per account; editor headers
      client.ts              upstream: chatCompletionsStream(), models(), userQuota()
    router/
      router.ts              eligibility, sticky, cooldown, failover, ledger
      ledger.ts              per-account usage + rate-limit state
    store/
      accounts.ts            encrypted account store + import from copilot-accounts.json
    translate/
      anthropic.ts           Anthropic<->OpenAI request/response + SSE mapping
    util/
      logger.ts              structured log with token redaction
  preload/index.ts           typed IPC bridge (contextIsolation on)
  renderer/                  React UI (Accounts, Settings, Logs, Status)
  shared/
    types.ts                 domain types (Account, RequestLog, Settings, RouterConfig)
    protocol.ts              ingress/upstream DTO types
scripts/                     verify-accounts.ts, smoke.ts
tests/                       vitest specs + fake upstream
```

### Data flow (request)
```
Claude Code/Codex ──HTTP 127.0.0.1:<port>──▶ ingress (auth: gateway key)
   ├─ /v1/messages          → translate.request() → OpenAI chat payload
   └─ /v1/chat/completions  → (passthrough shape)
        → router.select(account, model)        [priority + quota + cooldown + sticky]
        → copilot.token.get(account)            [cached bearer, refresh w/ margin]
        → POST {base}/chat/completions          [SSE]
        → on 429/quota: cooldown acct, retry next BEFORE first byte
        → translate.stream() back to caller's protocol
```

### Upstream protocol facts (v1, knowledge only)
- Token exchange: `GET https://api.github.com/copilot_internal/v2/token` with the GitHub token as
  `Authorization: Bearer/token` + editor headers (`Copilot-Integration-Id: vscode-chat`, `Editor-Version`,
  `Editor-Plugin-Version`, `User-Agent`). Returns `{ token, expires_at, endpoints.api }` (~30 min).
- Inference: `POST {endpoints.api or https://api.githubcopilot.com}/chat/completions`, OpenAI-compatible,
  `Authorization: Bearer <copilot token>` + same editor headers.
- Models: `GET {base}/models`.
- Quota: `GET https://api.github.com/copilot_internal/user` (already used by user's `copilot-quota.ps1`).
- Claude-family models may expose a native Messages endpoint; use passthrough when available, else translate.

---

## 3. Conventions

- Folders exactly as above; one responsibility per file.
- TypeScript `strict`; no `any` in public interfaces (use `unknown` + guards); `noUncheckedIndexedAccess`.
- Naming: files camel/kebab per section; types `PascalCase`; functions `camelCase`.
- English identifiers, comments, UI strings.
- Errors: typed `GatewayError { code, httpStatus, message, upstreamStatus? }`; never leak tokens in logs.
- Tests: vitest; every pure module has a spec; integration uses a local fake upstream (no real network).
- Lint/format: eslint + prettier; scripts `npm run lint`, `npm run test`, `npm run build`.
- Secrets: only via `safeStorage`; redact `Bearer`, `gh*_`, `tid=` in logger.
- No hardcoded absolute paths; use `app.getPath('userData')`.

---

## 4. Delivery in parts (with a PAUSE after each part)

We build big part by part. After each part the manager STOPS, shows what was built + how it was verified,
and waits for the user's OK before starting the next part. No part starts until the previous is accepted.

| Part | Name | Tasks | What you get at the end of the part |
|---|---|---|---|
| **Part 0** | Schelet & unelte | P0.1, P0.2 | Repo that installs, lints, tests, builds; typed core + logger + config |
| **Part 1** | Motor Copilot (fără UI) | P1.1, P1.2, P1.3, P1.4, P1.9 | Token mint + refresh, upstream client, encrypted store, router; a CLI that prints real models + quota per account |
| **Part 2** | Gateway OpenAI + Anthropic (fără UI) | P1.5, P1.6, P1.7, P1.8 | HTTP gateway with `/v1/chat/completions`, `/v1/models`, `/v1/messages`, auth, failover; Claude Code can connect |
| **Part 3** | Aplicația desktop (UI) | P2.1–P2.7 | Wingman window (FreeLLMAPI-like): Dashboard, Accounts, Models/Routing, Usage (monthly token budget), Logs, Settings |
| **Part 4** | Împachetare & documentație | P3.1–P3.3 | Installer `.exe` + README + E2E smoke |
| **Part 5** | Codex (v1.5) | P4.1, P4.2 | `/v1/responses` + Codex config + e2e |

---

## 5. Task list

Status legend: todo / in-progress (account + terminal) / review / done / blocked.
Delegation constraint: only **2 non-manual Copilot accounts** (`1`, `2`) -> max **2 parallel subagents**.
`ALEX323jh` = manual/main, never used for delegation.

### Part 0 — Scaffold
#### P0.1 — Repo scaffold
- Status: todo
- Deps: none
- Files: `package.json`, `tsconfig.json`, `tsconfig.node.json`, `electron.vite.config.ts`, `vitest.config.ts`, `.eslintrc.cjs`, `.prettierrc`, `.gitignore`, empty `src/{main,preload,renderer,shared}/` stubs
- Accept: `npm install` works; `npm run lint`, `npm run test` (empty pass), `npm run build` succeed; electron dev launches a blank window
- Verify: `npm install; npm run lint; npm run test; npm run build`

#### P0.2 — Shared types, config, logger
- Status: todo
- Deps: P0.1
- Files: `src/shared/types.ts`, `src/shared/protocol.ts`, `src/shared/errors.ts`, `src/main/config.ts`, `src/main/util/logger.ts`, `tests/`
- Accept: domain types compile; settings load/save with defaults + merge; logger redacts `Bearer`, `gh*_`, `tid=`
- Verify: `npm run test -- config logger`; `npm run lint`

### Part 1 — Copilot engine (no UI)
#### P1.1 — Copilot token service
- Status: todo
- Deps: P0.2
- Files: `src/main/copilot/token.ts`, `tests/token.spec.ts`
- Accept: mint via mock fetch; caches bearer; refreshes when now > expires_at - 5min; typed error on 401; editor headers exact
- Verify: `npm run test -- token`

#### P1.2 — Copilot upstream client
- Status: todo
- Deps: P1.1
- Files: `src/main/copilot/client.ts`, `tests/client.spec.ts`
- Accept: `chatCompletionsStream()` parses SSE `data:`/`[DONE]`; `models()` lists; `userQuota()` parses chat remaining/entitlement; typed errors map 401/402/403/429
- Verify: `npm run test -- client`

#### P1.3 — Encrypted account store + import
- Status: todo
- Deps: P0.2
- Files: `src/main/store/accounts.ts`, `tests/accounts.spec.ts`
- Accept: CRUD accounts (name, token encrypted, priority, enabled, manual); cipher injected (fake in tests, `safeStorage` in app); one-time import from `~/.config/copilot-accounts.json` (never overwrites; reports count); tokens never returned to renderer in plaintext
- Verify: `npm run test -- accounts`

#### P1.4 — Router + ledger
- Status: todo
- Deps: P1.2, P1.3
- Files: `src/main/router/router.ts`, `src/main/router/ledger.ts`, `tests/router.spec.ts`
- Accept: selects enabled+non-manual by priority then least-remaining% (threshold default 20); skips on cooldown; sticky per conversation key; `report429()` sets cooldown; all-exhausted -> highest remaining + warning; pluggable scoring hook for v2
- Verify: `npm run test -- router`

#### P1.9 — Verify CLI (real proof of the engine)
- Status: todo
- Deps: P1.2, P1.3, P1.4
- Files: `scripts/verify-accounts.ts`, `package.json` script `verify`
- Accept: `npm run verify` reads accounts, prints per account: name, token OK, model count + few model ids, chat quota %, selected account preview; no token printed; exits non-zero if all fail
- Verify: `npm run verify` (manager reviews the real output with the user)

### Part 2 — Gateway (no UI)
#### P1.5 — Anthropic <-> OpenAI translation
- Status: todo
- Deps: P0.2
- Files: `src/main/translate/anthropic.ts`, `tests/translate.spec.ts`, `tests/fixtures/`
- Accept: request map (system, messages, tools, tool_choice, max_tokens, stop); response map (content blocks text/tool_use, stop_reason, usage); SSE event mapping (`message_start`, `content_block_*`, `message_delta`, `message_stop`); "prompt too long" -> Anthropic error shape
- Verify: `npm run test -- translate`

#### P1.6 — OpenAI ingress
- Status: todo
- Deps: P1.2, P1.4
- Files: `src/main/server/openai.ts`, `tests/openai.ingress.spec.ts`
- Accept: `POST /v1/chat/completions` (stream + non-stream), `GET /v1/models`; gateway-key auth; failover before first byte; all-429 -> 429/503 with diagnostics
- Verify: `npm run test -- openai.ingress`

#### P1.7 — Anthropic ingress
- Status: todo
- Deps: P1.4, P1.5
- Files: `src/main/server/anthropic.ts`, `tests/anthropic.ingress.spec.ts`
- Accept: `POST /v1/messages` streaming SSE Anthropic-format; `POST /v1/messages/count_tokens` estimate; auth; failover before first byte
- Verify: `npm run test -- anthropic.ingress`

#### P1.8 — Server bootstrap
- Status: todo
- Deps: P1.6, P1.7
- Files: `src/main/server/index.ts`, `tests/server.spec.ts`
- Accept: fastify factory wires routes + auth hook; `/healthz` + `/status` (accounts/quota/cooldowns, no secrets); `start()/stop()`; configurable port (local bind only) with fallback on conflict
- Verify: `npm run test -- server`

### Part 3 — Desktop UI
#### P2.1 — Electron main
- Status: todo
- Deps: P1.8
- Files: `src/main/index.ts`
- Accept: single-instance lock; window; starts server on ready, stops on quit; errors surfaced
- Verify: `npm run build`; manual launch shows window + `/healthz` OK

#### P2.2 — Preload + IPC
- Status: todo
- Deps: P2.1, P1.3, P1.4
- Files: `src/preload/index.ts`, `src/main/ipc.ts`
- Accept: typed bridge: accounts CRUD, import, settings get/set, status, logs; contextIsolation on, no node in renderer
- Verify: `npm run lint`; manual smoke

#### P2.3 — Renderer scaffold
- Status: todo
- Deps: P2.2
- Files: `src/renderer/` (App, nav, theme)
- Accept: views (Dashboard, Accounts, Models/Routing, Usage, Logs, Settings) navigable; sidebar + top bar with Settings gear button; base styling
- Verify: `npm run build`

#### P2.4 — Accounts page
- Status: todo
- Deps: P2.3
- Files: `src/renderer/pages/Accounts.tsx`
- Accept: unlimited accounts; table (name, login, status, priority, monthly token budget used/budget, chat quota %, enabled); add (name+token, validated), remove, toggle, reorder priority, set manual/main; import button
- Verify: `npm run lint`; manual smoke

#### P2.5 — Settings page
- Status: todo
- Deps: P2.3
- Files: `src/renderer/pages/Settings.tsx`
- Accept: Settings opened from a top-bar gear button; port editable (default 4141, local); gateway key generate/copy/rotate; default model mapping; start-with-Windows toggle; threshold %
- Verify: `npm run lint`; manual smoke

#### P2.6 — Logs/Usage page
- Status: todo
- Deps: P2.3, P1.8
- Files: `src/renderer/pages/Logs.tsx`
- Accept: monthly token budget (used/budget + bar) per account and aggregate; recent requests (time, endpoint, model, account, status, latency, in/out tokens); filters; no secrets
- Verify: `npm run lint`; manual smoke

#### P2.7 — Status/health
- Status: todo
- Deps: P2.3, P1.8
- Files: `src/renderer/pages/Status.tsx`
- Accept: server running/stopped + port, per-account health + cooldown, "Test" button ping

#### P2.8 - Dashboard
- Status: todo
- Deps: P2.3, P1.8
- Files: `src/renderer/pages/Dashboard.tsx`
- Accept: summary cards (accounts healthy/total, aggregate monthly token budget used/budget + bar, requests today, tokens today, active cooldowns); recent requests strip; routing strategy selector; server status pill
- Verify: `npm run lint`; manual smoke

#### P2.9 - Models / Routing page
- Status: todo
- Deps: P2.3, P1.4
- Files: `src/renderer/pages/Models.tsx`
- Accept: ordered account fallback list (drag to reorder priority); per-model enable/disable; strategy selector (v1: least-remaining, priority); per-account monthly token budget edit; threshold %
- Verify: `npm run lint`; manual smoke
- Verify: `npm run lint`; manual smoke

### Part 4 — Packaging + docs
#### P3.1 — Installer
- Status: todo
- Deps: P2.*
- Files: `electron-builder.yml`, `build/` (icons), `package.json` scripts
- Accept: `npm run dist` produces NSIS `.exe`; app installs and launches; server starts
- Verify: `npm run dist`; run built exe

#### P3.2 — README
- Status: todo
- Deps: P3.1
- Files: `README.md`
- Accept: build/run; Claude Code `.claude/settings.json` (`ANTHROPIC_BASE_URL=http://127.0.0.1:<port>`, `ANTHROPIC_AUTH_TOKEN=<gateway key>`); ports; model mapping; troubleshooting
- Verify: manual read + follow steps

#### P3.3 — E2E smoke
- Status: todo
- Deps: P3.1
- Files: `tests/e2e/fake-upstream.ts`, `tests/e2e/smoke.spec.ts`, `scripts/smoke.ts`
- Accept: fake upstream; start server headless; `/healthz`, `/v1/models`, `/v1/chat/completions`, `/v1/messages` streaming; failover on simulated 429
- Verify: `npm run test:e2e`

### Part 5 — Codex (v1.5)
#### P4.1 — `/v1/responses` translation
- Status: todo
- Deps: P1.5
- Files: `src/main/translate/responses.ts`, `src/main/server/responses.ts`, `tests/responses.spec.ts`
- Accept: OpenAI Responses <-> Chat (input/output items, tool calls, streaming events); auth
- Verify: `npm run test -- responses`

#### P4.2 — Codex docs + e2e
- Status: todo
- Deps: P4.1
- Files: `README.md` (Codex section), `tests/e2e/codex.spec.ts`
- Accept: documented config; e2e roundtrip through fake upstream
- Verify: `npm run test:e2e`

---

## 6. Parallelization map (inside a part only)

Constraint: max 2 concurrent subagents (2 non-manual accounts).

```
Part 0:  P0.1 -> P0.2
Part 1:  P1.1 -> P1.2;  P1.3 (parallel with P1.1..P1.2);  then P1.4;  then P1.9
Part 2:  P1.5 (pure, can start early) ; P1.6 || P1.7 ; then P1.8
Part 3:  P2.1 -> P2.2 -> P2.3 ; then P2.4 || P2.5 || P2.6 || P2.7 || P2.8 || P2.9 (2 at a time)
Part 4:  P3.1 -> (P3.2 || P3.3)
Part 5:  P4.1 -> P4.2
```

Cross-part tasks never run concurrently. At the end of each part the manager pauses for user review.

---

## 7. Risks and open questions

### Risks
1. **ToS / abuse detection (highest).** Reverse-engineered Copilot usage may trigger GitHub abuse controls /
   account suspension. Mitigation: human-like rates, no bulk/evasion features, clear README warning, one owner per
   account. Risk remains and is accepted by the user.
2. **Endpoints undocumented, can change.** Mitigation: isolate upstream knowledge in `copilot/token.ts` +
   `copilot/client.ts`.
3. **Anthropic<->OpenAI translation correctness** (tools, streaming, stop reasons) is hardest; main source of
   "Claude Code misbehaves". Mitigation: fixtures, exhaustive unit tests, fix rounds; failover only before first byte.
4. **Context window / "prompt too long"** for small/non-Claude models: map to Anthropic error form so Claude Code
   compacts; document per-model limits.
5. **Streaming failover limits:** once bytes are sent we cannot switch accounts -> mid-stream 429 ends request.
6. **Electron packaging** (unsigned -> SmartScreen; port/single-instance conflicts). Mitigation: no native modules,
   configurable port + fallback, document unsigned build.
7. **Secrets exposure:** never send plaintext tokens to renderer; redact logs; DPAPI at rest.

### Open questions (defaults assumed, change before build if wrong)
- Folder `C:\Users\alexd\wingman` -> changeable.
- Default port `4141`, local-only (`127.0.0.1`); changeable if busy.
- Single gateway key is enough (single-user) -> v1 supports 1, model allows N later.
- No code signing / no auto-update in v1 -> unsigned installer, SmartScreen warning accepted.
---

## 8. UI specification (FreeLLMAPI-like)

Design goals: clean, modern dashboard; dark theme default with a light toggle; left sidebar navigation;
summary cards with big numbers; sortable tables; status badges; progress bars. The **Monthly token budget**
is the single most prominent metric across the app.

### Global layout
- Left sidebar (collapsible): Wingman logo; nav: Dashboard, Accounts, Models/Routing, Usage, Logs, Settings.
  Bottom: app version + server status pill (e.g. "Running :4141" / "Stopped").
- Top bar: current page title; global health (healthy accounts x/y); primary action "Add account";
  a gear (Settings) button that opens the Settings page.
- Live refresh: quota/usage update every few seconds; show "last updated" timestamp.

### Status vocabulary
healthy (green) / cooldown (amber) / exhausted (red) / disabled (gray) / error (red outline).
Each account row shows its status badge; the router acts on the same states.

### Pages
1. **Dashboard**
   - Cards: Accounts healthy/total; **Monthly token budget** (aggregate used / budget with a big progress
     bar + %); Requests today; Tokens today (in/out); Active cooldowns.
   - Routing strategy selector (v1: least-remaining / priority).
   - Recent requests table (last 20): time, endpoint, model, account, status, latency, tokens.
   - Server status pill.
2. **Accounts**
   - Table with unlimited rows: Name | Login | Status | Priority | **Monthly token budget** (used/budget +
     bar) | Chat quota (remaining/entitlement + %) | Enabled | Actions.
   - Actions per row: Edit, Rename, Delete, Set as main (manual), Enable/Disable, Reset monthly usage.
   - "Add account" modal: Name, Token (`github_pat_`/`gho_`), validated against the GitHub API before save
     (shows login + quota on success), Priority (default 99), Manual/main checkbox. Same UX as the
     copilot-control skill.
   - "Import" button: one-time import from `~/.config/copilot-accounts.json` (reports added/skipped, no overwrite).
   - Inline edit of each account's monthly token budget.
3. **Models / Routing**
   - Ordered account fallback chain (drag to reorder = priority) with enable toggles.
   - Per-model enable/disable list (union of models discovered per account).
   - Strategy selector; threshold % (default 20); sticky TTL.
   - Short "how routing works" explanation panel.
4. **Usage**
   - **Monthly token budget** per account and aggregate (used vs budget, bars) — the headline.
   - Tokens in/out, requests, success/fail, 429 count over time (table + simple sparkline).
   - Date range (default: this month); per-account reset.
5. **Logs**
   - Live request table: time, endpoint, model, account, status, latency ms, in/out tokens, fallback trail.
   - Filters: account, status, endpoint. Row click -> detail (request id, errors, redacted headers only).
6. **Settings** (opened from the top-bar gear button)
   - Server: port (default 4141, local-only `127.0.0.1`), copy URL, restart server.
   - Gateway key: masked display, generate, copy (once), rotate.
   - Routing: threshold %, default strategy, sticky TTL.
   - Models: default model mapping for Claude Code (opus/sonnet/haiku -> Copilot model ids).
   - Startup: start with Windows toggle.
   - Data: import/export accounts (export without plaintext tokens or encrypted), reset app.

### Monthly token budget (definition)
- Copilot does not officially expose a token budget; Wingman estimates and tracks it.
- Per account: configurable monthly token budget (tokens), editable; a sensible default until set.
- Used: accumulated input+output tokens from responses in the current calendar month (tracked by Wingman).
- Remaining = budget - used; Aggregate = sum over enabled accounts.
- Router uses budget headroom (ramp starting at 20%) in addition to Copilot chat quota %; the lower wins.
- Usage resets monthly; manual reset per account in the UI.

### FreeLLMAPI parity map
- "Keys" page -> Accounts.
- "Fallback chain" -> Models/Routing (account + model order).
- "Usage" -> Usage (monthly token budget headline).
- "Logs" -> Logs.
- Routing strategies (balanced/smartest/...) -> v1 subset (least-remaining, priority); v2 adds scoring.
- Unified key -> Gateway key.

### Behavior / safety
- Confirm dialogs for delete and key rotation.
- Secrets shown masked after creation; never printed in Logs.
- Keyboard focus + tooltips; empty states with a clear "Add account" call to action.