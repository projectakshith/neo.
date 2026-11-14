import { config } from "../../config.js";
import { ApiKeyPool } from "../apiKeyPool.js";
import { deleteGenericPassword, readGenericPassword, writeGenericPassword } from "../keychain.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";

const KEYCHAIN_SERVICE = "nvidia-nim";
const KEYCHAIN_ACCOUNT = "api_key";

export class NvidiaAuthProvider implements AuthProvider {
  public readonly id = "nvidia";
  public readonly name = "NVIDIA NIM";
  public readonly authType = "api_key" as const;
  public readonly description = "NVIDIA API Catalog NIM endpoints using an NVIDIA Developer API key.";

  public static getApiKey(): string | null {
    const keys = ApiKeyPool.keys("nvidia", "NVIDIA_API_KEY", readGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT));
    return keys[0] ?? null;
  }

  public static nextApiKey(): string | null {
    return ApiKeyPool.next("nvidia", "NVIDIA_API_KEY", readGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT));
  }

  public async getStatus(): Promise<AuthStatus> {
    const keys = ApiKeyPool.keys("nvidia", "NVIDIA_API_KEY", readGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT));
    const key = keys[0];
    if (!key) {
      return {
        provider: this.id,
        name: this.name,
        authType: this.authType,
        authenticated: false,
        error: "No NVIDIA API key configured. Run `neo login nvidia` or set NVIDIA_API_KEY in your environment.",
      };
    }

    return {
      provider: this.id,
      name: this.name,
      authType: this.authType,
      authenticated: true,
      identity: key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : "********",
      details: { accountKeys: keys.length },
    };
  }

  public async login(options?: LoginOptions): Promise<AuthStatus> {
    const apiKey = typeof options?.apiKey === "string" ? options.apiKey.trim() : "";
    if (!apiKey) throw new Error("NVIDIA API key required. Run `neo login nvidia` and enter it at the secure prompt.");

    writeGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, apiKey);
    config.nvidia.apiKey = apiKey;
    return this.getStatus();
  }

  public async logout(): Promise<void> {
    deleteGenericPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
    config.nvidia.apiKey = undefined;
  }
}
