import { config } from "../config.js";
import type { Adapter, ChatCompletionRequest } from "./types.js";
import { ApiKeyPool } from "../auth/apiKeyPool.js";

export class BazaarLinkAdapter implements Adapter {
  public name = "bazaarlink";

  public supportsModel(model: string): boolean {
    return model.toLowerCase().startsWith("bazaarlink/");
  }

  private request(req: ChatCompletionRequest, stream: boolean, signal?: AbortSignal): Promise<Response> {
    return ApiKeyPool.request("bazaarlink", "BAZAARLINK_API_KEY", config.bazaarlink.apiKey, (apiKey) =>
      fetch(`${config.bazaarlink.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          // Prevent free-model quota exhaustion from falling back to paid routing.
          "X-Free-Fallback": "false",
        },
        body: JSON.stringify({ ...req, model: req.model.slice("bazaarlink/".length), stream }),
        signal,
      }));
  }

  public async handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await this.request(req, true, signal);
    if (!res.ok) throw new Error(`BazaarLink upstream error (${res.status}): ${await res.text()}`);
    if (!res.body) throw new Error("BazaarLink upstream returned empty response stream.");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        onChunk(decoder.decode(value, { stream: true }));
      }
      const remainder = decoder.decode();
      if (remainder) onChunk(remainder);
    } finally {
      reader.releaseLock();
    }
  }

  public async handleUnary(
    req: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const res = await this.request(req, false, signal);
    if (!res.ok) throw new Error(`BazaarLink upstream error (${res.status}): ${await res.text()}`);
    return (await res.json()) as Record<string, unknown>;
  }
}
