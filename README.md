# Neo

An OpenAI-compatible API gateway for hosted and local model providers.

Neo routes OpenAI-compatible chat completion requests (`/v1/chat/completions`) to supported providers and returns streaming or unary responses:

* **Antigravity**: Direct connection to Google's internal Cloud Code Private API (`daily-cloudcode-pa.googleapis.com` / `cloudcode-pa.googleapis.com`) serving **Claude Opus 4.6 (Thinking)**, **Claude Sonnet 4.6**, and **Gemini 3.8 Flash** without wrapping the `agy` CLI binary.
* **Local Models**: Direct streaming proxy to local Ollama instances (`http://127.0.0.1:11434`).
* **Cloud Models**: Direct pass-through to OpenRouter and custom OpenAI-compatible providers.
* **Free model routes**: BazaarLink's OpenAI-compatible API, including DeepSeek V4 Flash and its dynamic free-model router.
* **NVIDIA NIM**: NVIDIA API Catalog models through its OpenAI-compatible inference endpoint.
* **Electron Hub and Numes**: Account-scoped OpenAI-compatible model catalogs with provider-qualified model IDs.
* **ZRO**: Free daily DeepSeek V4.1 Flash through an allowlisted OpenAI-compatible route.

---

### Quickstart

```bash
# install dependencies & build
npm install
npm run build

# launch proxy router
npm run dev
# or start standalone server
npm start
```

Default listen address: `http://127.0.0.1:8787`

Logs use colored, structured key-value lines with request IDs, status codes, and durations. Set `NEO_LOG_LEVEL=debug|info|warn|error` to change the log threshold; the default is `info`. Set `NEO_LOG_FORMAT=json` for JSON Lines output.

### API Endpoints

* `GET /health` — Service health and status.
* `GET /v1/models` — Aggregated list of available models across all providers.
* `POST /v1/chat/completions` — Standard OpenAI ChatCompletions endpoint supporting both Server-Sent Events (`stream: true`) and unary responses (`stream: false`).

### Routing Rules

Neo automatically inspects the `model` parameter:

| Model Pattern | Target Adapter | Description |
|---|---|---|
| `claude-opus-4-6-thinking` | **Antigravity** | Claude Opus 4.6 with reasoning via Cloud Code |
| `claude-sonnet-4-6` | **Antigravity** | Claude Sonnet 4.6 via Cloud Code |
| `gemini-3.8-flash-high` | **Antigravity** | Gemini 3.8 Flash (High) |
| `gemini-3.1-pro-high` | **Antigravity** | Gemini 3.1 Pro (High) |
| `gpt-oss-120b-medium` | **Antigravity** | GPT-OSS 120B (Medium) |
| `agy/*` / `antigravity/*` | **Antigravity** | Explicit Antigravity prefix routing |
| `local/*` / `ollama/*` | **Local (Ollama)** | Local models on `127.0.0.1:11434` |
| `qwen*` / `llama*` / `deepseek-r1*` | **Local (Ollama)** | Local model auto-detection |
| `cloud/*` / `openrouter/*` | **Cloud** | OpenRouter cloud models |
| `bazaarlink/*` | **BazaarLink** | Direct model selection or `auto:free` routing |
| `electronhub/<model-id>` | **Electron Hub** | Electron Hub catalog model; Neo discovers account-visible models from `/models` |
| `numes/<author>/<model-id>` | **Numes** | Numes catalog model; Neo discovers account-visible models and pricing from `/models` |
| `zro/deepseek-v4.1-flash` | **ZRO** | Free daily DeepSeek V4.1 Flash lane; Neo only exposes and routes this model |
| `opencode/<model>` | **OpenCode Console** | Saved OpenCode Console sign-in or API key and pay-as-you-go balance |
| `opencode-go/<model>` | **OpenCode Go** | Saved OpenCode Console sign-in or API key from a workspace with an active Go subscription |
| `nim/<catalog-model-id>` | **NVIDIA NIM** | NVIDIA API Catalog model, for example `nim/nvidia/nemotron-3.5-super-vl-120b-a12b` |

