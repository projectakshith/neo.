import { config } from "../config.js";
import { OpenRouterAuthProvider } from "../auth/providers/openrouter.js";
import type {
  Adapter,
  ChatCompletionRequest,
} from "./types.js";

export class CloudAdapter implements Adapter {
  public name = "cloud";

  public supportsModel(model: string): boolean {
    const m = model.toLowerCase();
    return (
      m.startsWith("cloud/") ||
      m.startsWith("openrouter/") ||
      m.startsWith("stealth/") ||
      m.includes("deepseek") ||
      m.includes("meta-llama") ||
      m.includes("nvidia") ||
      m.includes("nemotron") ||
      m.includes("mistral")
    );
  }

  private normalizeModel(model: string): string {
    if (model.startsWith("cloud/")) return model.slice(6);
    if (model.startsWith("openrouter/")) return model.slice(11);
    return model;
  }

  public async handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const model = this.normalizeModel(req.model);
    const apiKey = OpenRouterAuthProvider.nextApiKey();

    if (!apiKey) {
      throw new Error(
        "Missing OPENROUTER_API_KEY for CloudAdapter. Set it in .env or environment."
      );
    }

    const url = `${config.cloud.openrouterBaseUrl}/chat/completions`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/morpheus",
        "X-Title": "Neo Proxy Router",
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
      throw new Error(`OpenRouter upstream error (${res.status}): ${errText}`);
    }

    if (!res.body) {
      throw new Error("OpenRouter upstream returned empty response stream.");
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
    const apiKey = OpenRouterAuthProvider.nextApiKey();

    if (!apiKey) {
      throw new Error(
        "Missing OPENROUTER_API_KEY for CloudAdapter. Set it in .env or environment."
      );
    }

    const url = `${config.cloud.openrouterBaseUrl}/chat/completions`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/morpheus",
        "X-Title": "Neo Proxy Router",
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
      throw new Error(`OpenRouter upstream error (${res.status}): ${errText}`);
    }

    return (await res.json()) as Record<string, unknown>;
  }
}
