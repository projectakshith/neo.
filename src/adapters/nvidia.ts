import { config } from "../config.js";
import { NvidiaAuthProvider } from "../auth/providers/nvidia.js";
import { ApiKeyPool } from "../auth/apiKeyPool.js";
import type { Adapter, ChatCompletionRequest } from "./types.js";

type NvidiaModel = {
  id: string;
  object?: string;
  created?: number;
  owned_by?: string;
};

type NeoNvidiaModel = {
  id: string;
  name: string;
  description: string;
  category: "nvidia";
  providerName: string;
  contextLimit: string;
  costTier: string;
  rateLimit: string;
  badge: string;
  speed: string;
  object: string;
  owned_by: string;
};

export class NvidiaAdapter implements Adapter {
  public readonly name = "nvidia";
  private cachedModels: NeoNvidiaModel[] = [];
  private modelsCachedAt = 0;
  private static readonly modelsCacheMs = 5 * 60 * 1000;

  public supportsModel(model: string): boolean {
    return model.toLowerCase().startsWith("nim/");
  }

  public async getAvailableModels(): Promise<NeoNvidiaModel[]> {
    if (Date.now() - this.modelsCachedAt < NvidiaAdapter.modelsCacheMs) {
      return this.cachedModels;
    }

    const apiKey = ApiKeyPool.keys("nvidia", "NVIDIA_API_KEY", NvidiaAuthProvider.getApiKey())[0];
    if (!apiKey) return this.cachedModels;
    try {
      const response = await ApiKeyPool.request("nvidia", "NVIDIA_API_KEY", apiKey, (key) => fetch(`${config.nvidia.baseUrl.replace(/\/+$/, "")}/models`, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      }));
      if (!response.ok) return this.cachedModels;

      const body = await response.json() as { data?: NvidiaModel[] };
      const rows = Array.isArray(body.data) ? body.data : [];
      this.cachedModels = rows
        .filter((model): model is NvidiaModel & { id: string } => typeof model.id === "string" && model.id.length > 0)
        .map((model) => ({
          id: `nim/${model.id}`,
          name: `nim/${model.id}`,
          description: "NVIDIA API Catalog model; task-specific models may need an endpoint beyond chat completions.",
          category: "nvidia",
          providerName: "NVIDIA NIM",
          contextLimit: "varies by model",
          costTier: "NVIDIA API Catalog terms apply",
          rateLimit: "NVIDIA account limits apply",
          badge: "nim",
          speed: "varies",
          object: model.object || "model",
          owned_by: model.owned_by || "nvidia",
        }));
      this.modelsCachedAt = Date.now();
    } catch {
      /* Keep the last successful catalog if NVIDIA is temporarily unavailable. */
    }

    return this.cachedModels;
  }

  private async request(req: ChatCompletionRequest, stream: boolean, signal?: AbortSignal): Promise<Response> {
    const model = req.model.slice("nim/".length);
    if (!model) throw new Error("NIM model name is missing after the nim/ prefix.");

    /* prompt_cache_key is Neo-side metadata and is not part of the NIM request. */
    const { prompt_cache_key: _promptCacheKey, ...upstreamRequest } = req;
    return ApiKeyPool.request("nvidia", "NVIDIA_API_KEY", NvidiaAuthProvider.getApiKey(), (apiKey) =>
      fetch(`${config.nvidia.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: stream ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify({ ...upstreamRequest, model, stream }),
        signal,
      }));
  }

  public async handleStream(req: ChatCompletionRequest, onChunk: (chunk: string) => void, signal?: AbortSignal): Promise<void> {
    const response = await this.request(req, true, signal);
    if (!response.ok) throw new Error(`NVIDIA NIM upstream error (${response.status}): ${await response.text()}`);
    if (!response.body) throw new Error("NVIDIA NIM upstream returned an empty response stream.");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        onChunk(decoder.decode(value, { stream: true }));
      }
      const tail = decoder.decode();
      if (tail) onChunk(tail);
    } finally {
      reader.releaseLock();
    }
  }

  public async handleUnary(req: ChatCompletionRequest, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const response = await this.request(req, false, signal);
    if (!response.ok) throw new Error(`NVIDIA NIM upstream error (${response.status}): ${await response.text()}`);
    return await response.json() as Record<string, unknown>;
  }
}
