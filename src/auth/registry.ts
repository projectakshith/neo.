import type { AuthProvider, AuthStatus, LoginOptions } from "./types.js";
import { CodexAuthProvider } from "./providers/codex.js";
import { ClaudeAuthProvider } from "./providers/claude.js";
import { AntigravityAuthProvider } from "./providers/antigravity.js";
import { OpenRouterAuthProvider } from "./providers/openrouter.js";
import { LocalAuthProvider } from "./providers/local.js";
import { OpenCodeAuthProvider } from "./providers/opencode.js";
import { NvidiaAuthProvider } from "./providers/nvidia.js";
import { OrcaRouterAuthProvider } from "./providers/orcarouter.js";
import { BasicApiKeyAuthProvider } from "./providers/basicApiKey.js";
import { config } from "../config.js";

export class AuthRegistry {
  private providers: Map<string, AuthProvider> = new Map();

  constructor() {
    /* Register built-in default providers */
    this.register(new CodexAuthProvider());
    this.register(new ClaudeAuthProvider());
    this.register(new AntigravityAuthProvider());
    this.register(new OpenRouterAuthProvider());
    this.register(new OpenCodeAuthProvider());
    this.register(new NvidiaAuthProvider());
    this.register(new OrcaRouterAuthProvider());
    this.register(new BasicApiKeyAuthProvider({
      id: "electronhub",
      name: "Electron Hub",
      description: "OpenAI-compatible access to Electron Hub's model catalog.",
      envName: "ELECTRONHUB_API_KEY",
      keychainService: "electronhub",
      getConfiguredKey: () => config.electronhub.apiKey,
      setConfiguredKey: (key) => { config.electronhub.apiKey = key; },
    }));
    this.register(new BasicApiKeyAuthProvider({
      id: "numes",
      name: "Numes",
      description: "OpenAI-compatible inference API through the Numes marketplace.",
      envName: "NUMES_API_KEY",
      keychainService: "numes",
      getConfiguredKey: () => config.numes.apiKey,
      setConfiguredKey: (key) => { config.numes.apiKey = key; },
    }));
    this.register(new LocalAuthProvider());
  }

  /**
   * Registers a new or custom AuthProvider.
   * Enables runtime extensibility for OpenAI, Anthropic, or proprietary providers.
   */
  public register(provider: AuthProvider): void {
    this.providers.set(provider.id.toLowerCase(), provider);
  }

  public get(id: string): AuthProvider | undefined {
    return this.providers.get(id.toLowerCase());
  }

  public getAll(): AuthProvider[] {
    return Array.from(this.providers.values());
  }

  public getProvidersSummary(): Array<{
    id: string;
    name: string;
    authType: string;
    description: string;
  }> {
    return this.getAll().map((p) => ({
      id: p.id,
      name: p.name,
      authType: p.authType,
      description: p.description,
    }));
  }

  public async getAllStatuses(): Promise<AuthStatus[]> {
    const statuses = await Promise.all(
      this.getAll().map((p) => p.getStatus().catch((err: unknown) => ({
        provider: p.id,
        name: p.name,
        authType: p.authType,
        authenticated: false,
        error: err instanceof Error ? err.message : String(err),
      })))
    );
    return statuses;
  }

  public async getStatus(id?: string): Promise<AuthStatus | AuthStatus[]> {
    if (id) {
      const provider = this.get(id);
      if (!provider) {
        throw new Error(`Unknown auth provider: ${id}. Available: ${Array.from(this.providers.keys()).join(", ")}`);
      }
      return provider.getStatus();
    }
    return this.getAllStatuses();
  }

  public async login(id: string, options?: LoginOptions): Promise<AuthStatus> {
    const provider = this.get(id);
    if (!provider) {
      throw new Error(
        `Unknown auth provider: '${id}'. Supported providers: ${Array.from(this.providers.keys()).join(", ")}`
      );
    }
    return provider.login(options);
  }

  public async logout(id: string): Promise<void> {
    const provider = this.get(id);
    if (!provider) {
      throw new Error(`Unknown auth provider: '${id}'`);
    }
    if (provider.logout) {
      await provider.logout();
    }
  }
}

export const authRegistry = new AuthRegistry();
