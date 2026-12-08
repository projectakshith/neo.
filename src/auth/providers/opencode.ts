import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../../config.js";
import { deleteGenericPassword, readGenericPassword, writeGenericPassword } from "../keychain.js";
import type { AuthProvider, AuthStatus, LoginOptions } from "../types.js";
import { ApiKeyPool } from "../apiKeyPool.js";
import { getRuntimeCredential } from "../runtimeCredentials.js";

const SERVICE = "opencode-console";
const ACCOUNT = "credential";
const OPENCODE_CLIENT_ID = "opencode-cli";
const DEFAULT_CONSOLE = "https://opencode.ai/console";

type ApiKeyCredential = { kind: "key"; key: string };
type OAuthCredential = {
  kind: "oauth";
  access: string;
  refresh: string;
  expires: number;
  server: string;
  orgId?: string;
  orgName?: string;
  email?: string;
  credentialId: string;
  databasePath: string;
};
type Credential = ApiKeyCredential | OAuthCredential;

interface OpenCodeDbCredential {
  id: string;
  value: string;
}

function openCodeDatabasePath(): string {
  const configured = process.env.OPENCODE_DB_PATH;
  if (configured) return configured;
  const xdgDataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(xdgDataHome, "opencode", "opencode.db");
}

function getOpenCodeCredential(): OAuthCredential | null {
  const databasePath = openCodeDatabasePath();
  if (!fs.existsSync(databasePath)) return null;

  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    const row = database.prepare(
      "SELECT id, value FROM credential WHERE integration_id = ? AND active = 1 ORDER BY time_updated DESC LIMIT 1",
    ).get("opencode") as OpenCodeDbCredential | undefined;
    if (!row) return null;

    const value = JSON.parse(row.value) as Record<string, unknown>;
    if (value.type !== "oauth" || value.methodID !== "device") return null;
    const metadata = value.metadata && typeof value.metadata === "object"
      ? value.metadata as Record<string, unknown>
      : {};
    if (typeof value.access !== "string" || typeof value.refresh !== "string") return null;

    return {
      kind: "oauth",
      access: value.access,
      refresh: value.refresh,
      expires: typeof value.expires === "number" ? value.expires : 0,
      server: typeof metadata.server === "string" ? metadata.server.replace(/\/$/, "") : DEFAULT_CONSOLE,
      orgId: typeof metadata.orgID === "string" ? metadata.orgID : undefined,
      orgName: typeof metadata.orgName === "string" ? metadata.orgName : undefined,
      email: typeof metadata.email === "string" ? metadata.email : undefined,
      credentialId: row.id,
      databasePath,
    };
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

function readStored(): ApiKeyCredential | null {
  const raw = readGenericPassword(SERVICE, ACCOUNT);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as ApiKeyCredential;
    return value.kind === "key" && typeof value.key === "string" ? value : null;
  } catch {
    return null;
  }
}

function readConfiguredKey(): ApiKeyCredential | null {
  const stored = readStored();
  const key = ApiKeyPool.keys("opencode", "OPENCODE_API_KEY", config.opencode.apiKey || stored?.key)[0];
  return key ? { kind: "key", key } : null;
}

function persistKey(value: ApiKeyCredential): void {
  writeGenericPassword(SERVICE, ACCOUNT, JSON.stringify(value));
}

function persistOAuthTokens(credential: OAuthCredential): void {
  const database = new DatabaseSync(credential.databasePath);
  try {
    const row = database.prepare(
      "SELECT value FROM credential WHERE id = ? AND integration_id = ?",
    ).get(credential.credentialId, "opencode") as { value: string } | undefined;
    if (!row) return;
    const value = JSON.parse(row.value) as Record<string, unknown>;
    value.access = credential.access;
    value.refresh = credential.refresh;
    value.expires = credential.expires;
    database.prepare("UPDATE credential SET value = ?, time_updated = ? WHERE id = ? AND integration_id = ?")
      .run(JSON.stringify(value), Date.now(), credential.credentialId, "opencode");
  } finally {
    database.close();
  }
}

