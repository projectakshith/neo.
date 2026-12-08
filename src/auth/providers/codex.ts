import fs from "node:fs";
import path from "node:path";
import { spawn, execSync } from "node:child_process";
import { config } from "../../config.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";
import { FileAuthStore, type CodexStoreEntry } from "../store.js";
import { getRuntimeCredential } from "../runtimeCredentials.js";

interface CodexRateLimits {
  primary?: {
    usedPercent: number;
    windowDurationMins: number;
    resetsAt: number;
  };
  secondary?: {
    usedPercent: number;
    windowDurationMins: number;
    resetsAt: number;
  };
  planType?: string;
  resetCredits?: number;
}

function isTokenExpired(token: string): boolean {
  try {
    const parts = token.split(".");
    if (parts.length === 3) {
      const payload = JSON.parse(Buffer.from(parts[1], "base64").toString("utf8"));
      if (typeof payload.exp === "number") {
        return Date.now() >= payload.exp * 1000 - 60_000;
      }
    }
  } catch {}
  return false;
}

export class CodexAuthProvider implements AuthProvider {
  public readonly id = "codex";
  public readonly name = "Codex (ChatGPT)";
  public readonly authType = "oauth" as const;
  public readonly description =
    "ChatGPT Plus / Pro OAuth session managed by Codex CLI (~/.codex/auth.json).";

  private static cachedRateLimits: CodexRateLimits | null = null;
  private static lastRateLimitsProbe: number = 0;

  public static getCredentials(): { accessToken: string; accountId: string; email?: string } | null {
    const runtime = getRuntimeCredential("codex");
    if (typeof runtime?.accessToken === "string" && typeof runtime.accountId === "string") {
      return {
        accessToken: runtime.accessToken,
        accountId: runtime.accountId,
        email: typeof runtime.email === "string" ? runtime.email : undefined,
      };
    }
    if (process.env.CODEX_ACCESS_TOKEN && process.env.CODEX_ACCOUNT_ID) {
      return {
        accessToken: process.env.CODEX_ACCESS_TOKEN,
        accountId: process.env.CODEX_ACCOUNT_ID,
      };
    }

    /* 1. Query ~/.codex/auth.json first so Codex CLI's latest login/refresh wins */
    try {
      if (fs.existsSync(config.codex.authPath)) {
        const raw = fs.readFileSync(config.codex.authPath, "utf8");
        const auth = JSON.parse(raw);
        const tokens = auth.tokens || {};
        if (tokens.access_token && tokens.account_id && !isTokenExpired(tokens.access_token)) {
          let email: string | undefined;
          if (tokens.id_token) {
            try {
              const jwtPayload = JSON.parse(
                Buffer.from(tokens.id_token.split(".")[1], "base64").toString("utf8")
              );
              email = jwtPayload.email;
            } catch {}
          }

          FileAuthStore.setProvider("codex", {
            accessToken: tokens.access_token,
            accountId: tokens.account_id,
            refreshToken: tokens.refresh_token,
            email,
          });

          return {
            accessToken: tokens.access_token,
            accountId: tokens.account_id,
            email,
          };
        }
      }
    } catch {}

    /* 2. Fallback: Check unified file auth store (~/.neo/auth.json) */
    const stored = FileAuthStore.getProvider<CodexStoreEntry>("codex");
    if (stored?.accessToken && stored.accountId && !isTokenExpired(stored.accessToken)) {
      return {
        accessToken: stored.accessToken,
        accountId: stored.accountId,
        email: stored.email,
      };
    }

    return null;
  }

  public async getStatus(): Promise<AuthStatus> {
    const creds = CodexAuthProvider.getCredentials();
    if (!creds) {
      return {
        provider: this.id,
        name: this.name,
        authType: this.authType,
        authenticated: false,
        error: "No active Codex ChatGPT session found in ~/.codex/auth.json. Run `codex login` to authenticate.",
      };
    }

    /* Probe rate limits via codex app-server (cached for 30s) */
    const limits = await this.probeRateLimits();

    /* Discover models from cache */
    const models = this.getCachedModels();

    const details: Record<string, unknown> = {
      accountId: creds.accountId,
      models,
    };

    if (limits) {
      details.planType = limits.planType || "plus";
      if (limits.primary) {
        details.fiveHourUsedPercent = `${limits.primary.usedPercent}%`;
        details.fiveHourResetsAt = new Date(limits.primary.resetsAt * 1000).toISOString();
      }
      if (limits.secondary) {
        details.weeklyUsedPercent = `${limits.secondary.usedPercent}%`;
        details.weeklyResetsAt = new Date(limits.secondary.resetsAt * 1000).toISOString();
      }
      if (limits.resetCredits !== undefined) {
        details.availableResetCredits = limits.resetCredits;
      }
    }

    return {
      provider: this.id,
      name: this.name,
      authType: this.authType,
      authenticated: true,
      identity: creds.email || `Account: ${creds.accountId.slice(0, 8)}…`,
      details,
    };
  }

