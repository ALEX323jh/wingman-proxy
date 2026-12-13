# PLAN — Wingman — standalone desktop app

Project root: `<project-root>` (new, from scratch — NOT a fork).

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

### Upstream protocol facts (v1) — CORRECTED 2026-12-06 (live-tested)
- **`GET /copilot_internal/v2/token` is DEAD (HTTP 404 for every token). Do not use it.**
- Endpoint discovery: `GET https://api.github.com/copilot_internal/user` with the GitHub token
  (`Authorization: token <githubToken>`) + editor headers. Returns `endpoints.api`
  (e.g. `https://api.individual.githubcopilot.com`), `copilot_plan`, `access_type_sku`, `quota_snapshots`.
- Inference: `POST {endpoints.api}/chat/completions` and `GET {endpoints.api}/models` with
  `Authorization: Bearer <githubToken>` + editor headers. **The GitHub token itself is the credential;
  there is no session-token mint.**
- **Token type matters:** PATs (`github_pat_`, `ghp_`) are rejected by the inference endpoint with HTTP 400
  "Personal Access Tokens are not supported for this endpoint". Only OAuth user tokens (`gho_`, `ghu_`) work
  for inference. `copilot_internal/user` works for both PAT and OAuth.
- Quota: `GET https://api.github.com/copilot_internal/user` (same response; works for PAT and OAuth).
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
| **Part 1** | Motor Copilot (fără UI) | P1.1, P1.2, P1.3, P1.4, P1.9 | Endpoint discovery + GitHub-token bearer, upstream client, encrypted store, router; a CLI that prints real models + quota per account |
| **Part 2** | Gateway OpenAI + Anthropic (fără UI) | P1.5, P1.6, P1.7, P1.8 | HTTP gateway with `/v1/chat/completions`, `/v1/models`, `/v1/messages`, auth, failover; Claude Code can connect |
| **Part 3** | Aplicația desktop (UI) | P2.1–P2.13 | Wingman window (FreeLLMAPI-like): Dashboard, Accounts, Models/Routing, Usage (Monthly budget %), Status, Logs, Settings |
| **Part 4** | Împachetare & documentație | P3.1–P3.3 | Installer `.exe` + README + E2E smoke |
| **Part 5** | Codex (v1.5) | P4.1, P4.2 | `/v1/responses` + Codex config + e2e |

---

## 5. Task list

Status legend: todo / in-progress (account + terminal) / review / done / blocked.
Delegation constraint: only **2 non-manual Copilot accounts** (`1`, `2`) -> max **2 parallel subagents**.
`ALEX323jh` = manual/main, never used for delegation.

### Part 0 — Scaffold
#### P0.1 — Repo scaffold
- Status: done (account 2, t4c)
- Deps: none
- Files: `package.json`, `tsconfig.json`, `tsconfig.node.json`, `electron.vite.config.ts`, `vitest.config.ts`, `.eslintrc.cjs`, `.prettierrc`, `.gitignore`, empty `src/{main,preload,renderer,shared}/` stubs
- Accept: `npm install` works; `npm run lint`, `npm run test` (empty pass), `npm run build` succeed; electron dev launches a blank window
- Verify: `npm install; npm run lint; npm run test; npm run build`

#### P0.2 — Shared types, config, logger
- Status: done (account 2, t4d)
- Deps: P0.1
- Files: `src/shared/types.ts`, `src/shared/protocol.ts`, `src/shared/errors.ts`, `src/main/config.ts`, `src/main/util/logger.ts`, `tests/`
- Accept: domain types compile; settings load/save with defaults + merge; logger redacts `Bearer`, `gh*_`, `tid=`
- Verify: `npm run test -- config logger`; `npm run lint`

### Part 1 — Copilot engine (no UI)
#### P1.1 — Copilot token service
- Status: done (account 1, t4f)
- Deps: P0.2
- Files: `src/main/copilot/token.ts`, `tests/token.spec.ts`
- Accept: discover via `GET /copilot_internal/user` (`Authorization: token <gh>`); return the GitHub token as Bearer + `endpoints.api`; classify `oauth`/`pat`/`unknown`; cache 60 min; typed 401/429; 12 tests
- Verify: `npm run test -- token`

#### P1.2 — Copilot upstream client
- Status: done (account 1, t4f)
- Deps: P1.1
- Files: `src/main/copilot/client.ts`, `tests/client.spec.ts`
- Accept: `chatCompletionsStream()` parses SSE `data:`/`[DONE]`; `models()` lists; `userQuota()` parses chat remaining/entitlement; typed errors map 401/402/403/429
- Verify: `npm run test -- client`

#### P1.3 — Encrypted account store + import
- Status: done (account 2, t4g)
- Deps: P0.2
- Files: `src/main/store/accounts.ts`, `tests/accounts.spec.ts`
- Accept: CRUD accounts (name, token encrypted, priority, enabled, manual); cipher injected (fake in tests, `safeStorage` in app); one-time import from `~/.config/copilot-accounts.json` (never overwrites; reports count); tokens never returned to renderer in plaintext
- Verify: `npm run test -- accounts`

#### P1.4 — Router + ledger
- Status: done (account 2, t4g)
- Deps: P1.2, P1.3
- Files: `src/main/router/router.ts`, `src/main/router/ledger.ts`, `tests/router.spec.ts`
- Accept: selects enabled+non-manual by priority then least-remaining% (threshold default 20); skips on cooldown; sticky per conversation key; `report429()` sets cooldown; all-exhausted -> highest remaining + warning; pluggable scoring hook for v2
- Verify: `npm run test -- router`

