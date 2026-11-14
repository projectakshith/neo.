import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { config } from "../../config.js";
import {
  readGenericPassword,
  writeGenericPassword,
  deleteGenericPassword,
} from "../keychain.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";
import { FileAuthStore, type OpenRouterStoreEntry } from "../store.js";
import { ApiKeyPool } from "../apiKeyPool.js";

const KEYCHAIN_SERVICE = "openrouter";
const KEYCHAIN_ACCOUNT = "api_key";

export class OpenRouterAuthProvider implements AuthProvider {
  public readonly id = "openrouter";
  public readonly name = "OpenRouter";
  public readonly authType = "api_key" as const;
  public readonly description =
    "API key authentication for OpenRouter cloud models (DeepSeek, Llama, Claude, etc.).";

  public static getApiKey(): string | null {
    const configuredPoolKey = ApiKeyPool.keys("openrouter", "OPENROUTER_API_KEY")[0];
    if (configuredPoolKey) return configuredPoolKey;

    if (config.cloud.openrouterApiKey) {
      return config.cloud.openrouterApiKey;
    }

    const stored = FileAuthStore.getProvider<OpenRouterStoreEntry>("openrouter");
    if (stored?.apiKey) {
      return stored.apiKey;
    }

    const keychainKey = readGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
    if (keychainKey) {
      FileAuthStore.setProvider("openrouter", { apiKey: keychainKey });
      return keychainKey;
    }

    if (process.env.OPENROUTER_API_KEY) {
      return process.env.OPENROUTER_API_KEY;
    }

    /* Fallback: scan sibling and local .env files for key */
    try {
      const candidates = [
        path.resolve(process.cwd(), ".env"),
        path.resolve(process.cwd(), "../morpheus/.env"),
        path.join(os.homedir(), "Developer", "morpheus", ".env"),
        path.join(os.homedir(), "Developer", "neo", ".env"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          const content = fs.readFileSync(candidate, "utf8");
          const match = content.match(/^OPENROUTER_API_KEY=(.+)$/m);
          if (match && match[1]?.trim()) {
            const discoveredKey = match[1].trim();
            FileAuthStore.setProvider("openrouter", { apiKey: discoveredKey });
            try {
              writeGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, discoveredKey);
            } catch {}
            return discoveredKey;
          }
        }
      }
    } catch {}

    return null;
  }

  public static nextApiKey(): string | null {
    return ApiKeyPool.next("openrouter", "OPENROUTER_API_KEY", this.getApiKey());
  }

  public async getStatus(): Promise<AuthStatus> {
    const key = OpenRouterAuthProvider.getApiKey();
    if (!key) {
      return {
        provider: this.id,
        name: this.name,
        authType: this.authType,
        authenticated: false,
        error: "No OpenRouter API key configured. Run /login openrouter <api_key> to set one.",
      };
    }

    const masked =
      key.length > 8
        ? `${key.slice(0, 7)}...${key.slice(-4)}`
        : "********";

    /* Attempt to fetch account metadata with short timeout */
    let details: Record<string, unknown> | undefined;
    try {
      const res = await fetch("https://openrouter.ai/api/v1/auth/key", {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const body = (await res.json()) as { data?: Record<string, unknown> };
        if (body.data) {
          details = {
            label: body.data.label,
            usage: body.data.usage,
            limit: body.data.limit,
            isFreeTier: body.data.is_free_tier,
          };
        }
      }
    } catch {
      /* Fallback gracefully if network is slow/offline */
    }

    return {
      provider: this.id,
      name: this.name,
      authType: this.authType,
      authenticated: true,
      identity: masked,
      details,
    };
  }

  public async login(options?: LoginOptions): Promise<AuthStatus> {
    const apiKey =
      (typeof options?.apiKey === "string" ? options.apiKey.trim() : "") ||
      OpenRouterAuthProvider.getApiKey();

    if (!apiKey) {
      throw new Error(
        "OpenRouter API key is required. Usage: /login openrouter <api_key>"
      );
    }

    /* Validate key against OpenRouter endpoint */
    let details: Record<string, unknown> | undefined;
    try {
      const res = await fetch("https://openrouter.ai/api/v1/auth/key", {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(5000),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`OpenRouter rejected API key (${res.status}): ${errText}`);
      }

      const body = (await res.json()) as { data?: Record<string, unknown> };
      if (body.data) {
        details = {
          label: body.data.label,
          usage: body.data.usage,
          limit: body.data.limit,
        };
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.message.startsWith("OpenRouter rejected")) {
        throw err;
      }
      /* If network timeout or offline, allow setting key */
    }

    /* Persist to unified file auth store (~/.neo/auth.json) and macOS Keychain */
    FileAuthStore.setProvider("openrouter", { apiKey });
    try {
      writeGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, apiKey);
    } catch {}
    config.cloud.openrouterApiKey = apiKey;

    const masked =
      apiKey.length > 8
        ? `${apiKey.slice(0, 7)}...${apiKey.slice(-4)}`
        : "********";

    return {
      provider: this.id,
      name: this.name,
      authType: this.authType,
      authenticated: true,
      identity: masked,
      details,
    };
  }

  public async logout(): Promise<void> {
    FileAuthStore.deleteProvider("openrouter");
    try {
      deleteGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
    } catch {}
    config.cloud.openrouterApiKey = undefined;
  }
}
