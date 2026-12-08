import { ApiKeyPool } from "../apiKeyPool.js";
import { readGenericPassword, writeGenericPassword, deleteGenericPassword } from "../keychain.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";

type BasicApiKeyProviderOptions = {
  id: string;
  name: string;
  description: string;
  envName: string;
  keychainService: string;
  getConfiguredKey: () => string | undefined;
  setConfiguredKey: (key: string | undefined) => void;
};

/** API-key auth wrapper for OpenAI-compatible providers that share the same key lifecycle. */
export class BasicApiKeyAuthProvider implements AuthProvider {
  public readonly id: string;
  public readonly name: string;
  public readonly description: string;
  public readonly authType = "api_key" as const;
  private readonly options: BasicApiKeyProviderOptions;

  constructor(options: BasicApiKeyProviderOptions) {
    this.options = options;
    this.id = options.id;
    this.name = options.name;
    this.description = options.description;
  }

  private keys(): string[] {
    const keychainKey = readGenericPassword(this.options.keychainService, "api_key");
    return ApiKeyPool.keys(this.id, this.options.envName, keychainKey || this.options.getConfiguredKey());
  }

  public async getStatus(): Promise<AuthStatus> {
    const keys = this.keys();
    const key = keys[0];
    if (!key) {
      return {
        provider: this.id,
        name: this.name,
        authType: this.authType,
        authenticated: false,
        error: `No ${this.options.envName} configured. Set it in ~/.neo/.env or the environment.`,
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
    if (!apiKey) throw new Error(`${this.name} API key required. Supply apiKey to the login request.`);
    writeGenericPassword(this.options.keychainService, "api_key", apiKey);
    this.options.setConfiguredKey(apiKey);
    return this.getStatus();
  }

  public async logout(): Promise<void> {
    deleteGenericPassword(this.options.keychainService, "api_key");
    this.options.setConfiguredKey(undefined);
  }
}