#### P1.9 — Verify CLI (real proof of the engine)
- Status: done (account 2, t4g)
- Deps: P1.2, P1.3, P1.4
- Files: `scripts/verify-accounts.ts`, `package.json` script `verify`
- Accept: per account: OAuth -> `token OK` + model count + ids + chat %; PAT -> `UNSUPPORTED (PAT cannot call inference)` + chat %; router preview excludes PATs; manual-only -> `Selected: none`; no token printed; exits non-zero only if no inference-capable account succeeds
- Verify: `npm run verify` (manager reviews the real output with the user)

### Part 1.5 — OAuth device flow + PAT policy (added 2026-12-06)
#### P1.10 — GitHub device flow auth service
- Status: done (account 1, t4f)
- Deps: P0.2
- Files: `src/main/auth/deviceFlow.ts`, `tests/deviceFlow.spec.ts`
- Accept: `start()` -> `POST https://github.com/login/device/code` (client_id default `Iv1.b507a08c87ecfe98`, scope `read:user`) returns `{ deviceCode, userCode, verificationUri, expiresIn, interval }`; `waitForToken(start)` polls `POST https://github.com/login/oauth/access_token` (`grant_type=urn:ietf:params:oauth:grant-type:device_code`), handles `authorization_pending` (continue), `slow_down` (interval += 5), `expired_token`/`access_denied` (typed errors), timeout via `expires_in`; returns `{ token, tokenType, scope, login? }` (login via `GET https://api.github.com/user`); injectable fetch/sleep/now; never logs device/token; tests cover all states
- Verify: `npm run test -- deviceFlow`; `npm run lint`; `npm run typecheck`

#### P1.11 — Router skips PAT accounts
- Status: done (account 2, t4g)
- Deps: P1.4
- Files: `src/main/router/router.ts`, `tests/router.spec.ts`
- Accept: `classifyGithubToken(full.token) === 'pat'` accounts are never selected (threshold path and fallback); PAT-only pool -> `ALL_ACCOUNTS_EXHAUSTED`; OAuth/unknown unchanged; tests cover both paths
- Verify: `npm run test -- router`
### Part 2 — Gateway (no UI)
#### P1.5 — Anthropic <-> OpenAI translation
- Status: done (account 1, t4f)
- Deps: P0.2
- Files: `src/main/translate/anthropic.ts`, `tests/translate.spec.ts`, `tests/fixtures/`
- Accept: request map (system, messages, tools, tool_choice, max_tokens, stop); response map (content blocks text/tool_use, stop_reason, usage); SSE event mapping (`message_start`, `content_block_*`, `message_delta`, `message_stop`); "prompt too long" -> Anthropic error shape
- Verify: `npm run test -- translate`

#### P1.6 — OpenAI ingress
- Status: done (account 2, t4g)
- Deps: P1.2, P1.4
- Files: `src/main/server/openai.ts`, `tests/openai.ingress.spec.ts`
- Accept: `POST /v1/chat/completions` (stream + non-stream), `GET /v1/models`; gateway-key auth; failover before first byte; all-429 -> 429/503 with diagnostics
- Verify: `npm run test -- openai.ingress`

#### P1.7 — Anthropic ingress
- Status: done (account 1, t4f)
- Deps: P1.4, P1.5
- Files: `src/main/server/anthropic.ts`, `tests/anthropic.ingress.spec.ts`
- Accept: `POST /v1/messages` streaming SSE Anthropic-format; `POST /v1/messages/count_tokens` estimate; auth; failover before first byte
- Verify: `npm run test -- anthropic.ingress`

#### P1.8 — Server bootstrap
- Status: done (account 2, t4g)
- Deps: P1.6, P1.7
- Files: `src/main/server/index.ts`, `tests/server.spec.ts`
- Accept: fastify factory wires routes + auth hook; `/healthz` + `/status` (accounts/quota/cooldowns, no secrets); `start()/stop()`; configurable port (local bind only) with fallback on conflict
- Verify: `npm run test -- server`

### Part 2.5 — Data plumbing (added after UI gap review)
#### P1.4a — Store: status + usage persistence
- Status: done
- Deps: P1.3
- Files: `src/shared/types.ts`, `src/main/store/accounts.ts`, `tests/accounts.spec.ts`
- Accept: `markStatus` (status/cooldown/lastError) persisted; request accounting via `recordRequest`; token usage removed by P2.10; `setEnabled` sets disabled/unknown.
- Verify: `npx vitest run tests/accounts.spec.ts`

#### P1.8a — Structured request log
- Status: done
- Deps: P1.8
- Files: `src/main/server/requestLog.ts`, `src/main/server/{index,openai,anthropic}.ts`, tests
- Accept: in-memory ring `RequestLogBuffer`; one entry per chat/messages/count_tokens request; `RunningServer.requestLog`; no secrets.
- Verify: `npx vitest run tests/requestLog.spec.ts tests/server.spec.ts`

#### P1.4b — Router/server: wire status + usage
- Status: done
- Deps: P1.4a, P1.8a
- Files: `src/main/router/router.ts`, `src/main/server/{openai,anthropic}.ts`, tests
- Accept: report429 -> cooldown status; reportSuccess -> healthy; every 2xx completion records usage (0/0 if unknown) to the ledger and store.
- Verify: `npx vitest run tests/router.spec.ts tests/server.spec.ts`

#### P2.2a — IPC: requests list
- Status: done
- Deps: P1.8a
- Files: `src/shared/api.ts`, `src/main/ipc.ts`, `src/preload/index.ts`, `src/main/index.ts`
- Accept: `window.wingman.logs.requests(limit?)` returns `RequestLog[]` (newest first, no secrets).
- Verify: `npm run typecheck`; `npm run build`
### Part 3 — Desktop UI
#### P2.1 — Electron main
- Status: done
- Deps: P1.8
- Files: `src/main/index.ts`
- Accept: single-instance lock; window; starts server on ready, stops on quit; errors surfaced
- Verify: `npm run build`; manual launch shows window + `/healthz` OK