### NVIDIA NIM and API-key accounts

Run `neo login nvidia` to enter an NVIDIA Developer API key at a hidden terminal prompt, or copy it from NVIDIA Build and run `neo login nvidia --clipboard`. Neo stores that key in macOS Keychain and prints only a masked identity. For deployments that use environment variables instead, set `NVIDIA_API_KEY`. Neo fetches the account's current model IDs from NVIDIA and caches them for five minutes; the IDs appear as `nim/<model-id>` in `GET /v1/models`.

API-key providers support round-robin selection across configured credentials. Set a comma- or newline-separated `<PROVIDER>_API_KEYS` value, or use numbered variables such as `NVIDIA_API_KEY_1` and `NVIDIA_API_KEY_2`. On `429`, `401`, or `403`, Neo can retry the request with another configured key and cool down the failed key; it honors upstream `Retry-After` when present. Provider account limits still apply; key rotation does not create quota. Kilo's no-key free lane is separately limited to 200 requests per hour per IP.

Keep credentials out of source control. `.env` is ignored by Git; `.env.example` lists the supported variable names without values. NVIDIA's catalog also includes task-specific models; Neo's current NIM adapter sends chat-completion requests, so models requiring embeddings, reranking, parsing, or another specialized endpoint need a dedicated adapter.

Set `BAZAARLINK_API_KEY` in `.env` to enable these routes. Neo sends `X-Free-Fallback: false`, so an exhausted free quota returns an error instead of silently using paid credits. BazaarLink's free model list and quotas can change; `auto:free` picks from its currently available free routes. See [BazaarLink's free-model docs](https://bazaarlink.ai/en/docs#free-models) and [model catalog](https://api.bazaarlink.ai/v1/models).

Electron Hub uses `https://api.electronhub.ai/v1` and Numes uses `https://api.numes.ai/api/v1` by default. Override them with `ELECTRONHUB_BASE_URL` or `NUMES_BASE_URL`; set their API keys in `ELECTRONHUB_API_KEY` and `NUMES_API_KEY`. Their account-scoped `/models` catalogs refresh through `GET /v1/models`. Numes requests require a funded account balance; Neo does not configure automatic top-ups.

ZRO uses `https://zro.moonmath.ai/v1` by default. Set `ZRO_API_KEY` in `~/.neo/.env` (or `ZRO_API_KEYS` for key rotation on the same account; this does not add quota). Neo discovers ZRO's catalog from `/models` but only exposes `zro/deepseek-v4.1-flash`, the model included in the Free plan. The configured key has a $0.01 daily spend cap and one-year expiry; the provider's daily free limit still applies. See [ZRO pricing](https://zro.moonmath.ai/pricing) and [API docs](https://zro.moonmath.ai/docs/api).
---

OpenCode inference uses the Console API directly: `opencode/<model-id>` targets `https://opencode.ai/inference/openai/v1/chat/completions`, while `opencode-go/<model-id>` targets `https://opencode.ai/inference/go/openai/v1/chat/completions`. Neo reads the active device sign-in from OpenCode's local credential database, refreshes it when needed, and sends its workspace and session headers with Morpheus's direct model request. Alternatively, run `/login opencode <api-key>` to store a Console key in Keychain. Pay-as-you-go models need workspace balance; Go models need an active Go subscription. See [OpenCode Console API docs](https://dev.opencode.ai/v2/docs/console/api/) and [harness docs](https://dev.opencode.ai/v2/docs/console/harnesses/).

### Zero-Leak Keychain Authentication

Neo extracts Google OAuth access and refresh tokens directly from macOS Keychain (`service: gemini`, `account: antigravity`). If the access token expires, Neo automatically refreshes it through Google's OAuth endpoint in the background without user intervention.
