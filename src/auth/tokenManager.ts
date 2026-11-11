import { execSync } from "node:child_process";
import { config } from "../config.js";
import { FileAuthStore, type AntigravityStoreEntry } from "./store.js";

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
   * Retrieves an active Google access token from ~/.neo/auth.json or macOS Keychain,
   * refreshing it via Google OAuth if expired.
   */
  public static async getAccessToken(): Promise<string> {
    const now = Date.now();
    /* If cached token is valid for at least 60 more seconds, return it */
    if (this.cachedToken && this.tokenExpiry - now > 60_000) {
      return this.cachedToken;
    }

    /* Fast path: Check unified file auth store (~/.neo/auth.json) */
    const stored = FileAuthStore.getProvider<AntigravityStoreEntry>("antigravity");
    if (stored && (stored.accessToken || (stored as any).access_token)) {
      const accessToken = stored.accessToken || (stored as any).access_token;
      const refreshToken = stored.refreshToken || (stored as any).refresh_token;
      const expiry = stored.expiry ? new Date(stored.expiry).getTime() : 0;
      if (expiry - now > 60_000) {
        this.cachedToken = accessToken;
        this.tokenExpiry = expiry;
        return accessToken;
      }
      if (refreshToken) {
        try {
          const refreshed = await this.refreshStoredToken(stored);
          this.cachedToken = refreshed.access_token;
          this.tokenExpiry = Date.now() + (refreshed.expires_in - 60) * 1000;
          return this.cachedToken;
        } catch {
          // If refresh fails, fall back to keychain check
        }
      }
    }

    /* Fallback: Read from macOS keychain and migrate to ~/.neo/auth.json */
    const rawPayload = this.readFromKeychain(
      config.antigravity.keychainService,
      config.antigravity.keychainAccount
    );

    if (!rawPayload) {
      if (stored?.accessToken) {
        return stored.accessToken;
      }
      throw new Error(
        `Failed to locate credentials for Antigravity in ~/.neo/auth.json or macOS Keychain.`
      );
    }

    const payload = this.parseTokenPayload(rawPayload);
    const expiryTime = new Date(payload.token.expiry).getTime();

    /* If token is still valid */
    if (expiryTime - now > 60_000) {
      this.cachedToken = payload.token.access_token;
      this.tokenExpiry = expiryTime;

      let email: string | undefined;
      if (payload.id_token) {
        try {
          const jwt = JSON.parse(
            Buffer.from(payload.id_token.split(".")[1], "base64").toString("utf8")
          );
          email = jwt.email;
        } catch {}
      }

      FileAuthStore.setProvider("antigravity", {
        accessToken: payload.token.access_token,
        refreshToken: payload.token.refresh_token,
        expiry: payload.token.expiry,
        email,
      });

      return this.cachedToken;
    }

    /* If expired, refresh via OAuth refresh endpoint */
    const refreshed = await this.refreshToken(payload);
    this.cachedToken = refreshed.access_token;
    this.tokenExpiry = Date.now() + (refreshed.expires_in - 60) * 1000;
    return this.cachedToken;
  }

  public static hasAuthToken(): boolean {
    const stored = FileAuthStore.getProvider<AntigravityStoreEntry>("antigravity");
    if (stored?.accessToken || (stored as any)?.access_token) {
      return true;
    }
    return Boolean(
      this.readFromKeychain(
        config.antigravity.keychainService,
        config.antigravity.keychainAccount
      )
    );
  }

  public static getAuthInfo(): {
    authenticated: boolean;
    email?: string;
    expiry?: string;
    service: string;
    account: string;
  } {
    const stored = FileAuthStore.getProvider<AntigravityStoreEntry>("antigravity");
    if (stored && (stored.accessToken || (stored as any).access_token)) {
      return {
        authenticated: true,
        email: stored.email,
        expiry: stored.expiry,
        service: "file",
        account: "~/.neo/auth.json",
      };
    }

    const raw = this.readFromKeychain(
      config.antigravity.keychainService,
      config.antigravity.keychainAccount
    );
    if (!raw) {
      return {
        authenticated: false,
        service: config.antigravity.keychainService,
        account: config.antigravity.keychainAccount,
      };
    }

    try {
      const payload = this.parseTokenPayload(raw);
      let email: string | undefined;
      if (payload.id_token) {
        try {
          const jwt = JSON.parse(
            Buffer.from(payload.id_token.split(".")[1], "base64").toString("utf8")
          );
          email = jwt.email;
        } catch {}
      }

      FileAuthStore.setProvider("antigravity", {
        accessToken: payload.token.access_token,
        refreshToken: payload.token.refresh_token,
        expiry: payload.token.expiry,
        email,
      });

      return {
        authenticated: true,
        email,
        expiry: payload.token.expiry,
        service: config.antigravity.keychainService,
        account: config.antigravity.keychainAccount,
      };
    } catch {
      return {
        authenticated: false,
        service: config.antigravity.keychainService,
        account: config.antigravity.keychainAccount,
      };
    }
  }

  public static writeToKeychain(
    service: string,
    account: string,
    payload: StoredTokenPayload
  ): void {
    const json = JSON.stringify(payload);
    const b64 = Buffer.from(json, "utf8").toString("base64");
    const raw = `go-keyring-base64:${b64}`;
    execSync(
      `security add-generic-password -s "${service}" -a "${account}" -U -w "${raw}"`,
      { stdio: ["pipe", "pipe", "ignore"] }
    );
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

  private static async refreshStoredToken(
    stored: AntigravityStoreEntry
  ): Promise<{ access_token: string; expires_in: number }> {
    const refreshToken = stored.refreshToken || (stored as any).refresh_token;
    if (!refreshToken) {
      throw new Error("No refresh token available to refresh Antigravity credentials.");
    }
    const body = new URLSearchParams({
      client_id: config.antigravity.clientId,
      client_secret: config.antigravity.clientSecret,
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

    const data = (await res.json()) as { access_token: string; expires_in: number };
    stored.accessToken = data.access_token;
    stored.expiry = new Date(Date.now() + data.expires_in * 1000).toISOString();
    FileAuthStore.setProvider("antigravity", stored);

    return data;
  }

  private static async refreshToken(
    payload: StoredTokenPayload
  ): Promise<{ access_token: string; expires_in: number }> {
    const body = new URLSearchParams({
      client_id: config.antigravity.clientId,
      client_secret: config.antigravity.clientSecret,
      grant_type: "refresh_token",
      refresh_token: payload.token.refresh_token,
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

    const data = (await res.json()) as { access_token: string; expires_in: number };

    /* Update in-memory payload and persist updated credentials to keychain */
    payload.token.access_token = data.access_token;
    payload.token.expiry = new Date(Date.now() + data.expires_in * 1000).toISOString();

    try {
      this.writeToKeychain(
        config.antigravity.keychainService,
        config.antigravity.keychainAccount,
        payload
      );
    } catch {
      /* Non-fatal if keychain update fails */
    }

    return data;
  }

  public static async login(): Promise<string> {
    const http = await import("node:http");
    return new Promise((resolve, reject) => {
      let port = 0;
      const server = http.createServer(async (req, res) => {
        try {
          const parsed = new URL(req.url || "/", `http://${req.headers.host}`);
          if (parsed.pathname === "/oauth2callback") {
            const code = parsed.searchParams.get("code");
            const err = parsed.searchParams.get("error");
            if (err) {
              res.writeHead(400, { "Content-Type": "text/html" });
              res.end(`<h2>Authentication error: ${err}</h2>`);
              server.close();
              reject(new Error(`OAuth error: ${err}`));
              return;
            }
            if (!code) {
              res.writeHead(400, { "Content-Type": "text/html" });
              res.end("<h2>Missing authorization code</h2>");
              server.close();
              reject(new Error("Missing authorization code"));
              return;
            }

            const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
            const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({
                client_id: config.antigravity.clientId,
                client_secret: config.antigravity.clientSecret,
                code,
                grant_type: "authorization_code",
                redirect_uri: redirectUri,
              }).toString(),
            });

            if (!tokenRes.ok) {
              const errBody = await tokenRes.text();
              res.writeHead(tokenRes.status, { "Content-Type": "text/html" });
              res.end(`<h2>Failed to exchange token: ${tokenRes.status}</h2>`);
              server.close();
              reject(new Error(`Failed to exchange authorization code: ${errBody}`));
              return;
            }

            const tokenData = (await tokenRes.json()) as {
              access_token: string;
              token_type: string;
              refresh_token?: string;
              expires_in: number;
              id_token?: string;
            };

            const newPayload: StoredTokenPayload = {
              token: {
                access_token: tokenData.access_token,
                token_type: tokenData.token_type || "Bearer",
                refresh_token: tokenData.refresh_token || "",
                expiry: new Date(Date.now() + tokenData.expires_in * 1000).toISOString(),
              },
              auth_method: "consumer",
              id_token: tokenData.id_token,
            };

            let email: string | undefined;
            if (tokenData.id_token) {
              try {
                const jwt = JSON.parse(
                  Buffer.from(tokenData.id_token.split(".")[1], "base64").toString("utf8")
                );
                email = jwt.email;
              } catch {}
            }

            FileAuthStore.setProvider("antigravity", {
              accessToken: tokenData.access_token,
              refreshToken: tokenData.refresh_token || "",
              expiry: new Date(Date.now() + tokenData.expires_in * 1000).toISOString(),
              email,
            });

            try {
              TokenManager.writeToKeychain(
                config.antigravity.keychainService,
                config.antigravity.keychainAccount,
                newPayload
              );
            } catch {}

            TokenManager.cachedToken = newPayload.token.access_token;
            TokenManager.tokenExpiry = new Date(newPayload.token.expiry).getTime();

            res.writeHead(200, { "Content-Type": "text/html" });
            res.end("<html><body style='font-family:sans-serif;text-align:center;padding:40px;'><h2>Authentication successful!</h2><p>Credentials saved to macOS Keychain. You can return to your terminal.</p></body></html>");
            server.close();
            resolve(newPayload.token.access_token);
          }
        } catch (e) {
          server.close();
          reject(e);
        }
      });

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        port = addr.port;
        const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
        const authUrl =
          "https://accounts.google.com/o/oauth2/v2/auth?" +
          new URLSearchParams({
            client_id: config.antigravity.clientId,
            redirect_uri: redirectUri,
            response_type: "code",
            scope:
              "email profile https://www.googleapis.com/auth/aicode https://www.googleapis.com/auth/cclog https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/experimentsandconfigs https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile openid",
            access_type: "offline",
            prompt: "consent",
          }).toString();

        console.log(`Opening browser for Google authentication:\n${authUrl}\n`);
        try {
          execSync(`open "${authUrl}"`);
        } catch {
          console.log(`Please visit the following URL to authenticate:\n${authUrl}`);
        }
      });
    });
  }
}
