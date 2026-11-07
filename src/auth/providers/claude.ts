import { execSync } from "node:child_process";
import { config } from "../../config.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";
import { claudeQuotaCache } from "../claudeQuota.js";

interface ClaudeKeychainPayload {
  claudeAiOauth: {
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    refreshTokenExpiresAt?: number;
    scopes: string[];
    subscriptionType?: string;
    rateLimitTier?: string;
  };
}

interface ClaudeRateLimits {
  fiveHour?: {
    usedPercent: number;
    resetsAt: number;
  };
  weekly?: {
    usedPercent: number;
    resetsAt: number;
  };
}

export class ClaudeAuthProvider implements AuthProvider {
  public readonly id = "claude";
  public readonly name = "Claude (Anthropic)";
  public readonly authType = "oauth" as const;
  public readonly description =
    "Claude Pro / Team OAuth session managed via Claude Code Keychain credentials.";

  private static cachedRateLimits: ClaudeRateLimits | null = null;
  private static lastRateLimitsProbe: number = 0;

  public static updateRateLimits(fiveHourPercent?: number, fiveHourReset?: number, weeklyPercent?: number, weeklyReset?: number) {
    if (!ClaudeAuthProvider.cachedRateLimits) {
      ClaudeAuthProvider.cachedRateLimits = {};
    }
    if (fiveHourPercent !== undefined) {
      ClaudeAuthProvider.cachedRateLimits.fiveHour = {
        usedPercent: Math.round(fiveHourPercent * 100),
        resetsAt: fiveHourReset || Math.floor(Date.now() / 1000) + 18000,
      };
    }
    if (weeklyPercent !== undefined) {
      ClaudeAuthProvider.cachedRateLimits.weekly = {
        usedPercent: Math.round(weeklyPercent * 100),
        resetsAt: weeklyReset || Math.floor(Date.now() / 1000) + 604800,
      };
    }
    ClaudeAuthProvider.lastRateLimitsProbe = Date.now();
  }

  public static getCredentials(): {
    accessToken: string;
    refreshToken?: string;
    email?: string;
    subscriptionType?: string;
  } | null {
    if (process.env.CLAUDE_ACCESS_TOKEN) {
      return {
        accessToken: process.env.CLAUDE_ACCESS_TOKEN,
        subscriptionType: "pro",
      };
    }

    try {
      const stdout = execSync(
        `security find-generic-password -s "${config.claude.keychainService}" -w`,
        { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }
      );
      const parsed: ClaudeKeychainPayload = JSON.parse(stdout.trim());
      if (parsed?.claudeAiOauth?.accessToken) {
        /* Check if access token is expiring within 60 seconds */
        const now = Date.now();
        if (
          parsed.claudeAiOauth.expiresAt &&
          now >= parsed.claudeAiOauth.expiresAt - 60000 &&
          parsed.claudeAiOauth.refreshToken
        ) {
          ClaudeAuthProvider.refreshTokenSync(parsed);
        }

        return {
          accessToken: parsed.claudeAiOauth.accessToken,
          refreshToken: parsed.claudeAiOauth.refreshToken,
          subscriptionType: parsed.claudeAiOauth.subscriptionType || "pro",
        };
      }
    } catch {}

    return null;
  }

  private static refreshTokenSync(current: ClaudeKeychainPayload) {
    try {
      const res = execSync(
        `curl -s -X POST "${config.claude.tokenUrl}" ` +
          `-H "Content-Type: application/json" ` +
          `-d '${JSON.stringify({
            grant_type: "refresh_token",
            refresh_token: current.claudeAiOauth.refreshToken,
            client_id: config.claude.clientId,
            scope: current.claudeAiOauth.scopes.join(" "),
          })}'`,
        { encoding: "utf8", timeout: 10000 }
      );

      const refreshed = JSON.parse(res);
      if (refreshed?.access_token) {
        current.claudeAiOauth.accessToken = refreshed.access_token;
        if (refreshed.refresh_token) {
          current.claudeAiOauth.refreshToken = refreshed.refresh_token;
        }
        current.claudeAiOauth.expiresAt = Date.now() + (refreshed.expires_in || 28800) * 1000;

        /* Write back to Keychain */
        execSync(
          `security add-generic-password -U -s "${config.claude.keychainService}" -a "${process.env.USER || "user"}" -w '${JSON.stringify(current)}'`,
          { stdio: "ignore" }
        );
      }
    } catch {}
  }

  public async getStatus(): Promise<AuthStatus> {
    const creds = ClaudeAuthProvider.getCredentials();
    if (!creds) {
      return {
        provider: this.id,
        name: this.name,
        authType: this.authType,
        authenticated: false,
        error:
          "No active Claude Pro OAuth session found in Keychain. Run `claude auth login` or set CLAUDE_ACCESS_TOKEN.",
      };
    }

    const cliQuota = claudeQuotaCache.getCached();

    let email = creds.email;
    let orgName = "Personal Organization";
    let orgType = creds.subscriptionType || "claude_pro";

    /* Query bootstrap endpoint for account metadata */
    try {
      const resp = await fetch(`${config.claude.baseUrl}/api/claude_cli/bootstrap`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "anthropic-version": "2023-06-01",
          Authorization: `Bearer ${creds.accessToken}`,
        },
      });

