import { config } from "../../config.js";
import { ApiKeyPool } from "../apiKeyPool.js";
import { deleteGenericPassword, readGenericPassword, writeGenericPassword } from "../keychain.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";

const KEYCHAIN_SERVICE = "orcarouter";
const KEYCHAIN_ACCOUNT = "api_key";

export class OrcaRouterAuthProvider implements AuthProvider {
  public readonly id = "orcarouter";
  public readonly name = "OrcaRouter";
  public readonly authType = "api_key" as const;
  public readonly description = "OrcaRouter OpenAI-compatible model gateway.";

  public static getApiKey(): string | null {
    const keys = ApiKeyPool.keys("orcarouter", "ORCAROUTER_API_KEY", readGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT));
    return keys[0] ?? null;
  }

  public static nextApiKey(): string | null {
    return ApiKeyPool.next("orcarouter", "ORCAROUTER_API_KEY", readGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT));
  }

  public async getStatus(): Promise<AuthStatus> {
    const keys = ApiKeyPool.keys("orcarouter", "ORCAROUTER_API_KEY", readGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT));
    const key = keys[0];
    if (!key) {
      return { provider: this.id, name: this.name, authType: this.authType, authenticated: false,
        error: "No OrcaRouter API key configured. Run `neo login orcarouter` or set ORCAROUTER_API_KEY." };
    }
    return {
      provider: this.id, name: this.name, authType: this.authType, authenticated: true,
      identity: key.length > 8 ? `${key.slice(0, 6)}...${key.slice(-4)}` : "********",
      details: { accountKeys: keys.length },
    };
  }

  public async login(options?: LoginOptions): Promise<AuthStatus> {
    const apiKey = typeof options?.apiKey === "string" ? options.apiKey.trim() : "";
    if (!apiKey) throw new Error("OrcaRouter API key required. Run `neo login orcarouter` and enter it at the secure prompt.");
    writeGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, apiKey);
    config.orcarouter.apiKey = apiKey;
    return this.getStatus();
  }

  public async logout(): Promise<void> {
    deleteGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
    config.orcarouter.apiKey = undefined;
  }
}