  private async probeRateLimits(): Promise<CodexRateLimits | null> {
    const now = Date.now();
    if (CodexAuthProvider.cachedRateLimits && now - CodexAuthProvider.lastRateLimitsProbe < 30_000) {
      return CodexAuthProvider.cachedRateLimits;
    }

    return new Promise<CodexRateLimits | null>((resolve) => {
      let resolved = false;
      const done = (res: CodexRateLimits | null) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          if (res) {
            CodexAuthProvider.cachedRateLimits = res;
            CodexAuthProvider.lastRateLimitsProbe = Date.now();
          }
          resolve(res);
        }
      };

      const timer = setTimeout(() => {
        try { proc.kill("SIGKILL"); } catch {}
        done(CodexAuthProvider.cachedRateLimits);
      }, 1500);

      let proc: any;
      try {
        proc = spawn("codex", ["app-server", "--listen", "stdio://"], {
          stdio: ["pipe", "pipe", "ignore"],
        });

        const send = (message: unknown) => {
          if (resolved || proc.stdin.destroyed) return;
          try {
            proc.stdin.write(`${JSON.stringify(message)}\n`);
          } catch {
            done(CodexAuthProvider.cachedRateLimits);
          }
        };

        let stdoutBuffer = "";

        proc.stdout.on("data", (chunk: Buffer) => {
          stdoutBuffer += chunk.toString("utf8");
          const lines = stdoutBuffer.split("\n");
          stdoutBuffer = lines.pop() || "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const msg = JSON.parse(trimmed);
              if (msg.id === 1) {
                /* Handshake initialized */
                send({ method: "initialized", params: {} });
                send({ id: 2, method: "account/rateLimits/read", params: {} });
              } else if (msg.id === 2) {
                clearTimeout(timer);
                const r = msg.result?.rateLimits;
                const credits = msg.result?.rateLimitResetCredits?.availableCount ?? 0;
                const limits: CodexRateLimits = {
                  primary: r?.primary,
                  secondary: r?.secondary,
                  planType: r?.planType || "plus",
                  resetCredits: credits,
                };
                try { proc.kill(); } catch {}
                done(limits);
                return;
              }
            } catch {}
          }
        });

        proc.stdin.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code === "EPIPE") {
            try { proc.kill(); } catch {}
            done(CodexAuthProvider.cachedRateLimits);
            return;
          }
          done(null);
        });

        proc.on("error", () => {
          done(null);
        });

        proc.on("exit", () => {
          done(CodexAuthProvider.cachedRateLimits);
        });

        /* Step 1: Send initialize */
        send({
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "neo", title: "Neo", version: "0.1.0" },
            capabilities: { experimentalApi: true },
          },
        });
      } catch {
        clearTimeout(timer);
        done(null);
      }
    });
  }

  private getCachedModels(): string[] {
    try {
      const modelsCachePath = config.codex.authPath.replace("auth.json", "models_cache.json");
      if (fs.existsSync(modelsCachePath)) {
        const raw = fs.readFileSync(modelsCachePath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.models)) {
          return parsed.models.map((m: any) => m.id || m.slug).filter(Boolean);
        }
      }
    } catch {}
    return ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"];
  }

  public async login(options?: LoginOptions): Promise<AuthStatus> {
    const token =
      (typeof options?.accessToken === "string" ? options.accessToken.trim() : "") ||
      (typeof options?.token === "string" ? options.token.trim() : "") ||
      (typeof options?.apiKey === "string" ? options.apiKey.trim() : "");

    if (token) {
      const accountId =
        (typeof options?.accountId === "string" ? options.accountId.trim() : "") ||
        "default";

      let currentAuth: Record<string, any> = {
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: {},
        last_refresh: new Date().toISOString(),
      };

      if (fs.existsSync(config.codex.authPath)) {
        try {
          currentAuth = JSON.parse(fs.readFileSync(config.codex.authPath, "utf8"));
        } catch {}
      }

      currentAuth.auth_mode = "chatgpt";
      currentAuth.tokens = {
        ...(currentAuth.tokens || {}),
        access_token: token,
        account_id: accountId !== "default" ? accountId : currentAuth.tokens?.account_id || "default",
        refresh_token:
          (typeof options?.refreshToken === "string" ? options.refreshToken.trim() : "") ||
          currentAuth.tokens?.refresh_token,
      };
      currentAuth.last_refresh = new Date().toISOString();

      const dir = path.dirname(config.codex.authPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      fs.writeFileSync(config.codex.authPath, JSON.stringify(currentAuth, null, 2), {
        mode: 0o600,
      });

      /* Save to unified file auth store (~/.neo/auth.json) */
      FileAuthStore.setProvider("codex", {
        accessToken: token,
        accountId: accountId !== "default" ? accountId : currentAuth.tokens?.account_id || "default",
        refreshToken:
          (typeof options?.refreshToken === "string" ? options.refreshToken.trim() : "") ||
          currentAuth.tokens?.refresh_token,
      });

      return this.getStatus();
    }

    /* Check if already authenticated */
    const currentStatus = await this.getStatus();
    if (currentStatus.authenticated) {
      return currentStatus;
    }

    throw new Error(
      "Codex token required. Usage: /login codex <access_token> (or run `codex login` in terminal)"
    );
  }

  public async logout(): Promise<void> {
    FileAuthStore.deleteProvider("codex");
    if (fs.existsSync(config.codex.authPath)) {
      try {
        fs.unlinkSync(config.codex.authPath);
      } catch {}
    }
  }
}
