import { ApiKeyPool } from "../auth/apiKeyPool.js";
import { config } from "../config.js";
import type { Adapter, ChatCompletionRequest } from "./types.js";

type PriceMap = Record<string, string | number>;

type UpstreamModel = {
  id: string;
  name?: string;
  description?: string;
  object?: string;
  created?: number;
  owned_by?: string;
  provider_name?: string;
  context_length?: number;
  context_window?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  pricing?: PriceMap;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
  endpoint_capabilities?: string[];
};

export type NeoCompatibleModel = {
  id: string;
  name: string;
  description: string;
  category: "electronhub" | "numes" | "zro";
  providerName: string;
  contextLimit: string;
  costTier: string;
  rateLimit: string;
  badge: string;
  speed: string;
  object: string;
  owned_by: string;
  max_tokens?: number;
  pricing?: PriceMap;
  input_modalities?: string[];
  output_modalities?: string[];
  supported_parameters?: string[];
  endpoint_capabilities?: string[];
};

type CompatibleProvider = {
  id: "electronhub" | "numes" | "zro";
  name: string;
  modelPrefix: string;
  apiKeyEnv: string;
  baseUrl: () => string;
  fallbackApiKey: () => string | undefined;
  allowedModels?: string[];
};

function normalizedBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

function pricePerMillion(prices: PriceMap | undefined, direct: string, perMillion: string): string | undefined {
  const value = prices?.[perMillion] ?? prices?.[direct];
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(parsed)) return undefined;
  const amount = prices?.[perMillion] !== undefined ? parsed : parsed * 1_000_000;
  return `$${amount.toFixed(amount >= 1 ? 2 : amount >= 0.01 ? 3 : 6)} / 1M tokens`;
}

function shortDescription(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const firstParagraph = value.split(/\n\s*\n/)[0]?.trim() || value.trim();
  return firstParagraph.length > 240 ? `${firstParagraph.slice(0, 237).trimEnd()}…` : firstParagraph;
}

/** Shared OpenAI-compatible API adapter with provider-qualified model IDs and live /models discovery. */
export class CompatibleProviderAdapter implements Adapter {
  public readonly name: string;
  private readonly provider: CompatibleProvider;
  private cachedModels: NeoCompatibleModel[] = [];
  private modelsCachedAt = 0;
  private static readonly modelsCacheMs = 5 * 60 * 1000;

  constructor(provider: CompatibleProvider) {
    this.provider = provider;
    this.name = provider.id;
  }

  public supportsModel(model: string): boolean {
    return model.toLowerCase().startsWith(`${this.provider.modelPrefix}/`);
  }