#### P2.1a (fix) — App identity
- Status: done
- Deps: P2.1
- Files: src/main/index.ts
- Scope: call app.setName('Wingman') before the single-instance lock and userData so dev and packaged builds share %APPDATA%\\Wingman.
- Verify: smoke creates %APPDATA%\\Wingman\\accounts.json and /status lists 3 imported accounts.

#### P2.2 — Preload + IPC
- Status: done
- Deps: P2.1, P1.3, P1.4
- Files: `src/preload/index.ts`, `src/main/ipc.ts`
- Accept: typed bridge: accounts CRUD, import, settings get/set, status, logs; contextIsolation on, no node in renderer
- Verify: `npm run lint`; manual smoke

#### P2.3 — Renderer scaffold
- Status: done
- Deps: P2.2
- Files: `src/renderer/` (App, nav, theme)
- Accept: views (Dashboard, Accounts, Models/Routing, Usage, Logs, Settings) navigable; sidebar + top bar with Settings gear button; base styling
- Verify: `npm run build`

#### P1.3a (prereq) - tokenKind on AccountPublic
- Status: done
- Deps: P1.3
- Files: src/shared/types.ts, src/main/store/accounts.ts, tests/accounts.spec.ts
- Scope: expose tokenKind ('oauth'|'pat'|'unknown') via classifyGithubToken so the UI can badge PATs as unsupported.
- Verify: vitest accounts; typecheck; lint.

#### P2.4 — Accounts page
- Status: done
- Deps: P2.3
- Files: `src/renderer/pages/Accounts.tsx`
- Accept: unlimited accounts; table (name, login, status, token kind, priority, monthly budget remaining % + bar, enabled); right-click Rename for every account; add via GitHub device flow (show user code + verification URL, poll) OR token paste; PAT accounts shown as unsupported (PAT) and excluded from routing; remove, toggle, reorder priority, set manual/main; import button
- Verify: `npm run lint`; manual smoke

#### P2.5 — Settings page
- Status: done
- Deps: P2.3
- Files: `src/renderer/pages/Settings.tsx`
- Accept: Settings from sidebar; port editable (default 4141, local); gateway key auto-generated on first launch, masked with Show/Hide/Copy/Regenerate (confirm); legacy-key warning; default model mapping; start-with-Windows toggle; threshold %
- Verify: `npm run lint`; manual smoke

#### P2.6 — Logs/Usage page
- Status: done
- Deps: P2.3, P1.8
- Files: `src/renderer/pages/Logs.tsx`
- Accept: monthly budget remaining % per account and aggregate; recent requests (time, endpoint, model, account, status, latency; no token fields); filters; no secrets
- Verify: `npm run lint`; manual smoke

#### P2.7 — Status/health
- Status: done
- Deps: P2.3, P1.8
- Files: `src/renderer/pages/Status.tsx`
- Accept: server running/stopped + port, per-account live health + cooldown + quota %, "Test" button ping; PAT shown unsupported
- Verify: `npm run lint`; manual smoke

#### P2.8 - Dashboard
- Status: done
- Deps: P2.3, P1.8
- Files: `src/renderer/pages/Dashboard.tsx`
- Accept: summary cards (accounts healthy/total over all accounts, aggregate monthly budget remaining % + bar, requests today, active cooldowns); recent requests strip; routing strategy selector; server status visible in top bar; no Gateway card or Tokens today
- Verify: `npm run lint`; manual smoke

#### P2.9 - Models / Routing page
- Status: done
- Deps: P2.3, P1.4
- Files: `src/renderer/pages/Models.tsx`
- Accept: ordered account fallback list (drag to reorder priority); per-model list read-only (enable/disable deferred; open question); strategy selector (v1: least-remaining, priority); per-account monthly budget remaining % (no edit); threshold %
- Verify: `npm run lint`; manual smoke

### Part 3.1 — Post-UI corrections (2026-12-07)
#### P2.10 — Quota-only backend
- Status: done
- Deps: P1.4b, P1.8a
- Files: `src/shared/types.ts`, `src/main/store/accounts.ts`, `src/main/router/*`, `src/main/server/*`, `src/main/config.ts`, tests
- Accept: remove token budgets/usage/request token fields; add `quotaPercent` + `unsupported`; unique rename; keep request counts/status/latency/429.
- Verify: targeted vitest; `npm test`; `npm run lint`.

#### P2.11 — Live health + gateway key + rename IPC
- Status: done
- Deps: P2.10
- Files: `src/shared/{types,api}.ts`, `src/main/{ipc,index,config}.ts`, `src/preload/index.ts`, new `src/main/{health,gatewayKey}.ts`, tests
- Accept: `settings.get` never returns plaintext; auto-key on first launch; legacy warning; reveal/regenerate typed; health on open/add/delete/test; PAT unsupported; rename IPC.
- Verify: gatewayKey/health/accounts vitest; `npm test`; `npm run lint`.

#### P2.12 — Accounts/Models UI corrections
- Status: done
- Deps: P2.11
- Files: `src/renderer/src/pages/{Accounts,Models}.tsx`, `src/renderer/src/components/AddAccountDialog.tsx`, `Accounts.css`, `Models.css`
- Accept: right-click Rename for every account; remove budget edits/fields; show remaining monthly budget %; remove auto token budget UI.
- Verify: `npm run lint`; `npm run typecheck`; `npm run build`.

#### P2.13 — Dashboard/Usage/Logs/Status/Settings corrections
- Status: done
- Deps: P2.11
- Files: `src/renderer/src/pages/{Dashboard,Usage,Logs,Status,Settings}.tsx`, related CSS, `components/{TopBar,RequestLogTable}.tsx`, `App.tsx`
- Accept: remove Gateway card/Tokens today/token columns/budgets; aggregate remaining %; healthy x/all; live health; key Show/Hide/Copy/Regenerate; remove top-bar gear; add Status to nav docs.
- Verify: `npm run lint`; `npm run typecheck`; `npm run test`; `npm run build`.
#### P2.14 — Live verify script sync
- Status: done
- Deps: P2.10
- Files: `scripts/verify-accounts.ts`
- Accept: uses `quotaPercent`/`tokenKind`; no token-budget fields; `npm run verify` passes.
- Verify: `npm run typecheck`; `npm run verify` (names/quotas only).

