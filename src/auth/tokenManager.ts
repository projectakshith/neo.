import { execSync } from "node:child_process";
import { config } from "../config.js";

export interface StoredTokenPayload {
  token: {
    access_token: string;
    token_type: string;
    refresh_token: string;
    expiry: string;
  };
  auth_method?: string;
  id_token?: string;
}

export class TokenManager {
  private static cachedToken: string | null = null;
  private static tokenExpiry: number = 0;

  /**
   * Retrieves an active Google access token from macOS Keychain,
   * refreshing it via Google OAuth if expired.
   */
  public static async getAccessToken(): Promise<string> {
    const now = Date.now();
    /* If cached token is valid for at least 60 more seconds, return it */
    if (this.cachedToken && this.tokenExpiry - now > 60_000) {
      return this.cachedToken;
    }

    /* Read from macOS keychain */
    const rawPayload = this.readFromKeychain(
      config.antigravity.keychainService,
      config.antigravity.keychainAccount
    );

    if (!rawPayload) {
      throw new Error(
        `Failed to locate credentials in macOS Keychain for service="${config.antigravity.keychainService}", account="${config.antigravity.keychainAccount}".`
      );
    }

    const payload = this.parseTokenPayload(rawPayload);
    const expiryTime = new Date(payload.token.expiry).getTime();

    /* If token is still valid */
    if (expiryTime - now > 60_000) {
      this.cachedToken = payload.token.access_token;
      this.tokenExpiry = expiryTime;
      return this.cachedToken;
    }

    /* If expired, refresh via OAuth refresh endpoint */
    const refreshed = await this.refreshToken(payload.token.refresh_token);
    this.cachedToken = refreshed.access_token;
    this.tokenExpiry = Date.now() + (refreshed.expires_in - 60) * 1000;
    return this.cachedToken;
  }

  private static readFromKeychain(service: string, account: string): string | null {
    try {
      const output = execSync(
        `security find-generic-password -s "${service}" -a "${account}" -w`,
        { encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }
      );
      return output.trim();
    } catch {
      return null;
    }
  }

  private static parseTokenPayload(raw: string): StoredTokenPayload {
    let clean = raw;
    const prefix = "go-keyring-base64:";
    if (clean.startsWith(prefix)) {
      clean = clean.slice(prefix.length);
    }
    const decoded = Buffer.from(clean, "base64").toString("utf8");
    return JSON.parse(decoded) as StoredTokenPayload;
  }

  private static async refreshToken(refreshToken: string): Promise<{ access_token: string; expires_in: number }> {
    const body = new URLSearchParams({
      client_id: config.antigravity.clientId,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to refresh Google OAuth token (${res.status}): ${errText}`);
    }

    return (await res.json()) as { access_token: string; expires_in: number };
  }
}