  public async getAvailableModels(): Promise<NeoCompatibleModel[]> {
    if (Date.now() - this.modelsCachedAt < CompatibleProviderAdapter.modelsCacheMs) return this.cachedModels;
    const apiKey = ApiKeyPool.keys(this.provider.id, this.provider.apiKeyEnv, this.provider.fallbackApiKey())[0];
    if (!apiKey) return this.cachedModels;
    try {
      const response = await fetch(`${normalizedBaseUrl(this.provider.baseUrl())}/models`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return this.cachedModels;
      const body = await response.json() as { data?: UpstreamModel[] };
      const rows = Array.isArray(body.data) ? body.data : [];
      this.cachedModels = rows
        .filter((model): model is UpstreamModel & { id: string } => typeof model.id === "string" && model.id.length > 0)
        .filter((model) => !this.provider.allowedModels || this.provider.allowedModels.includes(model.id.toLowerCase()))
        .map((model) => {
          const context = model.context_length ?? model.context_window;
          const inputCost = pricePerMillion(model.pricing, "prompt", "prompt_per_million");
          const outputCost = pricePerMillion(model.pricing, "completion", "completion_per_million");
          const id = `${this.provider.modelPrefix}/${model.id}`;
          return {
            id,
            name: model.name || id,
            description: shortDescription(model.description, `${model.id} via ${this.provider.name}`),
            category: this.provider.id,
            providerName: model.provider_name || model.owned_by || this.provider.name,
            contextLimit: context ? `${context.toLocaleString()} tokens` : "not published by API",
            costTier: inputCost && outputCost ? `${inputCost} in · ${outputCost} out` : "see provider model catalog",
            rateLimit: "account and model limits apply",
            badge: context ? `${Math.round(context / 1000)}k · ${this.provider.name}` : this.provider.name,
            speed: "varies by model",
            object: model.object || "model",
            owned_by: model.owned_by || this.provider.id,
            ...((model.max_completion_tokens ?? model.max_tokens)
              ? { max_tokens: model.max_completion_tokens ?? model.max_tokens }
              : {}),
            ...(model.pricing ? { pricing: model.pricing } : {}),
            ...(model.architecture?.input_modalities ? { input_modalities: model.architecture.input_modalities } : {}),
            ...(model.architecture?.output_modalities ? { output_modalities: model.architecture.output_modalities } : {}),
            ...(model.supported_parameters ? { supported_parameters: model.supported_parameters } : {}),
            ...(model.endpoint_capabilities ? { endpoint_capabilities: model.endpoint_capabilities } : {}),
          };
        });
      this.modelsCachedAt = Date.now();
    } catch {
      /* Keep the last successful catalog if a provider is temporarily unavailable. */
    }
    return this.cachedModels;
  }

  private request(req: ChatCompletionRequest, stream: boolean, signal?: AbortSignal): Promise<Response> {
    const model = req.model.slice(`${this.provider.modelPrefix}/`.length);
    if (!model) throw new Error(`Model name is missing after the ${this.provider.modelPrefix}/ prefix.`);
    if (this.provider.allowedModels && !this.provider.allowedModels.includes(model.toLowerCase())) {
      throw new Error(`${this.provider.name} model '${model}' is not enabled in Neo.`);
    }
    const { prompt_cache_key: _promptCacheKey, ...upstreamRequest } = req;
    const send = (apiKey: string) => fetch(`${normalizedBaseUrl(this.provider.baseUrl())}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: stream ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify({ ...upstreamRequest, model, stream }),
        signal,
      });
    return ApiKeyPool.request(this.provider.id, this.provider.apiKeyEnv, this.provider.fallbackApiKey(), send);
  }

  public async handleStream(req: ChatCompletionRequest, onChunk: (chunk: string) => void, signal?: AbortSignal): Promise<void> {
    const response = await this.request(req, true, signal);
    if (!response.ok) throw new Error(`${this.provider.name} upstream error (${response.status}): ${await response.text()}`);
    if (!response.body) throw new Error(`${this.provider.name} upstream returned an empty response stream.`);
    const reader = response.body.getReader();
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

  public async handleUnary(req: ChatCompletionRequest, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const response = await this.request(req, false, signal);
    if (!response.ok) throw new Error(`${this.provider.name} upstream error (${response.status}): ${await response.text()}`);
    return await response.json() as Record<string, unknown>;
  }
}

export const electronHubAdapter = new CompatibleProviderAdapter({
  id: "electronhub",
  name: "Electron Hub",
  modelPrefix: "electronhub",
  apiKeyEnv: "ELECTRONHUB_API_KEY",
  baseUrl: () => config.electronhub.baseUrl,
  fallbackApiKey: () => config.electronhub.apiKey,
});

export const numesAdapter = new CompatibleProviderAdapter({
  id: "numes",
  name: "Numes",
  modelPrefix: "numes",
  apiKeyEnv: "NUMES_API_KEY",
  baseUrl: () => config.numes.baseUrl,
  fallbackApiKey: () => config.numes.apiKey,
});

/** ZRO's free daily lane is DeepSeek V4.1 Flash; keep paid models out of Neo's catalog and routes. */
export const zroAdapter = new CompatibleProviderAdapter({
  id: "zro",
  name: "ZRO",
  modelPrefix: "zro",
  apiKeyEnv: "ZRO_API_KEY",
  baseUrl: () => config.zro.baseUrl,
  fallbackApiKey: () => config.zro.apiKey,
  allowedModels: ["deepseek-v4.1-flash"],
});