async function refreshOAuth(credential: OAuthCredential): Promise<OAuthCredential> {
  const response = await fetch(`${credential.server}/auth/device/token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      refresh_token: credential.refresh,
      client_id: OPENCODE_CLIENT_ID,
    }),
  });
  if (!response.ok) throw new Error(`OpenCode sign-in refresh failed (${response.status}). Run ` +
    "`opencode auth login opencode` to reconnect.");
  const data = await response.json() as Record<string, unknown>;
  if (typeof data.access_token !== "string") throw new Error("OpenCode sign-in refresh returned no access token.");
  if (credential.orgId && typeof data.org_id === "string" && data.org_id !== credential.orgId) {
    throw new Error("OpenCode sign-in refresh changed the active workspace. Sign in again in OpenCode.");
  }
  const refreshed: OAuthCredential = {
    ...credential,
    access: data.access_token,
    refresh: typeof data.refresh_token === "string" ? data.refresh_token : credential.refresh,
    expires: Date.now() + (typeof data.expires_in === "number" ? data.expires_in : 3600) * 1000,
    orgId: typeof data.org_id === "string" ? data.org_id : credential.orgId,
  };
  persistOAuthTokens(refreshed);
  return refreshed;
}

let refreshInFlight: Promise<OAuthCredential> | undefined;

async function getCredential(): Promise<Credential | null> {
  const key = readConfiguredKey();
  if (key) return key;
  const oauth = getOpenCodeCredential();
  if (!oauth) return null;
  if (oauth.expires > Date.now() + 60_000) return oauth;
  if (!refreshInFlight) {
    refreshInFlight = refreshOAuth(oauth).finally(() => { refreshInFlight = undefined; });
  }
  return refreshInFlight;
}

const AUTH_HELP = "Connect OpenCode with `opencode auth login opencode`, then restart Neo. Or pass a Console API key with `/login opencode <api-key>`.";

export class OpenCodeAuthProvider implements AuthProvider {
  public readonly id = "opencode";
  public readonly name = "OpenCode Console (Zen / Go)";
  public readonly authType = "oauth" as const;
  public readonly description = "OpenCode Console device sign-in or API key for direct inference.";

  public static async getAuthorization(): Promise<{ value: string; orgId?: string; credentialType: "api_key" | "oauth" } | null> {
    const runtime = getRuntimeCredential("opencode");
    if (typeof runtime?.apiKey === "string") return { value: runtime.apiKey, credentialType: "api_key" };
    if (typeof runtime?.access === "string") return {
      value: runtime.access,
      orgId: typeof runtime.orgId === "string" ? runtime.orgId : undefined,
      credentialType: "oauth",
    };
    const credential = await getCredential();
    if (!credential) return null;
    if (credential.kind === "key") return { value: credential.key, credentialType: "api_key" };
    return { value: credential.access, orgId: credential.orgId, credentialType: "oauth" };
  }

  public static nextApiKey(fallbackKey: string): string | null {
    return ApiKeyPool.next("opencode", "OPENCODE_API_KEY", fallbackKey);
  }

  public async getStatus(): Promise<AuthStatus> {
    const credential = await getCredential();
    if (!credential) {
      return { provider: this.id, name: this.name, authType: this.authType, authenticated: false, error: AUTH_HELP };
    }
    if (credential.kind === "oauth") {
      return {
        provider: this.id,
        name: this.name,
        authType: this.authType,
        authenticated: true,
        identity: credential.email,
        expiry: credential.expires ? new Date(credential.expires).toISOString() : undefined,
        details: { credentialType: "opencode_device_oauth", workspace: credential.orgName, usableForInference: true },
      };
    }
    const identity = credential.key.length > 10 ? `${credential.key.slice(0, 6)}...${credential.key.slice(-4)}` : "********";
    return { provider: this.id, name: this.name, authType: "api_key", authenticated: true, identity, details: { credentialType: "api_key" } };
  }

  public async login(options?: LoginOptions): Promise<AuthStatus> {
    const apiKey = typeof options?.apiKey === "string" ? options.apiKey.trim() : "";
    if (!apiKey) throw new Error(AUTH_HELP);
    if (!apiKey.startsWith("oc_sk_")) throw new Error("OpenCode Console API keys start with `oc_sk_`.");
    persistKey({ kind: "key", key: apiKey });
    return this.getStatus();
  }

  public async logout(): Promise<void> {
    deleteGenericPassword(SERVICE, ACCOUNT);
    config.opencode.apiKey = undefined;
  }
}
