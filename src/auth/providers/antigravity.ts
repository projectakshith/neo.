import { config } from "../../config.js";
import { TokenManager } from "../tokenManager.js";
import { deleteGenericPassword } from "../keychain.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";
import { antigravityQuotaCache } from "../antigravityQuota.js";
import { FileAuthStore } from "../store.js";

export class AntigravityAuthProvider implements AuthProvider {
  public readonly id = "antigravity";
  public readonly name = "Antigravity (Google Cloud Code)";
  public readonly authType = "oauth" as const;
  public readonly description =
    "Browser-based Google OAuth loopback, storing credentials securely in macOS Keychain.";

  public async getStatus(): Promise<AuthStatus> {
    const info = TokenManager.getAuthInfo();
    let email = info.email;
    if (info.authenticated && !email) {
      try {
        const accessToken = await TokenManager.getAccessToken();
        const response = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (response.ok) {
          const profile = (await response.json()) as { email?: string };
          email = profile.email;
        }
      } catch {
        // Account identity is optional; keep authentication status available offline.
      }
    }
    const quotaSnapshot = info.authenticated ? antigravityQuotaCache.getCached() : null;
    const quota = quotaSnapshot?.gemini;
    const fiveHour = quota?.fiveHour;
    const weekly = quota?.weekly;
    return {
      provider: this.id,
      name: this.name,
      authType: this.authType,
      authenticated: info.authenticated,
      identity: email,
      expiry: info.expiry,
      details: {
        service: info.service,
        account: info.account,
        ...(fiveHour ? {
          fiveHourUsedPercent: `${Math.round(100 - fiveHour.remainingPercent)}%`,
          fiveHourResetsAt: fiveHour.resetsAt,
        } : {}),
        ...(weekly ? {
          weeklyUsedPercent: `${Math.round(100 - weekly.remainingPercent)}%`,
          weeklyResetsAt: weekly.resetsAt,
        } : {}),
        ...(quota && quotaSnapshot ? {
          quotaSource: "Antigravity quota summary API",
          quotaFetchedAt: new Date(quotaSnapshot.fetchedAt).toISOString(),
        } : {}),
      },
      error: info.authenticated ? undefined : "No Google Cloud credentials in macOS Keychain",
    };
  }

  public async login(_options?: LoginOptions): Promise<AuthStatus> {
    await TokenManager.login();
    return this.getStatus();
  }

  public async logout(): Promise<void> {
    FileAuthStore.deleteProvider("antigravity");
    deleteGenericPassword(
      config.antigravity.keychainService,
      config.antigravity.keychainAccount
    );
  }
}
