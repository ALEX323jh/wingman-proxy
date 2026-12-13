# Wingman

Wingman is a local-only Windows Electron app and Fastify gateway that pools GitHub Copilot accounts behind OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages-compatible endpoints. It includes a dark interface for account management, quota-aware routing and failover, usage visibility, and gateway-key protection.

## Requirements

- Windows 10 or Windows 11, x64
- Node.js 20 or newer for development
- A GitHub Copilot account with an OAuth token

## Quick start

1. Run `dist\Wingman-0.1.0-Setup.exe`.
2. If Windows SmartScreen appears, confirm that you want to run the unsigned installer. The app is unsigned in v1.
3. On first launch, Wingman generates a gateway key for local API access.
4. Open **Accounts** (or use **Add account** in the top bar) and choose device flow or token.
5. The gateway listens on `127.0.0.1:4141` by default.

Closing the Wingman window hides the app to the system tray; the API keeps running. To stop Wingman completely, use **Quit Wingman** from the tray menu.

## Install with Scoop

```powershell
scoop bucket add wingman https://github.com/ALEX323jh/scoop-wingman
scoop install wingman
scoop update wingman
```

The current build is unsigned, so Windows SmartScreen may warn before the app runs.

## Development

```powershell
npm install
npm run dev
npm test
npm run lint
npm run typecheck
npm run build
npm run dist
```

- `npm run dev` starts the Electron app in development mode.
- `npm test` runs the Vitest suite.
- `npm run lint` runs ESLint.
- `npm run typecheck` checks TypeScript without emitting files.
- `npm run build` produces the Electron/Vite build under `out/`.
- `npm run dist` builds the app and packages the Windows NSIS installer at `dist\Wingman-0.1.0-Setup.exe`.

## Accounts

Wingman supports GitHub OAuth tokens beginning with `gho_` or `ghu_`. OAuth accounts added through device flow can call inference.

Personal access tokens beginning with `github_pat_` or otherwise in a PAT format are shown as **Unsupported**. PAT accounts cannot call inference through Wingman.

Manual or main Copilot accounts are not automatically selected or routed. Enable supported accounts and configure them from the Accounts view:

- Right-click an account to rename it.
- Use account controls to enable or disable it.
- Remove an account you no longer want stored.
- Set account priority.
- Review quota health, cooldown state, and the last check or error.

## Gateway key

Open **Settings -> Gateway key** to manage local API authentication:

- **Show** reveals the key.
- **Hide** conceals the key.
- **Copy** copies the key to the clipboard.
- **Regenerate** creates a new key.

After regeneration, existing clients stop authenticating until they are configured with the new key. Never share the gateway key or commit it to source control.

## Claude Code setup

Create or edit `.claude/settings.json` in the project:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:4141",
    "ANTHROPIC_AUTH_TOKEN": "<gateway key>"
  }
}
```

You can alternatively set the environment variables in your shell:

```powershell
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:4141"
$env:ANTHROPIC_AUTH_TOKEN="<gateway key>"
```

## OpenAI-compatible clients

Configure an OpenAI-compatible client with:

```text
baseURL = http://127.0.0.1:4141/v1
apiKey  = <gateway key>
model   = <a model ID returned by GET /v1/models>
```

For example:

```text
http://127.0.0.1:4141/v1/chat/completions
```

Fetch available model IDs from `GET /v1/models`, then configure the client with one of those IDs.

## Codex CLI

Put this provider configuration in the user-level Codex config at
`~/.codex/config.toml` (`%USERPROFILE%\.codex\config.toml` on Windows):

```toml
model = "gpt-4o"
model_provider = "wingman"