#### P2.15 — Accounts residual cleanup
- Status: done
- Deps: P2.12
- Files: `src/renderer/src/pages/Accounts.tsx`, `Accounts.css`
- Accept: remove obsolete empty Chat quota column and test-result state; Test/Refresh reload accounts so status + monthly budget update; no duplicate quota UI.
- Verify: `npm run lint`; `npm run typecheck`; `npm run build`.


#### P2.16 — Accounts 6-column table fit
- Status: done
- Deps: P2.15
- Files: `src/renderer/src/pages/Accounts.css`
- Accept: 6-column widths; Actions readable; no horizontal scrollbar at default window.
- Verify: `npm run build`; CDP smoke at 1180x760.

#### P2.17 — API dead-field removal
- Status: done
- Deps: P2.10
- Files: `src/shared/api.ts`
- Accept: `AccountInput` no longer exposes `monthlyTokenBudget`; typecheck/test/lint pass.
- Verify: `npm run typecheck`; `npm test`; `npm run lint`.

#### P2.18 — Dashboard combined monthly-budget card
- Status: done
- Deps: P2.13
- Files: `src/renderer/src/pages/Dashboard.tsx`, `Dashboard.css`
- Accept: remove separate Healthy accounts card; one full-width Monthly budget card; subtitle `Average across H/T healthy accounts with live quota data`; average only healthy accounts with finite quota.
- Verify: `npm run lint`; `npm run typecheck`; `npm run build`; CDP smoke.

#### P2.19 — Theme-matched scrollbars
- Status: done
- Deps: P2.13
- Files: `src/renderer/src/styles.css`
- Accept: dark scrollbar track/thumb in dark theme, light in light theme; no white native bars; applies to page and table scroll areas.
- Verify: `npm run build`; CDP theme smoke.
### Part 4 — Packaging + docs
#### P3.1 — Installer
- Status: done
- Deps: P2.*
- Files: `electron-builder.yml`, `build/` (icons), `package.json` scripts
- Accept: `npm run dist` produces NSIS `.exe`; app installs and launches; server starts
- Verify: `npm run dist`; run built exe

#### P3.2 — README
- Status: done
- Deps: P3.1
- Files: `README.md`
- Accept: build/run; Claude Code `.claude/settings.json` (`ANTHROPIC_BASE_URL=http://127.0.0.1:<port>`, `ANTHROPIC_AUTH_TOKEN=<gateway key>`); ports; model mapping; troubleshooting
- Verify: manual read + follow steps

#### P3.3 — E2E smoke
- Status: done
- Deps: P3.1
- Files: `tests/e2e/fake-upstream.ts`, `tests/e2e/smoke.spec.ts`, `scripts/smoke.ts`
- Accept: fake upstream; start server headless; `/healthz`, `/v1/models`, `/v1/chat/completions`, `/v1/messages` streaming; failover on simulated 429
- Verify: `npm run test:e2e`

### Part 5 — Codex (v1.5)
#### P4.1 — `/v1/responses` translation
- Status: done
- Deps: P1.5
- Files: `src/main/translate/responses.ts`, `src/main/server/responses.ts`, `tests/responses.spec.ts`
- Accept: OpenAI Responses <-> Chat (input/output items, tool calls, streaming events); auth
- Verify: `npm run test -- responses`

#### P4.2 — Codex docs + e2e
- Status: done
- Deps: P4.1
- Files: `README.md` (Codex section), `tests/e2e/codex.spec.ts`
- Accept: documented config; e2e roundtrip through fake upstream
- Verify: `npm run test:e2e`

---

### Part 6 - Release polish + live verification (2026-12-07)
#### P5.1 - App icon + package metadata
- Status: done (account 2 / t57)
- Deps: P3.1
- Files: `build/icon.ico`, `package.json`, `electron-builder.yml`, `README.md`
- Accept: valid Windows icon used by exe/installer; description/author present; no default-icon/metadata warnings; build + dist pass (verified 2026-12-07)
- Verify: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run dist`, inspect `dist\win-unpacked\Wingman.exe`

#### P5.2 - Live Codex verification
- Status: done (2026-12-07; live Codex text + function-call roundtrip verified; command execution blocked by Codex policy)
- Deps: P4.2
- Files: none (verification only)
- Accept: real Codex CLI request through `/v1/responses` with a routable OAuth account; tool-call loop verified (gateway roundtrip; local command execution is subject to Codex policy)
- Verify: `codex exec --json ...` + Wingman request log

#### P5.3 - Code signing
- Status: blocked (needs a code-signing certificate)
- Deps: P5.1
- Files: `README.md`
- Accept: signed installer when certificate is supplied via `CSC_LINK`/`CSC_KEY_PASSWORD`; unsigned build remains explicit otherwise
- Verify: `npm run dist` + `Get-AuthenticodeSignature`
#### P5.4 - Filter unsupported Responses tools
- Status: done (account 2 / t58)
- Deps: P4.1
- Files: `src/main/translate/responses.ts`, `tests/responses.spec.ts`, `tests/e2e/codex.spec.ts`
- Accept: Codex namespace/web_search tools are ignored; only valid function tools reach Copilot; live Codex text request succeeds (verified 2026-12-07)
- Verify: `npm test`, `npm run test:e2e`, `npm run lint`, `npm run typecheck`; then real `codex exec`
### Part 7 - Tray lifecycle (2026-12-07)
#### P6.1 - Hide window to tray and keep API running
- Status: done (account 2 / t59)
- Deps: P5.1
- Files: `src/main/index.ts`, `electron-builder.yml`, `README.md`
- Accept: X/Alt+F4 hides window; process and API stay alive; tray has Show Wingman / Quit Wingman; second launch restores window; Quit stops server (verified 2026-12-07)
- Verify: lint, typecheck, test, build, dist; launch, close window, check process + `/healthz`; relaunch restores window
## 6. Parallelization map (inside a part only)

Constraint: max 2 concurrent subagents (2 non-manual accounts).

```
Part 0:  P0.1 -> P0.2
Part 1:  P1.1 -> P1.2;  P1.3 (parallel with P1.1..P1.2);  then P1.4;  then P1.9
Part 1.5: P1.10 || P1.11
Part 2:  P1.5 (pure, can start early) ; P1.6 || P1.7 ; then P1.8  (P1.6 needs P1.11)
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
- Folder `<project-root>` -> changeable.
- Default port `4141`, local-only (`127.0.0.1`); changeable if busy.
- Single gateway key is enough (single-user) -> v1 supports 1, model allows N later.
- No code signing / no auto-update in v1 -> unsigned installer, SmartScreen warning accepted.
---

