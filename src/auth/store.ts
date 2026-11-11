import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export interface ClaudeStoreEntry {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  email?: string;
  subscriptionType?: string;
  organization?: string;
}

export interface CodexStoreEntry {
  accessToken: string;
  accountId: string;
  refreshToken?: string;
  email?: string;
  planType?: string;
}

export interface AntigravityStoreEntry {
  accessToken: string;
  refreshToken?: string;
  expiry?: string;
  email?: string;
  projectId?: string;
}

export interface OpenRouterStoreEntry {
  apiKey: string;
}

export interface OpenCodeStoreEntry {
  apiKey?: string;
  token?: string;
  orgId?: string;
}

export interface AuthStoreData {
  version: 1;
  providers: {
    claude?: ClaudeStoreEntry;
    codex?: CodexStoreEntry;
    antigravity?: AntigravityStoreEntry;
    openrouter?: OpenRouterStoreEntry;
    opencode?: OpenCodeStoreEntry;
    [key: string]: unknown;
  };
}

export class FileAuthStore {
  private static cachedData: AuthStoreData | null = null;
  private static authDir = path.join(os.homedir(), ".neo");
  private static authPath = path.join(os.homedir(), ".neo", "auth.json");

  public static getPath(): string {
    return this.authPath;
  }

  public static load(): AuthStoreData {
    if (this.cachedData) {
      return this.cachedData;
    }

    try {
      if (fs.existsSync(this.authPath)) {
        const raw = fs.readFileSync(this.authPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.providers) {
          this.cachedData = parsed as AuthStoreData;
          return this.cachedData;
        }
      }
    } catch {
      // Fallback to empty store
    }

    const defaultData: AuthStoreData = {
      version: 1,
      providers: {},
    };
    this.cachedData = defaultData;
    return defaultData;
  }

  public static save(data: AuthStoreData): void {
    try {
      if (!fs.existsSync(this.authDir)) {
        fs.mkdirSync(this.authDir, { recursive: true, mode: 0o700 });
      }

      this.cachedData = data;
      const json = JSON.stringify(data, null, 2);
      const tmpPath = `${this.authPath}.tmp.${Date.now()}`;
      fs.writeFileSync(tmpPath, json, { mode: 0o600 });
      fs.renameSync(tmpPath, this.authPath);
    } catch (err) {
      // If disk write fails, in-memory state remains intact
    }
  }

  public static getProvider<T = unknown>(providerId: string): T | undefined {
    const data = this.load();
    return data.providers[providerId.toLowerCase()] as T | undefined;
  }

  public static setProvider<T = unknown>(providerId: string, entry: T): void {
    const data = this.load();
    data.providers[providerId.toLowerCase()] = entry as any;
    this.save(data);
  }

  public static deleteProvider(providerId: string): void {
    const data = this.load();
    delete data.providers[providerId.toLowerCase()];
    this.save(data);
  }

  public static clearCache(): void {
    this.cachedData = null;
  }
}
