import { config } from "../config.js";
import { OrcaRouterAuthProvider } from "../auth/providers/orcarouter.js";
import { ApiKeyPool } from "../auth/apiKeyPool.js";
import type { Adapter, ChatCompletionRequest } from "./types.js";

type OrcaRouterModel = {
  id: string;
  name?: string;
  description?: string;
  object?: string;
  created?: number;
  owned_by?: string;
  context_length?: number;
  context_window?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  pricing?: {
    prompt?: string | number;
    completion?: string | number;
    input?: string | number;
    output?: string | number;
    prompt_per_million?: string | number;
    completion_per_million?: string | number;
    input_cache_read?: string | number;
  };
  supported_endpoint_types?: string[];
  endpoint_capabilities?: string[];
  supported_parameters?: string[];
  architecture?: { input_modalities?: string[]; output_modalities?: string[]; modality?: string };
};

export type NeoOrcaRouterModel = {
  id: string;
  name: string;
  description: string;
  category: "orcarouter";
  providerName: string;
  contextLimit: string;
  costTier: string;
  rateLimit: string;
  badge: string;
  speed: string;
  object: string;
  owned_by: string;
  max_tokens?: number;
  pricing?: OrcaRouterModel["pricing"];
  input_modalities?: string[];
  output_modalities?: string[];
  endpoint_capabilities?: string[];
  supported_parameters?: string[];
};

function pricePerMillion(value: string | number | undefined, rawPerToken?: string | number): string | undefined {
  const source = value ?? rawPerToken;
  if (source === undefined || source === null || source === "") return undefined;
  const parsed = typeof source === "string" ? Number(source) : source;
  if (!Number.isFinite(parsed)) return undefined;
  const perMillion = value !== undefined ? parsed : parsed * 1_000_000;
  const digits = perMillion >= 1 ? 2 : perMillion >= 0.01 ? 3 : 6;
  return `$${perMillion.toFixed(digits)} / 1M tokens`;
}

function summary(description: string | undefined, fallback: string): string {
  if (!description) return fallback;
  const firstParagraph = description.split(/\n\s*\n/)[0]?.trim() || description.trim();
  return firstParagraph.length > 240 ? `${firstParagraph.slice(0, 237).trimEnd()}…` : firstParagraph;
}

export class OrcaRouterAdapter implements Adapter {
  public readonly name = "orcarouter";
  private cachedModels: NeoOrcaRouterModel[] = [];
  private modelsCachedAt = 0;
  private static readonly modelsCacheMs = 5 * 60 * 1000;

  public supportsModel(model: string): boolean {
    return model.toLowerCase().startsWith("orcarouter/");
  }

  public async getAvailableModels(): Promise<NeoOrcaRouterModel[]> {
    if (Date.now() - this.modelsCachedAt < OrcaRouterAdapter.modelsCacheMs) return this.cachedModels;
    const apiKey = ApiKeyPool.keys("orcarouter", "ORCAROUTER_API_KEY", OrcaRouterAuthProvider.getApiKey())[0];
    if (!apiKey) return this.cachedModels;
    try {
      const response = await ApiKeyPool.request("orcarouter", "ORCAROUTER_API_KEY", apiKey, (key) => fetch(`${config.orcarouter.baseUrl.replace(/\/+$/, "")}/models`, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      }));
      if (!response.ok) return this.cachedModels;
      const body = await response.json() as { data?: OrcaRouterModel[] };
      const rows = Array.isArray(body.data) ? body.data : [];
      this.cachedModels = rows
        .filter((model): model is OrcaRouterModel & { id: string } => typeof model.id === "string" && model.id.length > 0)
        .filter((model) => !model.supported_endpoint_types || model.supported_endpoint_types.includes("openai"))
        .map((model) => {
          const context = model.context_length ?? model.context_window;
          const inputCost = pricePerMillion(model.pricing?.prompt_per_million, model.pricing?.prompt ?? model.pricing?.input);
          const outputCost = pricePerMillion(model.pricing?.completion_per_million, model.pricing?.completion ?? model.pricing?.output);
          const modalities = model.architecture?.input_modalities?.join("+");
          return {
            id: `orcarouter/${model.id}`,
            name: model.name || model.id,
            description: summary(model.description, `${model.id} via OrcaRouter${modalities ? ` · input: ${modalities}` : ""}`),
            category: "orcarouter",
            providerName: model.owned_by || model.id.split("/")[0] || "OrcaRouter",
            contextLimit: context ? `${context.toLocaleString()} tokens` : "not published by API",
            costTier: inputCost && outputCost ? `${inputCost} in · ${outputCost} out` : "see OrcaRouter model catalog",
            rateLimit: "account and model limits apply",
            badge: context ? `${Math.round(context / 1000)}k · OrcaRouter` : "OrcaRouter",
            speed: "varies by model",
            object: model.object || "model",
            owned_by: model.owned_by || "orcarouter",
            ...((model.max_completion_tokens ?? model.max_tokens) ? { max_tokens: model.max_completion_tokens ?? model.max_tokens } : {}),
            ...(model.pricing ? { pricing: model.pricing } : {}),
            ...(model.architecture?.input_modalities ? { input_modalities: model.architecture.input_modalities } : {}),
            ...(model.architecture?.output_modalities ? { output_modalities: model.architecture.output_modalities } : {}),
            ...(model.endpoint_capabilities ? { endpoint_capabilities: model.endpoint_capabilities } : {}),
            ...(model.supported_parameters ? { supported_parameters: model.supported_parameters } : {}),
          };
        });
      this.modelsCachedAt = Date.now();
    } catch {
      /* Keep the last successful catalog if OrcaRouter is temporarily unavailable. */
    }
    return this.cachedModels;
  }

  private async request(req: ChatCompletionRequest, stream: boolean, signal?: AbortSignal): Promise<Response> {
    const model = req.model.slice("orcarouter/".length);
    if (!model) throw new Error("OrcaRouter model name is missing after the orcarouter/ prefix.");
    const { prompt_cache_key: _promptCacheKey, ...upstreamRequest } = req;
    return ApiKeyPool.request("orcarouter", "ORCAROUTER_API_KEY", OrcaRouterAuthProvider.getApiKey(), (apiKey) =>
      fetch(`${config.orcarouter.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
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
    if (!response.ok) throw new Error(`OrcaRouter upstream error (${response.status}): ${await response.text()}`);
    if (!response.body) throw new Error("OrcaRouter upstream returned an empty response stream.");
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
    if (!response.ok) throw new Error(`OrcaRouter upstream error (${response.status}): ${await response.text()}`);
    return await response.json() as Record<string, unknown>;
  }
}