## 8. UI specification (FreeLLMAPI-like)

Design goals: clean, modern dashboard; dark theme default with a light toggle; left sidebar navigation;
summary cards with big numbers; sortable tables; status badges; progress bars. The **Monthly budget** (remaining
Copilot chat quota %, from `quota_snapshots.chat.percent_remaining`) is the single most prominent metric.

### Global layout
- Left sidebar (collapsible): Wingman logo; nav: Dashboard, Accounts, Models/Routing, Usage, Status, Logs, Settings.
  Bottom: app version + server status pill (e.g. "Running :4141" / "Stopped").
- Top bar: current page title; global health (healthy accounts x/y); live gateway status (port); primary action
  "Add account". No Settings gear (Settings is in the sidebar).
- Live refresh: account health/quota update every few seconds; show "last checked" timestamp.
- No token counts or token budgets anywhere: Copilot exposes only a remaining quota percentage.

### Status vocabulary
healthy (green) / cooldown (amber) / exhausted (red) / disabled (gray) / error (red outline) /
unknown (gray) / unsupported (PAT, red). Each account row shows its status badge.

### Pages
1. **Dashboard**
   - Cards: Accounts healthy/total (total = all accounts; manual included; PAT unsupported, not healthy);
     **Monthly budget** (aggregate average remaining % + bar); Requests today; Active cooldowns.
   - No Gateway card (top bar shows it) and no Tokens today.
   - Routing strategy selector (least-remaining / priority).
   - Recent requests table (last 5): time, endpoint, model, account, status, latency. No tokens.
2. **Accounts**
   - Table: Enabled | Account | Status | Priority | **Monthly budget** (remaining % + bar) | Actions.
   - Actions: Test, Set as main (manual), Remove. Right-click any row -> Rename (trimmed, non-empty, unique;
     never touches the token). Existing actions stay.
   - Add account: device flow or token paste; PAT shown "Unsupported (PAT)" and never routed; no token budget field.
   - Import from `~/.config/copilot-accounts.json` (reports added/skipped, no overwrite).
3. **Models / Routing**
   - Ordered account fallback (drag or up/down = priority); strategy, sticky, threshold %, cooldown.
   - Monthly budget remaining % per account (read-only; no budget edit).
   - Per-model list read-only in v1 (enable/disable deferred; open question).
4. **Usage**
   - **Monthly budget**: aggregate average remaining % + bar; per-account remaining % + bar.
   - Requests today, 429 count; status/latency. No input/output token counters.
5. **Logs**
   - Request table: time, endpoint, model, account, status, latency. No token columns.
   - Filters: account, status, endpoint. 429 count visible; row details optional.
6. **Status**
   - Gateway running/stopped + port + base URL.
   - Per-account live health, cooldown countdown, monthly budget remaining %, last checked/error; Test button.
   - PAT shown unsupported. Health is checked on app open, add, delete, and Test.
7. **Settings**
   - Server: port (default 4141, local-only `127.0.0.1`), copy URL, restart hint.
   - Gateway key: auto-generated on first launch (`wingman-` + 32 random chars), masked by default;
     Show/Hide, Copy, Regenerate (confirm: old clients stop working). A legacy key not starting with `wingman-`
     is never replaced silently; show a warning so the user can regenerate. Plaintext is fetched only on
     explicit Show/Copy via typed IPC and is never logged.
   - Routing: strategy, threshold %, sticky; default model; start with Windows.
   - No default or per-account token budget.

### Monthly budget (definition)
- Source: GitHub `copilot_internal/user` -> `quota_snapshots.chat.percent_remaining` (the field already mapped to
  `Quota.chatRemainingPercent`). This is **remaining** quota, not consumed tokens.
- Per account: show remaining % + progress bar. PAT accounts show their quota read-only and status unsupported.
- Aggregate: arithmetic mean of remaining % across accounts that have a live quota reading.
- Router: selects on Copilot chat quota % only; no token-budget headroom ramp and no token accounting.
- No monthly token usage is tracked or persisted.

### FreeLLMAPI parity map
- "Keys" -> Accounts.
- "Fallback chain" -> Models/Routing.
- "Usage" -> Usage (Monthly budget remaining % headline).
- "Logs" -> Logs.
- Routing strategies -> v1 subset (least-remaining, priority); v2 adds scoring.
- Unified key -> Gateway key.

### Behavior / safety
- Confirm dialogs for delete and key regeneration.
- Secrets masked; plaintext key never in `settings.get`, never in Logs.
- Keyboard focus + tooltips; empty states with a clear "Add account" call to action.

---

