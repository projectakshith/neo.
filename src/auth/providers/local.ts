import { config } from "../../config.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";

export class LocalAuthProvider implements AuthProvider {
  public readonly id = "local";
  public readonly name = "Local (Ollama)";
  public readonly authType = "none" as const;
  public readonly description =
    "Local LLM runtime via Ollama or custom local server (no credentials required).";

  public async getStatus(): Promise<AuthStatus> {
    const baseUrl = config.local.baseUrl || "http://127.0.0.1:11434";
    try {
      const res = await fetch(`${baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(1500),
      });

      if (!res.ok) {
        return {
          provider: this.id,
          name: this.name,
          authType: this.authType,
          authenticated: false,
          identity: baseUrl,
          error: `Ollama returned HTTP ${res.status}`,
        };
      }

      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const modelNames = (data.models || []).map((m) => m.name);

      return {
        provider: this.id,
        name: this.name,
        authType: this.authType,
        authenticated: true,
        identity: baseUrl,
        details: {
          models: modelNames,
          count: modelNames.length,
        },
      };
    } catch {
      return {
        provider: this.id,
        name: this.name,
        authType: this.authType,
        authenticated: false,
        identity: baseUrl,
        error: `Ollama server not responding at ${baseUrl}`,
      };
    }
  }

  public async login(options?: LoginOptions): Promise<AuthStatus> {
    if (typeof options?.baseUrl === "string" && options.baseUrl.trim()) {
      config.local.baseUrl = options.baseUrl.trim();
    }

    const status = await this.getStatus();
    if (!status.authenticated) {
      throw new Error(
        status.error || `Could not connect to Ollama at ${config.local.baseUrl}`
      );
    }
    return status;
  }
}
