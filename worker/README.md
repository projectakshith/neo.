# Neo Cloudflare gateway

Neo runs as an OpenAI-compatible API on Cloudflare Workers. Local model routes are not exposed. The Worker uses two independent bearer keys: a client key for harness requests and an admin key for changing provider credentials.

## API

Set the harness base URL to `https://<worker-host>/v1` and its API key to `NEO_CLIENT_API_KEY`.

- `GET /v1/models`
- `GET /v1/models/{model}`
- `POST /v1/chat/completions` with streaming or unary responses

Every inference route requires `Authorization: Bearer <client-key>`. Admin routes require `Authorization: Bearer <admin-key>` and reject the client key:

- `GET /v1/admin/providers` reports configured providers and field names only.
- `PUT /v1/admin/providers/{provider}/credentials` adds or replaces credentials. Send a JSON object, for example `{"apiKey":"..."}` or OAuth fields such as `{"accessToken":"...","refreshToken":"...","expiresAt":...}`.
- `DELETE /v1/admin/providers/{provider}/credentials` removes a provider credential.

The supported provider IDs are `openrouter`, `groq`, `bazaarlink`, `nvidia`, `orcarouter`, `electronhub`, `numes`, `zro`, `opencode`, `antigravity`, `codex`, and `claude`. Credential response bodies never echo credential values. Do not put admin requests in a browser or frontend.

Credential fields by type:

| Provider type | JSON fields |
| --- | --- |
| API key | `{"apiKey":"..."}` or `{"apiKeys":["...","..."]}` |
| Codex OAuth | `accessToken`, `refreshToken`, `accountId`, `expiresAt` (Unix milliseconds) |
| Claude OAuth | `accessToken`, `refreshToken`, `expiresAt` (Unix milliseconds); optional `subscriptionType` |
| Antigravity OAuth | `accessToken`, `refreshToken`, `expiry` (ISO time) or `expiresAt` (Unix milliseconds), `clientId`, `clientSecret` |
| OpenCode OAuth | `access`, `refresh`, `expires` (Unix milliseconds), `server`, optional `orgId` |

For OAuth updates, include a refresh token and expiration when available; the vault saves rotated tokens after refresh. A `PUT` replaces that provider's complete credential object, so include all fields it needs to keep authenticating.

## Credential storage

The `CredentialVault` Durable Object stores provider credentials using AES-256-GCM encryption. `NEO_VAULT_ENCRYPTION_KEY` is a separate 32-byte random key held as a Worker secret. Keep a recovery copy of that key: if it is lost, stored credentials cannot be decrypted. Google, Codex, and Claude OAuth records with a refresh token are renewed near expiry; refreshed tokens are written back to the vault before being returned. To avoid interrupting other providers, an expired OAuth record whose refresh fails is retained and that provider may fail until its credential is repaired.

Never include credentials in source control, logs, screenshots, shell arguments, or chat. Worker logs omit prompts, authorization headers, and upstream error bodies. Chat bodies are limited to 20 MiB, admin payloads to 64 KiB, and CORS is not enabled.

## Local development

1. Run `npm install` in this directory.
2. Copy `.dev.vars.example` to `.dev.vars`, generate three separate secrets, and replace the placeholders. Encode 32 random bytes as base64 for the vault key.
3. Run `npm run dev`.

Local provider credentials can be added through the same admin API. Do not point the Worker at the repository's `.env` file.

The deployment created `neo-harness.env` for harnesses and a separate `neo-admin.json` for credential management and vault recovery. Keep both private. To move credentials from this Mac after deployment, run `NEO_WORKER_URL=https://<worker-host> NEO_ACCESS_FILE=/secure/path/neo-admin.json node worker/scripts/import-local-credentials.mjs` from the Neo repository root. The importer reads existing local env/auth stores and macOS Keychain entries, sends only discovered providers over HTTPS, and prints provider names without secret values.

To add or replace one provider credential, send a `PUT` with an object body:

```sh
curl -X PUT "$NEO_BASE_URL/admin/providers/groq/credentials" \
  -H "Authorization: Bearer $NEO_ADMIN_API_KEY" \
  -H "Content-Type: application/json" \
  --data-binary @provider-credentials.json
```

Use `DELETE` on the same path to remove a provider, or `GET $NEO_BASE_URL/admin/providers` to see which providers are configured. Load `NEO_BASE_URL` from the admin file's `baseUrl` and `NEO_ADMIN_API_KEY` from its `adminApiKey` field.

## Deploy

Use the authenticated `cf` CLI for the intended Cloudflare account. Install `NEO_CLIENT_API_KEY`, `NEO_ADMIN_API_KEY`, and `NEO_VAULT_ENCRYPTION_KEY` as Worker secrets before serving traffic. The inference key and admin key must be different. Keep a secure local copy of all three; only the two bearer keys are needed by clients or administration.