## 9. Protocol correction (2026-12-06) — IMPORTANT

Live testing proved:
- `/copilot_internal/v2/token` is dead (404). The real flow is `copilot_internal/user` -> `endpoints.api`
  -> `Bearer <githubToken>` directly. (P1.1 rewritten accordingly.)
- **PATs are unusable for inference.** The user's accounts `1` and `2` are `github_pat_` and get HTTP 400
  "Personal Access Tokens are not supported for this endpoint". Only the manual account `ALEX323jh` (`gho_`)
  works for real chat/models.
- The Copilot CLI itself only has `ALEX323jh` logged in (`~/.copilot/config.json`), so the multi-account
  skill likely always used that OAuth token regardless of the PAT env vars.

### Decision (2026-12-06)
- Chosen: **device flow inside Wingman**. P1.10 implements the main-process service; P2.4 wires the "Add account"
  modal (user code + verification URL + polling).
- PAT accounts (`1`, `2`) are **kept in the store and shown as "unsupported (PAT)"**; they are never routed
  (P1.11 enforces this). Users can replace them with OAuth tokens later.
- Default OAuth client id: `Iv1.b507a08c87ecfe98` (public VS Code app; device flow, no secret). A dedicated
  OAuth App can be substituted later via settings.

### Environment note (2026-12-06)
- npm 12 blocks install scripts via its `allowScripts` policy, so the Electron binary was missing. Fixed by
  extracting the cached `electron-v39.2.7-win32-x64.zip` into `node_modules/electron/dist` and writing
  `path.txt` = `electron.exe`. `electron --version` now returns `v39.2.7`. Re-apply if `node_modules` is reinstalled.

---

## 10. UI redesign from approved Stage 1-5 (2026-12-09)

### 10.1 Goal and scope
Re-implement the renderer UI from the approved files in
`<legacy-project>` while preserving every existing workflow:
Dashboard, Accounts, Models, Usage, Logs, Status, Settings, Add account (device flow + paste),
Rename, Remove, tray lifecycle and all current API calls.

- Source of truth: the five `wingman-stageN.html` files show the visual result; the five
  `wingman-stageN-spec.md` files give exact values. If they disagree, the spec wins.
- Design files are read-only. Do not copy sample data, preview state selectors, device-flow
  sample code, `Last 4` captions, or illustrative values.
- Use only Stage 1 CSS token names. No `--border-strong`, `--surface-hover`, or invented tokens.
- UI copy is English and must match the design HTML/spec exactly.
- Bundle Inter variable locally as `.woff2`; no CDN or remote runtime assets.
- Desktop only: verify both themes at 1200x800 and 900x600. No mobile reflow; wide tables scroll.
- Every status includes written text, never color alone.
- Focus rings are 2px with 2px offset; honor `prefers-reduced-motion`.

### 10.2 Decisions locked by user (2026-12-09)
1. Renderer-only wiring changes are allowed where the design requires them: Remove modal instead of
   `window.confirm`, theme applied on Save, port validation 1-65535, `/v1/responses` log filter,
   auto-refresh live indicator, and the "Unsaved changes" label. Do not change main-process behavior,
   IPC contracts, shared API/types, backend routing or persistence.
2. Keep one `manual` flag. Render one checkbox labelled "Manual/main account"; do not add a separate
   data-model `main` flag in this redesign.
3. Remove the Status header "Test account" button entirely. Keep only the per-row Test action.
4. Keep Default model as a text input; do not hardcode a model select.
5. Preserve the existing right-click context menu and its Rename result. Do not replace it with a
   direct modal; only restyle the menu if needed.
6. Theme applies on Save (not immediately on change). Apply the loaded theme on Settings load and
   after a successful save.
7. Create branch `redesign-ui` and a baseline commit before Stage 1, then one commit per stage.

### 10.3 Non-goals
- No new product features, pages, routes, API endpoints, settings, providers or model controls.
- No backend, protocol, router, storage, IPC or shared-type changes.
- No tray behavior changes. No packaging/signing work in this redesign.
- No redesign outside the five approved stages.

### 10.4 Redesign conventions
- Work in `<project-root>`; Windows, PowerShell 5.1.
- Keep tasks small; do not refactor unrelated code. Never touch `.env`, credentials or `.briefs`.
- Read the relevant stage spec and matching HTML before editing.
- Preserve handlers and API calls; move markup/classes only unless a locked decision requires renderer
  behavior.
- Do not change tests to hide failures. Update a test only for an approved UI label/structure change,
  and state why.
- Automated checks per task: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.
  Run `npm run test:e2e` after shell/navigation/dialog changes and at the final stage.
- Visual check per stage: `npm run dev`, dark+light at 1200x800 and 900x600, no console errors.

### 10.5 Task list

#### R0.1 - Step 0 audit - done
Status: done (2026-12-09). UI-action-to-handler matrix and conflicts recorded; no code changed.

#### R0.2 - Baseline branch and commit - done
Depends: plan approval. Files: Git metadata only.
Steps: inspect status/diff; confirm `.env`, credentials, `node_modules`, `out`, `dist`, `.briefs` are
excluded; create branch `redesign-ui`; commit current state as `chore: baseline before UI redesign`.
Acceptance: branch exists; baseline includes current app source/docs; clean tree; no secret/generated
dependency directory committed.
Verify: `git branch --show-current`, `git status --short`, `git log -1 --oneline`, `git ls-files`.
Owner: manager (Git only, no application code).

