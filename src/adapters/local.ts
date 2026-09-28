import { config } from "../config.js";
import type {
  Adapter,
  ChatCompletionRequest,
} from "./types.js";

export class LocalAdapter implements Adapter {
  public name = "local";

  public supportsModel(model: string): boolean {
    const m = model.toLowerCase();
    return (
      m.startsWith("local/") ||
      m.startsWith("ollama/") ||
      m.startsWith("qwen") ||
      m.startsWith("llama") ||
      m.startsWith("mistral") ||
      m.startsWith("deepseek-r1")
    );
  }

  private normalizeModel(model: string): string {
    if (model.startsWith("local/")) return model.slice(6);
    if (model.startsWith("ollama/")) return model.slice(7);
    return model;
  }

  public async handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const model = this.normalizeModel(req.model);
    const url = `${config.local.baseUrl}/v1/chat/completions`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...req,
        model,
        stream: true,
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Local Ollama error (${res.status}): ${errText}`);
    }

    if (!res.body) {
      throw new Error("Local Ollama returned empty response stream.");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        onChunk(text);
      }
    } finally {
      reader.releaseLock();
    }
  }

  public async handleUnary(
    req: ChatCompletionRequest,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    const model = this.normalizeModel(req.model);
    const url = `${config.local.baseUrl}/v1/chat/completions`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...req,
        model,
        stream: false,
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Local Ollama error (${res.status}): ${errText}`);
    }

    return (await res.json()) as Record<string, unknown>;
  }
}
