import { DurableObject } from "cloudflare:workers";

export type Credential = Record<string, unknown>;
export type VaultEnv = { NEO_VAULT_ENCRYPTION_KEY: string };

const PROVIDERS = new Set([
	"openrouter", "groq", "bazaarlink", "nvidia", "orcarouter", "electronhub",
	"numes", "zro", "opencode", "antigravity", "codex", "claude",
]);

function b64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function unb64(value: string): Uint8Array {
	return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

export class CredentialVault extends DurableObject<VaultEnv> {
	private keyPromise?: Promise<CryptoKey>;
	private readonly refreshing = new Map<string, Promise<Credential>>();

	private key(): Promise<CryptoKey> {
		if (!this.keyPromise) {
			this.keyPromise = (async () => {
				const bytes = unb64(this.env.NEO_VAULT_ENCRYPTION_KEY);
				if (bytes.byteLength !== 32) throw new Error("Vault encryption key must be 32-byte base64.");
				return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
			})();
		}
		return this.keyPromise;
	}

	private async encrypt(provider: string, data: Credential): Promise<{ iv: string; ciphertext: string }> {
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const plaintext = new TextEncoder().encode(JSON.stringify(data));
		const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(provider) }, await this.key(), plaintext);
		return { iv: b64(iv), ciphertext: b64(new Uint8Array(ciphertext)) };
	}

	private async decrypt(provider: string, sealed: { iv: string; ciphertext: string }): Promise<Credential> {
		const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(sealed.iv), additionalData: new TextEncoder().encode(provider) }, await this.key(), unb64(sealed.ciphertext));
		return JSON.parse(new TextDecoder().decode(plaintext)) as Credential;
	}

	async listCredentials(): Promise<Record<string, Credential>> {
		const stored = await this.ctx.storage.get<Record<string, { iv: string; ciphertext: string }>>("credentials") ?? {};
		const result: Record<string, Credential> = {};
		for (const [provider, value] of Object.entries(stored)) result[provider] = await this.valid(provider, await this.decrypt(provider, value));
		return result;
	}

	private async valid(provider: string, data: Credential): Promise<Credential> {
		const expiry = typeof data.expiresAt === "number" ? data.expiresAt : typeof data.expiresAt === "string" ? Date.parse(data.expiresAt) : typeof data.expiry === "string" ? Date.parse(data.expiry) : typeof data.expires === "number" ? data.expires : 0;
		const refreshToken = data.refreshToken ?? data.refresh;
		if (!refreshToken || !expiry || expiry - Date.now() > 120_000 || !["antigravity", "codex", "claude", "opencode"].includes(provider)) return data;
		let pending = this.refreshing.get(provider);
		if (!pending) {
			pending = this.refresh(provider, data).finally(() => this.refreshing.delete(provider));
			this.refreshing.set(provider, pending);
		}
		try { return await pending; } catch { return data; }
	}

	private async refresh(provider: string, current: Credential): Promise<Credential> {
		let url: string;
		let body: Record<string, string>;
		if (provider === "antigravity") {
			url = "https://oauth2.googleapis.com/token";
			body = { grant_type: "refresh_token", refresh_token: String(current.refreshToken), client_id: String(current.clientId ?? ""), client_secret: String(current.clientSecret ?? "") };
		} else if (provider === "opencode") {
			url = `${String(current.server ?? "https://opencode.ai/console").replace(/\/$/, "")}/auth/device/token`;
			body = { grant_type: "refresh_token", refresh_token: String(current.refresh), client_id: "opencode-cli" };
		} else if (provider === "codex") {
			url = "https://auth.openai.com/oauth/token";
			body = { grant_type: "refresh_token", refresh_token: String(current.refreshToken), client_id: "app_EMoamEEZ73f0CkXaXp7hrann" };
		} else {
			url = "https://platform.claude.com/v1/oauth/token";
			body = { grant_type: "refresh_token", refresh_token: String(current.refreshToken), client_id: String(current.clientId ?? "9d1c250a-e61b-44d9-88ed-5944d1962f5e"), scope: "user:read user:write" };
		}
		const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "Accept": "application/json" }, body: JSON.stringify(body) });
		if (!response.ok) throw new Error("OAuth credential refresh failed.");
		const tokens = await response.json() as Record<string, unknown>;
		if (typeof tokens.access_token !== "string") throw new Error("OAuth refresh response omitted its access token.");
		const expires = Date.now() + (typeof tokens.expires_in === "number" ? tokens.expires_in : 3600) * 1000;
		const updated: Credential = provider === "opencode"
			? { ...current, access: tokens.access_token, expires }
			: { ...current, accessToken: tokens.access_token, expiresAt: expires, ...(provider === "antigravity" ? { expiry: new Date(expires).toISOString() } : {}) };
		if (typeof tokens.refresh_token === "string") updated[provider === "opencode" ? "refresh" : "refreshToken"] = tokens.refresh_token;
		if (provider === "codex" && typeof current.accountId === "string") updated.accountId = current.accountId;
		await this.putCredentials(provider, updated);
		return updated;
	}

	async putCredentials(provider: string, data: Credential): Promise<void> {
		if (!PROVIDERS.has(provider)) throw new Error("Unsupported provider.");
		const sealed = await this.encrypt(provider, data);
		await this.ctx.storage.transaction(async (txn) => {
			const stored = await txn.get<Record<string, { iv: string; ciphertext: string }>>("credentials") ?? {};
			stored[provider] = sealed;
			await txn.put("credentials", stored);
		});
	}

	async deleteCredentials(provider: string): Promise<void> {
		await this.ctx.storage.transaction(async (txn) => {
			const stored = await txn.get<Record<string, { iv: string; ciphertext: string }>>("credentials") ?? {};
			delete stored[provider];
			await txn.put("credentials", stored);
		});
	}
}
