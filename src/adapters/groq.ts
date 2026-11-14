import { config } from "../config.js";
import type {
  Adapter,
  ChatCompletionRequest,
} from "./types.js";
import { ApiKeyPool } from "../auth/apiKeyPool.js";

export class GroqAdapter implements Adapter {
  public name = "groq";

  public supportsModel(model: string): boolean {
    return model.toLowerCase().startsWith("groq/");
  }

  private request(req: ChatCompletionRequest, stream: boolean, signal?: AbortSignal): Promise<Response> {
    const apiKey = ApiKeyPool.next("groq", "GROQ_API_KEY", config.groq.apiKey);
    if (!apiKey) {
      throw new Error("Missing GROQ_API_KEY for GroqAdapter. Set it in .env or environment.");
    }
    /* Proxy-only metadata must not be forwarded to Groq's OpenAI-compatible API. */
    const { prompt_cache_key: _promptCacheKey, ...upstreamRequest } = req;
    return fetch(`${config.groq.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...upstreamRequest,
        model: req.model.slice(5),
        stream,
      }),
      signal,
    });
  }

  public async handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const res = await this.request(req, true, signal);

    if (!res.ok) {
      throw new Error(`Groq upstream error (${res.status}): ${await res.text()}`);
    }

    if (!res.body) {
      throw new Error("Groq upstream returned empty response stream.");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        onChunk(decoder.decode(value, { stream: true }));
      }
    } finally {
      reader.releaseLock();
    }
  }

  public async handleUnary(
    req: ChatCompletionRequest,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    const res = await this.request(req, false, signal);

    if (!res.ok) {
      throw new Error(`Groq upstream error (${res.status}): ${await res.text()}`);
    }

    return (await res.json()) as Record<string, unknown>;
  }
}
