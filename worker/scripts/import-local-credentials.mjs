#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const url = process.env.NEO_WORKER_URL?.replace(/\/$/, "");
const accessPath = process.env.NEO_ACCESS_FILE;
if (!url || !accessPath) {
	throw new Error("Set NEO_WORKER_URL and NEO_ACCESS_FILE before running this importer.");
}
const access = JSON.parse(fs.readFileSync(accessPath, "utf8"));
if (typeof access.adminApiKey !== "string") throw new Error("The access file has no admin key.");

function readEnv(file) {
	if (!fs.existsSync(file)) return {};
	const result = {};
	for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
		const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
		if (!match) continue;
		let value = match[2];
		if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
		else value = value.replace(/\s+#.*$/, "");
		result[match[1]] = value;
	}
	return result;
}

const env = {
	...readEnv(path.join(os.homedir(), ".neo", ".env")),
	...readEnv(path.resolve(".env")),
	...process.env,
};
const providers = new Map();
const map = {
	openrouter: ["OPENROUTER_API_KEY", "OPENROUTER_API_KEYS"],
	groq: ["GROQ_API_KEY", "GROQ_API_KEYS"],
	bazaarlink: ["BAZAARLINK_API_KEY", "BAZAARLINK_API_KEYS"],
	nvidia: ["NVIDIA_API_KEY", "NVIDIA_API_KEYS"],
	orcarouter: ["ORCAROUTER_API_KEY", "ORCAROUTER_API_KEYS"],
	electronhub: ["ELECTRONHUB_API_KEY", "ELECTRONHUB_API_KEYS"],
	numes: ["NUMES_API_KEY", "NUMES_API_KEYS"],
	zro: ["ZRO_API_KEY", "ZRO_API_KEYS"],
	opencode: ["OPENCODE_API_KEY", "OPENCODE_API_KEYS"],
};
for (const [provider, [single, plural]] of Object.entries(map)) {
	const keys = [env[single], ...(env[plural] || "").split(/[\r\n,]+/)].filter((value) => typeof value === "string" && value.trim()).map((value) => value.trim());
	if (keys.length) providers.set(provider, { apiKeys: [...new Set(keys)] });
}

function keychain(service, account) {
	const args = ["find-generic-password", "-s", service];
	if (account) args.push("-a", account);
	args.push("-w");
	const result = spawnSync("security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 });
	return result.status === 0 ? result.stdout.trim() : "";
}
function parseGoogle(value) {
	if (!value) return null;
	try {
		if (value.startsWith("go-keyring-base64:")) value = Buffer.from(value.slice("go-keyring-base64:".length), "base64").toString("utf8");
		const parsed = JSON.parse(value);
		const entry = parsed.providers?.antigravity || parsed;
		if (entry.token) return { accessToken: entry.token.access_token, refreshToken: entry.token.refresh_token, expiry: entry.token.expiry, clientId: env.AGY_CLIENT_ID || "", clientSecret: env.AGY_CLIENT_SECRET || "" };
		if (entry.accessToken || entry.refreshToken) return { ...entry, clientId: env.AGY_CLIENT_ID || entry.clientId || "", clientSecret: env.AGY_CLIENT_SECRET || entry.clientSecret || "" };
	} catch {}
	return null;
}
const neoAuthPath = path.join(os.homedir(), ".neo", "auth.json");
if (fs.existsSync(neoAuthPath)) {
	try {
		const auth = JSON.parse(fs.readFileSync(neoAuthPath, "utf8"));
		const google = parseGoogle(JSON.stringify(auth.providers?.antigravity || ""));
		if (google) providers.set("antigravity", google);
	} catch {}
}
if (!providers.has("antigravity")) {
	const google = parseGoogle(keychain("gemini", "antigravity"));
	if (google) providers.set("antigravity", google);
}

function tokenExpiry(token) {
	try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).exp * 1000; } catch { return 0; }
}
const codexPath = path.join(os.homedir(), ".codex", "auth.json");
if (fs.existsSync(codexPath)) {
	try {
		const tokens = JSON.parse(fs.readFileSync(codexPath, "utf8")).tokens || {};
		if (tokens.access_token && tokens.refresh_token && tokens.account_id) providers.set("codex", {
			accessToken: tokens.access_token,
			refreshToken: tokens.refresh_token,
			accountId: tokens.account_id,
			expiresAt: tokenExpiry(tokens.access_token),
		});
	} catch {}
}

const claudeRaw = keychain("Claude Code-credentials", "");
if (claudeRaw) {
	try {
		const oauth = JSON.parse(claudeRaw).claudeAiOauth;
		if (oauth?.accessToken && oauth?.refreshToken) providers.set("claude", {
			accessToken: oauth.accessToken,
			refreshToken: oauth.refreshToken,
			expiresAt: oauth.expiresAt,
			scopes: oauth.scopes,
			subscriptionType: oauth.subscriptionType,
		});
	} catch {}
}

const opencodeCredential = keychain("opencode-console", "credential");
if (!providers.has("opencode") && opencodeCredential) {
	try {
		const value = JSON.parse(opencodeCredential);
		if (value.kind === "key" && typeof value.key === "string") providers.set("opencode", { apiKey: value.key });
		else if (value.kind === "oauth") providers.set("opencode", {
			access: value.access, refresh: value.refresh, expires: value.expires,
			server: value.server || "https://opencode.ai/console", orgId: value.orgId,
		});
	} catch {}
}

for (const [provider, credentials] of providers) {
	const response = await fetch(`${url}/v1/admin/providers/${provider}/credentials`, {
		method: "PUT",
		headers: { Authorization: `Bearer ${access.adminApiKey}`, "Content-Type": "application/json" },
		body: JSON.stringify(credentials),
	});
	if (!response.ok) {
		const detail = await response.text();
		throw new Error(`Credential transfer failed for ${provider} (HTTP ${response.status}): ${detail.slice(0, 240)}`);
	}
	console.log(`Imported ${provider}.`);
}
console.log(`Imported ${providers.size} providers. Secret values were not printed.`);
