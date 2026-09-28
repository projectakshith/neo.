# Neo

> **The One.** Universal Proxy & Protocol Router for The Matrix Ecosystem.

A lightweight, high-performance protocol proxy and model router that translates OpenAI-compatible requests (`/v1/chat/completions`) and streams them seamlessly across:

* **Antigravity**: Direct connection to Google's internal Cloud Code Private API (`daily-cloudcode-pa.googleapis.com` / `cloudcode-pa.googleapis.com`) serving **Claude Opus 4.6 (Thinking)**, **Claude Sonnet 4.6**, and **Gemini 3.8 Flash** without wrapping the `agy` CLI binary.
* **Local Models**: Direct streaming proxy to local Ollama instances (`http://127.0.0.1:11434`).
* **Cloud Models**: Direct pass-through to OpenRouter and custom OpenAI-compatible providers.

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

---

### Zero-Leak Keychain Authentication

Neo extracts Google OAuth access and refresh tokens directly from macOS Keychain (`service: gemini`, `account: antigravity`). If the access token expires, Neo automatically refreshes it through Google's OAuth endpoint in the background without user intervention.
