import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { OpenCodeAuthProvider } from "../auth/providers/opencode.js";
import { ApiKeyPool } from "../auth/apiKeyPool.js";
import type { Adapter, ChatCompletionRequest } from "./types.js";

type Gateway = "zen" | "go";

export function describeOpenCodeUpstreamError(
  gateway: Gateway,
  status: number,
  responseText: string,
): string {
  if (responseText.includes("FreeUsageLimitError")) {
    return "OpenCode rejected the free-tier model: its Console API reports the free usage limit reached. OpenCode's free-tier models are only available inside OpenCode; use an eligible Go or paid Console model for direct Morpheus requests.";
  }
  if (status === 403) {
    return "OpenCode denied this external inference request (403). Its free-tier models are only available inside OpenCode; use an eligible Go or paid Console model for external calls.";
  }
  if (gateway === "go" && responseText.includes("requires Global regions")) {
    return "OpenCode Go rejected this DeepSeek request because the workspace region policy requires Global. In OpenCode Console, set the workspace Privacy region to Global, then retry.";
  }
  if (gateway === "go" && responseText.includes("An active OpenCode Go subscription is required")) {
    return "OpenCode Go rejected this request because the signed-in workspace has no active Go subscription. Connect an OpenCode account with Go enabled.";
  }
  if (status === 402 && responseText.includes("Insufficient account funds")) {
    return "OpenCode pay-as-you-go rejected this request because the Console workspace has insufficient balance. Add credits or use an eligible Go subscription.";
  }
  return `OpenCode upstream error (${status}): ${responseText}`;
}

export class OpenCodeAdapter implements Adapter {
  public readonly name = "opencode";

  public supportsModel(model: string): boolean {
    const normalized = model.toLowerCase();
    return normalized.startsWith("opencode/") || normalized.startsWith("opencode-go/");
  }

  private async request(req: ChatCompletionRequest, stream: boolean, signal?: AbortSignal): Promise<{ response: Response; gateway: Gateway; orgId?: string }> {
    const gateway: Gateway = req.model.toLowerCase().startsWith("opencode-go/") ? "go" : "zen";
    const prefixLength = gateway === "go" ? "opencode-go/".length : "opencode/".length;
    const model = req.model.slice(prefixLength);
    if (!model) throw new Error("OpenCode model name is missing after the opencode/ prefix.");

    const auth = await OpenCodeAuthProvider.getAuthorization();
    if (!auth) throw new Error("No OpenCode sign-in found. Run `opencode auth login opencode`, then restart Neo, or use `/login opencode <api-key>`.");
    const baseUrl = gateway === "go" ? config.opencode.goBaseUrl : config.opencode.consoleBaseUrl;
    const affinity = req.prompt_cache_key || randomUUID();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${auth.value}`,
      "Content-Type": "application/json",
      Accept: stream ? "text/event-stream" : "application/json",
      "x-opencode-session-id": affinity,
      "x-session-affinity": affinity,
      "X-Session-Id": affinity,
      "x-opencode-session": affinity,
      "x-opencode-client": "neo",
      "x-opencode-request": randomUUID(),
      "User-Agent": "neo-proxy",
    };
    if (auth.orgId) headers["x-opencode-org-id"] = auth.orgId;

    const { prompt_cache_key: _cacheKey, ...upstreamRequest } = req;
    const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const send = (apiKey: string) => fetch(url, {
      method: "POST",
      headers: { ...headers, Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ ...upstreamRequest, model, stream }),
      signal,
    });
    const response = auth.credentialType === "api_key"
      ? await ApiKeyPool.request("opencode", "OPENCODE_API_KEY", auth.value, send)
      : await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...upstreamRequest, model, stream }),
        signal,
      });
    return { response, gateway };
  }

  public async handleStream(req: ChatCompletionRequest, onChunk: (chunk: string) => void, signal?: AbortSignal): Promise<void> {
    const { response, gateway } = await this.request(req, true, signal);
    if (!response.ok) throw new Error(describeOpenCodeUpstreamError(gateway, response.status, await response.text()));
    if (!response.body) throw new Error("OpenCode upstream returned an empty response stream.");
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
    const { response, gateway } = await this.request(req, false, signal);
    if (!response.ok) {
      throw new Error(describeOpenCodeUpstreamError(gateway, response.status, await response.text()));
    }
    return await response.json() as Record<string, unknown>;
  }
}