      if (resp.ok) {
        const data = (await resp.json()) as any;
        if (data?.oauth_account) {
          email = data.oauth_account.account_email || email;
          orgName = data.oauth_account.organization_name || orgName;
          orgType = data.oauth_account.organization_type || orgType;
        }
      }
    } catch {}

    const details: Record<string, unknown> = {
      email,
      organization: orgName,
      subscriptionType: orgType,
      models: [
        "claude-opus-5-5",
        "claude-sonnet-5",
        "claude-haiku-4-5",
        "claude-opus-4-5",
        "claude-sonnet-4-5",
      ],
    };

    const headerLimits = ClaudeAuthProvider.cachedRateLimits;
    const cliIsNewer = Boolean(cliQuota && ClaudeAuthProvider.lastRateLimitsProbe < cliQuota.fetchedAt);
    if (cliIsNewer && cliQuota) {
      details.fiveHourUsedPercent = `${cliQuota.fiveHourUsedPercent}%`;
      details.weeklyUsedPercent = `${cliQuota.weeklyUsedPercent}%`;
      if (cliQuota.fiveHourReset) details.fiveHourResetsAt = cliQuota.fiveHourReset;
      if (cliQuota.weeklyReset) details.weeklyResetsAt = cliQuota.weeklyReset;
      details.quotaSource = "claude --print /usage";
      details.quotaFetchedAt = new Date(cliQuota.fetchedAt).toISOString();
    } else if (headerLimits) {
      if (headerLimits.fiveHour) {
        details.fiveHourUsedPercent = `${headerLimits.fiveHour.usedPercent}%`;
        details.fiveHourResetsAt = new Date(
          headerLimits.fiveHour.resetsAt * 1000
        ).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      }
      if (headerLimits.weekly) {
        details.weeklyUsedPercent = `${headerLimits.weekly.usedPercent}%`;
        details.weeklyResetsAt = new Date(
          headerLimits.weekly.resetsAt * 1000
        ).toLocaleDateString();
      }
      details.quotaSource = "Claude inference response headers";
    }

    return {
      provider: this.id,
      name: this.name,
      authType: this.authType,
      authenticated: true,
      identity: email,
      details,
    };
  }

  public async login(options?: LoginOptions): Promise<AuthStatus> {
    const token =
      (typeof options?.accessToken === "string" ? options.accessToken.trim() : "") ||
      (typeof options?.token === "string" ? options.token.trim() : "") ||
      (typeof options?.apiKey === "string" ? options.apiKey.trim() : "");

    if (token) {
      let orgType = "claude_pro";
      try {
        const resp = await fetch(`${config.claude.baseUrl}/api/claude_cli/bootstrap`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
            Authorization: `Bearer ${token}`,
          },
        });
        if (resp.ok) {
          const data = (await resp.json()) as any;
          if (data?.oauth_account?.organization_type) {
            orgType = data.oauth_account.organization_type;
          }
        } else {
          const errText = await resp.text();
          throw new Error(`Token validation failed (${resp.status}): ${errText}`);
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.message.startsWith("Token validation failed")) {
          throw err;
        }
        /* Network error or offline - proceed with saving */
      }

      /* Get existing credentials from Keychain if any, to preserve refresh token & scopes */
      let existingPayload: ClaudeKeychainPayload | null = null;
      try {
        const stdout = execSync(
          `security find-generic-password -s "${config.claude.keychainService}" -w`,
          { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }
        );
        existingPayload = JSON.parse(stdout.trim());
      } catch {}

      const payload: ClaudeKeychainPayload = {
        claudeAiOauth: {
          accessToken: token,
          refreshToken:
            (typeof options?.refreshToken === "string" ? options.refreshToken.trim() : "") ||
            existingPayload?.claudeAiOauth?.refreshToken ||
            "",
          expiresAt: Date.now() + 30 * 24 * 3600 * 1000,
          scopes: existingPayload?.claudeAiOauth?.scopes || ["user:read", "user:write"],
          subscriptionType: orgType,
        },
      };

      try {
        execSync(
          `security add-generic-password -U -s "${config.claude.keychainService}" -a "${process.env.USER || "user"}" -w '${JSON.stringify(payload)}'`,
          { stdio: "ignore" }
        );
      } catch (err: unknown) {
        throw new Error(
          `Failed to save Claude credentials to Keychain: ${err instanceof Error ? err.message : String(err)}`
        );
      }

      return this.getStatus();
    }

    const currentStatus = await this.getStatus();
    if (currentStatus.authenticated) {
      return currentStatus;
    }

    throw new Error(
      "Claude access token required. Usage: /login claude <access_token> (or run `claude auth login` in terminal)"
    );
  }

  public async logout(): Promise<void> {
    try {
      execSync(`security delete-generic-password -s "${config.claude.keychainService}"`, {
        stdio: "ignore",
      });
    } catch {}
  }
}