#### R1 - Stage 1 tokens, fonts and shell - done (account 1 / t64-t66)
Depends: R0.2. Implementation complete. Copilot Fusion worked after CLI update to 1.0.124. Automated checks pass; visual checks at 1200x800 and 900x600, dark and light, all routes, no console errors. Commit: `feat(ui): stage 1 shell and tokens`. Files: `src/renderer/src/styles.css`, `App.tsx`, `components/TopBar.tsx`,
`main.tsx`, local font assets/package entry, shell-only CSS. Do not touch pages, main, preload,
shared API/types or tests.
Requirements: exact Stage 1 tokens/type/spacing/radii; local Inter variable; 62px topbar with brand,
six horizontal tabs, gateway pill and gear; gear opens Settings; Add account not in topbar; 1100/950px
and 600-650px height rules; 2px focus; reduced motion; no card gradients/shadows.
Acceptance: shell matches Stage 1; all routes render; page logic unchanged; both themes/sizes.
Verify: lint, typecheck, `npm test`, build, `npm run dev` visual/console check.
Commit after review: `feat(ui): stage 1 shell and tokens`.

#### R2 - Stage 2 shared components - done (account 1 / t67; fix account 2 / t68)
Depends: R1. Files: `components/ui.tsx`, `components/Modal.tsx`, `styles.css`, new shared component/CSS.
Do not touch page behavior, main/preload/shared API or tests.
Requirements: buttons/icon buttons, badges with dot+text, toggles, quota bars, inputs/selects, dense
tables, skeletons, notices, native-dialog modals per Stage 2. Keep accessible names/native disabled.
No review canvas as product screens.
Acceptance: shared primitives match the spec; existing pages compile/render; focus/disabled/loading/
reduced-motion correct.
Verify: lint, typecheck, `npm test`, build, `npm run dev` both themes.
Reviewed: automated checks passed; visual checks at 1200x800 and 900x600, dark and light; Accounts/Models/Usage/Settings render; Add account and Rename dialogs open, trap focus and return focus; no console errors.

#### R3a - Stage 3 Dashboard - done (account 1 / t69)
Depends: R2. Files: `pages/Dashboard.tsx`, `Dashboard.css`, `components/RequestLogTable.tsx/.css`.
Do not touch Accounts/dialogs, other pages, main/preload/shared API or tests.
Requirements: Stage 3 layout, budget card, stat cards, routing card, recent table with exact widths;
preserve refresh/auto-refresh/strategy save; skeletons, empty and error/Retry.
Acceptance: 1200/900 sizes; table scrolls; quota percentage visible; labels not color-only; handlers
unchanged.
Verify: lint, typecheck, `npm test`, build, `npm run dev` both themes/sizes.
Reviewed: automated checks; 1200x800/900x600 dark+light visuals; card density and 2xx status fix; no console errors.

#### R3b - Stage 3 Accounts and dialogs - done (account 2 / t6b)
Depends: R2. Files: `pages/Accounts.tsx`, `Accounts.css`, `components/AddAccountDialog.tsx`,
`components/Modal.tsx` if needed. Do not touch Dashboard/other pages, main/preload/shared API or tests.
Requirements: Accounts table/actions order; preserve Enabled/Priority/Test/main-star/Remove/Import/
Refresh quotas; one "Manual/main account" checkbox; preserve context-menu Rename; replace
`window.confirm` with Remove dialog; device-flow starting/waiting/success/error+Retry and copy;
paste form Show/Hide. Status labels from Stage 2.
Acceptance: all existing actions work; remove/cancel/rename validation/error paths preserved; dialogs
trap/return focus; both themes/sizes.
Verify: lint, typecheck, `npm test`, build, `npm run test:e2e`, `npm run dev`.
Commit Stage 3 after R3a+R3b: `feat(ui): stage 3 dashboard and accounts`.
Reviewed: automated checks incl. e2e; 1200x800/900x600 dark+light visuals; Accounts row density, dialogs, context menu and focus fix; no console errors.

#### R4a - Stage 4 Models - done (2026-12-12, 4fc331d)
Depends: R3a/R3b. Files: `pages/Models.tsx`, `Models.css`. Do not touch other pages/shared API/tests.
Requirements: Stage 4 layout; header Refresh+Save routing; routing card; fallback rows; drag and
up/down; priority, read-only budget, threshold, Show/Hide model chips; empty/loading/error.
Preserve save/reorder/model-list handlers.
Acceptance: 900px scroll; chips wrap; keyboard up/down; labels; no extra logic.\nReviewed: lint/typecheck/test/build/e2e pass; 1200x800 and 900x600 dark+light; 4-column routing retained; sticky state visible; row labels normal case; chips wrap and grow rows; no overlap.
Verify: lint, typecheck, `npm test`, build, `npm run dev`.

#### R4b - Stage 4 Usage - done (2026-12-12, 4fc331d)
Depends: R3a/R3b. Files: `pages/Usage.tsx`, `Usage.css`. Do not touch other pages/shared API/tests.
Requirements: Stage 4 summary and remaining-quota rows; preserve refresh; explicit "Unknown" with no
bar; skeletons/empty/error+Retry. Summary stacks at <=950px; rows scroll.\nReviewed: lint/typecheck/test/build/e2e pass; 1200x800 and 900x600 dark+light; token badge moved into name cell; status no longer overlaps bar; Unknown has no bar; Today metrics and summary stack match the prototype.
Verify: lint, typecheck, `npm test`, build, `npm run dev`.
Commit Stage 4 after both: `feat(ui): stage 4 models and usage`.

#### R5a - Stage 5 Logs - done (2026-12-12; account 1 / t6x)
Depends: R4a/R4b. Files: `pages/Logs.tsx`, `Logs.css`, `RequestLogTable.tsx/.css` if needed.
Do not touch other pages/shared API/tests.
Requirements: Stage 5 filters/summary/columns; live auto-refresh indicator; add `/v1/responses`
endpoint; loading/empty/error+Retry; preserve 10s refresh. No prototype selector.
Verify: lint, typecheck, `npm test`, build, `npm run dev`.
Reviewed: e657f9f; lint/typecheck/105 tests/build/e2e pass; 1200x800 and 900x600 dark+light;
filters/counts/live indicator/table scroll verified; no console errors.

