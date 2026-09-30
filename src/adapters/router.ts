import type { Adapter } from "./types.js";
import { AntigravityAdapter } from "./antigravity.js";
import { CodexAdapter } from "./codex.js";
import { ClaudeAdapter } from "./claude.js";
import { LocalAdapter } from "./local.js";
import { CloudAdapter } from "./cloud.js";

export class Router {
  private adapters: Adapter[];

  constructor() {
    this.adapters = [
      new CodexAdapter(),
      new ClaudeAdapter(),
      new AntigravityAdapter(),
      new LocalAdapter(),
      new CloudAdapter(),
    ];
  }

  public resolveAdapter(model: string): Adapter {
    for (const adapter of this.adapters) {
      if (adapter.supportsModel(model)) {
        return adapter;
      }
    }
    /* Fallback default is Antigravity adapter */
    return this.adapters[2] || this.adapters[0];
  }

  public getAvailableModels(): Array<{ id: string; object: string; owned_by: string }> {
    return [
      /* Claude (Anthropic Pro OAuth direct inference) */
      { id: "claude/claude-opus-5-5", object: "model", owned_by: "claude" },
      { id: "claude/claude-sonnet-5", object: "model", owned_by: "claude" },
      { id: "claude/claude-haiku-4-5", object: "model", owned_by: "claude" },
      { id: "claude/claude-opus-4-5", object: "model", owned_by: "claude" },
      { id: "claude/claude-sonnet-4-5", object: "model", owned_by: "claude" },

      /* Codex (ChatGPT Plus / Pro OAuth) */
      { id: "codex/gpt-6.1-sol", object: "model", owned_by: "codex" },
      { id: "codex/gpt-6-sol", object: "model", owned_by: "codex" },
      { id: "codex/gpt-6-luna", object: "model", owned_by: "codex" },
      { id: "codex/gpt-5.6-sol", object: "model", owned_by: "codex" },

      /* Antigravity (Google Code Assist Gateway) */
      { id: "claude-opus-4-6-thinking", object: "model", owned_by: "antigravity" },
      { id: "claude-sonnet-4-6", object: "model", owned_by: "antigravity" },
      { id: "gemini-3.8-flash-high", object: "model", owned_by: "antigravity" },
      { id: "gemini-3.1-pro-high", object: "model", owned_by: "antigravity" },
      { id: "gemini-3.1-pro-low", object: "model", owned_by: "antigravity" },
      { id: "gpt-oss-120b-medium", object: "model", owned_by: "antigravity" },

      /* Local Ollama */
      { id: "local/qwen2.5-coder:7b", object: "model", owned_by: "local" },
      { id: "local/llama3.3", object: "model", owned_by: "local" },

      /* Cloud OpenRouter */
      { id: "cloud/stealth/space-bunny-alpha", object: "model", owned_by: "openrouter" },
    ];
  }
}
