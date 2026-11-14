# Neo

An OpenAI-compatible API gateway for hosted and local model providers.

Neo routes OpenAI-compatible chat completion requests (`/v1/chat/completions`) to supported providers and returns streaming or unary responses:

* **Antigravity**: Direct connection to Google's internal Cloud Code Private API (`daily-cloudcode-pa.googleapis.com` / `cloudcode-pa.googleapis.com`) serving **Claude Opus 4.6 (Thinking)**, **Claude Sonnet 4.6**, and **Gemini 3.8 Flash** without wrapping the `agy` CLI binary.
* **Local Models**: Direct streaming proxy to local Ollama instances (`http://127.0.0.1:11434`).
* **Cloud Models**: Direct pass-through to OpenRouter and custom OpenAI-compatible providers.
* **Free model routes**: BazaarLink's OpenAI-compatible API, including DeepSeek V4 Flash and its dynamic free-model router.
* **NVIDIA NIM**: NVIDIA API Catalog models through its OpenAI-compatible inference endpoint.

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
| `opencode/<model>` | **OpenCode Console** | Saved OpenCode Console sign-in or API key and pay-as-you-go balance |
| `opencode-go/<model>` | **OpenCode Go** | Saved OpenCode Console sign-in or API key from a workspace with an active Go subscription |
| `nim/<catalog-model-id>` | **NVIDIA NIM** | NVIDIA API Catalog model, for example `nim/nvidia/nemotron-3.5-super-vl-120b-a12b` |

### NVIDIA NIM and API-key accounts

Run `neo login nvidia` to enter an NVIDIA Developer API key at a hidden terminal prompt, or copy it from NVIDIA Build and run `neo login nvidia --clipboard`. Neo stores that key in macOS Keychain and prints only a masked identity. For deployments that use environment variables instead, set `NVIDIA_API_KEY`. Neo fetches the account's current model IDs from NVIDIA and caches them for five minutes; the IDs appear as `nim/<model-id>` in `GET /v1/models`.

API-key providers support round-robin selection across multiple credentials. Set a comma- or newline-separated `<PROVIDER>_API_KEYS` value, or use numbered variables such as `NVIDIA_API_KEY_1` and `NVIDIA_API_KEY_2`. The same pattern works with `OPENROUTER`, `GROQ`, `BAZAARLINK`, and `OPENCODE`; the existing singular `*_API_KEY` variable remains supported. Neo selects the next configured key per request, keeps each provider's own endpoint and model namespace, and does not automatically retry a failed request with another key.

Keep credentials out of source control. `.env` is ignored by Git; `.env.example` lists the supported variable names without values. NVIDIA's catalog also includes task-specific models; Neo's current NIM adapter sends chat-completion requests, so models requiring embeddings, reranking, parsing, or another specialized endpoint need a dedicated adapter.

Set `BAZAARLINK_API_KEY` in `.env` to enable these routes. Neo sends `X-Free-Fallback: false`, so an exhausted free quota returns an error instead of silently using paid credits. BazaarLink's free model list and quotas can change; `auto:free` picks from its currently available free routes. See [BazaarLink's free-model docs](https://bazaarlink.ai/en/docs#free-models) and [model catalog](https://api.bazaarlink.ai/v1/models).

---

OpenCode inference uses the Console API directly: `opencode/<model-id>` targets `https://opencode.ai/inference/openai/v1/chat/completions`, while `opencode-go/<model-id>` targets `https://opencode.ai/inference/go/openai/v1/chat/completions`. Neo reads the active device sign-in from OpenCode's local credential database, refreshes it when needed, and sends its workspace and session headers with Morpheus's direct model request. Alternatively, run `/login opencode <api-key>` to store a Console key in Keychain. Pay-as-you-go models need workspace balance; Go models need an active Go subscription. See [OpenCode Console API docs](https://dev.opencode.ai/v2/docs/console/api/) and [harness docs](https://dev.opencode.ai/v2/docs/console/harnesses/).

### Zero-Leak Keychain Authentication

Neo extracts Google OAuth access and refresh tokens directly from macOS Keychain (`service: gemini`, `account: antigravity`). If the access token expires, Neo automatically refreshes it through Google's OAuth endpoint in the background without user intervention.