#### R5b - Stage 5 Status - done (2026-12-12; account 2 / t6y)
Depends: R4a/R4b. Files: `pages/Status.tsx`, `Status.css`. Do not touch other pages/shared API/tests.
Requirements: Stage 5 gateway/counts, Copy base URL in header and card, eight-column health table,
per-row Test states, empty/unavailable/Retry. Remove header "Test account" entirely.
Acceptance: copy works; per-row pending/success/error labels; 900px scroll; no header Test; polling
preserved.
Verify: lint, typecheck, `npm test`, build, `npm run dev`.
Reviewed: e657f9f; lint/typecheck/105 tests/build/e2e pass; 1200x800 and 900x600 dark+light;
two-card summary, exact column widths, per-row short success, no header Test; no console errors.

#### R5c - Stage 5 Settings - done (2026-12-12; account 1 / t71)
Depends: R5a/R5b. Files: `pages/Settings.tsx`, `Settings.css`. Do not touch other pages/shared API/
main/preload/tests.
Requirements: header Reset/Save + Unsaved changes; Gateway/Routing/App cards with 210px label column;
all fields/actions; port 1-65535; theme on Save; default model text input; legacy warning; notices.
Acceptance: load/reset/save, key controls, theme-on-save, restart hints, unsaved state; no backend/IPC
changes; both themes/sizes.
Verify: lint, typecheck, `npm test`, build, `npm run test:e2e`, `npm run dev`.
Reviewed: e657f9f; lint/typecheck/105 tests/build/e2e pass; theme-on-save verified (draft light stayed
dark until Save), Reset restored 4141/dark, invalid port 0 shows labeled error; computed row 210px/155px,
cards 17px 19px/r7, inputs 34px; 1200x800 and 900x600 dark+light; no console errors.
Commit Stage 5: e657f9f `feat(ui): stage 5 logs status settings`.

### 10.6 Parallelization map
- R0.2 -> R1 -> R2 sequential.
- After R2: R3a + R3b in parallel (disjoint files), max two agents.
- After Stage 3 review: R4a + R4b in parallel.
- After Stage 4 review: R5a + R5b in parallel; R5c follows.
- Do not start a stage before the previous stage passes automated checks and user visual review.
- Serialize tasks that touch `styles.css` or the same shared component.

### 10.7 Risks and open questions
- Visual fidelity is manually reviewed; user review is the visual gate.
- Stage 1 handoff says "change only markup/styles"; locked 10.2 decisions permit only the small
  renderer changes listed there.
- Separate Manual/Main cannot both map to current schema; one flag/one combined checkbox is locked.
- Port 1-65535 is UI validation only; privileged ports may still fail at runtime.
- Theme-on-save must not leave a preview theme after Reset or failed save.
- Close Wingman before rebuild if output files are locked; do not kill unrelated processes.
- Worktree has untracked source; baseline commit is required before Stage 1.

### 10.8 Stage 6 - Release handoff (2026-12-13)
- R6a - Settings gear icon - done (`83aeded`). Replaced the ambiguous Settings SVG with a clear
  Lucide-style gear; preserved `aria-label`, `title`, `aria-pressed`, and click behavior. Visual
  review passed at 1200x800; lint/typecheck/build passed.
- R6b - GitHub publication - done. `ALEX323jh/wingman-proxy` is public. Sensitive-data audit found
  no high-confidence secrets in tracked files or history; local user paths were removed from PLAN;
  `.env`, `node_modules`, `out`, `dist`, and `.briefs/` are ignored.
- R6c - Windows installer - done. Rebuilt after the gear change with `npm run dist`:
  `dist/Wingman-0.1.0-Setup.exe`, 104,994,616 bytes, SHA256
  `031D6F56E51AF2B53EF15B0CDF6956BFAB9029748F6CD4E59B2757DFCC7D9DAE`.
  NSIS x64, version 0.1.0, unsigned (`NotSigned`); SmartScreen warning expected.
- R6d - GitHub Release - done. Public release `v0.1.0` at
  `https://github.com/ALEX323jh/wingman-proxy/releases/tag/v0.1.0` with installer, ZIP, blockmap,
  and `latest.yml`.

#### Stage 6 verification
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e` passed before
  packaging; installer packaging completed successfully.
- App must be closed before rebuilding; the dev review process on port 9222 was stopped.

### 10.10 Stage 7 - Public repo and Scoop (2026-12-13)
- S7a - ZIP target and release artifact - done (account 1 / t73). Added x64 ZIP target and
  `dist:scoop`; built `Wingman-0.1.0-win-x64.zip` (136,257,631 bytes, SHA256
  `F066FF66B1EB866D68FD6DD5A5D935A27045B0BA2306C7D400AD4E39A266DA74`) and preserved the NSIS
  installer. ZIP root contains `Wingman.exe` and `resources/`. Lint/typecheck passed.
- S7b - Public repository - done. Re-audited tracked files and full history for secrets/local paths,
  then made `wingman-proxy` public.
- S7c - GitHub release v0.1.0 - done. Tagged and published with the NSIS installer, x64 ZIP,
  blockmap, and `latest.yml`.
- S7d - Scoop bucket - done (account 1 / t74). Created public
  `https://github.com/ALEX323jh/scoop-wingman` with `bucket/wingman.json`; app README includes Scoop
  install commands.
- S7e - Verification - review. Manifest JSON, hash, HTTP 200 for the release ZIP, and ZIP root were
  verified. An actual `scoop install wingman` was not run because Scoop is not installed locally.

#### Stage 7 rules
- No secrets, tokens, certificates, `.env` files, or local user paths in the public repo.
- Keep the existing NSIS user flow; Scoop is an additional distribution channel.
- The app stays unsigned until a code-signing certificate is configured.