[model_providers.wingman]
name = "Wingman"
base_url = "http://127.0.0.1:4141/v1"
env_key = "WINGMAN_GATEWAY_KEY"
wire_api = "responses"
```

Use the user-level config, not project-local `.codex/config.toml`: Codex ignores provider keys in the project-local file.

Set the gateway key in the same shell before launching Codex:

```powershell
$env:WINGMAN_GATEWAY_KEY="<gateway key>"
codex
```

- `model` must be an ID returned by `GET /v1/models`; `gpt-4o` is only an example.
- `base_url` must include `/v1`; Wingman's route is `/v1/responses`.
- `wire_api = "responses"` is required because the current Codex CLI supports the Responses wire API.
- Codex sends `Authorization: Bearer <gateway key>`. After regenerating the gateway key, restart Codex with the new environment value.
- Codex may log `Model metadata for <model> not found` for custom providers; this is a Codex warning and requests still work.
- Supported: text input/output, streaming, function tools and tool calls, multiple turns, and usage.
- Images and other non-text input return HTTP 400.
- Reasoning summaries are not emitted.
- Built-in provider tools such as web search and file search are not forwarded.
- `previous_response_id` is not implemented, so send the full input history for each turn.

This documents the Codex configuration supported by Wingman; it does not claim full Codex or official OpenAI compatibility.

## API endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/v1/models` | List available models |
| `POST` | `/v1/chat/completions` | OpenAI-compatible chat completions |
| `POST` | `/v1/responses` | OpenAI Responses-compatible translation for Codex |
| `POST` | `/v1/messages` | Anthropic-compatible messages |
| `POST` | `/v1/messages/count_tokens` | Count Anthropic message tokens |

Chat completions, Responses, and messages support streaming responses using server-sent events (SSE) and tool calls where the underlying model supports them.

Authenticate requests with either:

```text
Authorization: Bearer <gateway key>
```

or:

```text
x-api-key: <gateway key>
```

## Routing and quota

Wingman selects accounts using priority and least-remaining quota. Quota-health thresholds, sticky account selection, and cooldown periods help avoid unhealthy accounts.

If an account fails or reaches a quota limit, Wingman attempts failover before the first response byte. This means clients may continue on another healthy account for a new streaming or non-streaming request.

**Monthly budget** represents the remaining Copilot chat quota percentage, not a token count. The dashboard average is calculated only across healthy accounts.

## Logs, status, and usage

The Status and Usage views show the request log, HTTP 429 responses, account cooldowns, and the last error or quota check for each account. Wingman does not report or store token counts.

## Troubleshooting

### Port 4141 is busy

Wingman falls back to an available local port and shows the live port in the top bar. Update your client configuration with the port currently shown there.

### 401 Unauthorized

Confirm that the client is sending the current gateway key with `Authorization: Bearer` or `x-api-key`. Regenerating the key invalidates the previous key.

### PAT is unsupported

Remove or replace a `github_pat_` or other PAT-style account with an OAuth account obtained through the in-app device flow. PATs cannot call inference through Wingman.

### Manual account is not selected

Manual and main accounts are not routed automatically. Add and enable a supported OAuth account instead.

### 429 or account cooldown

Reduce request load and wait for the account cooldown to expire. Review quota health and the last error in the account status view. Wingman can fail over to another healthy account.

### Windows SmartScreen warning

This is expected in v1 because the installer is unsigned. Only continue when the installer is one you intentionally obtained.

## Security and limitations

- Wingman is a local-only gateway.
- Protect the generated gateway key because it authorizes access to the local API.
- Wingman sends no telemetry.
- Wingman relies on reverse-engineered Copilot use, which may violate GitHub or Copilot terms of service and may risk account suspension.
- v1 has no code signing or automatic updates.
- macOS and Linux are not supported; Wingman is Windows-only.

## Release signing

The v1 installer is unsigned, so Windows SmartScreen will warn users when they run it. To sign a release, provide a code-signing certificate to electron-builder with `CSC_LINK` and `CSC_KEY_PASSWORD` in the build environment.

Never commit the certificate or password. Do not put real credential values in this README. The current build is not signed.