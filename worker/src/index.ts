import { Router } from "../../src/adapters/router.js";
import type { ChatCompletionRequest } from "../../src/adapters/types.js";
import { replaceRuntimeCredentials } from "../../src/auth/runtimeCredentials.js";
import type { Credential, CredentialVault } from "./vault.js";
export { CredentialVault } from "./vault.js";

interface Env {
	NEO_CLIENT_API_KEY: string;
	NEO_ADMIN_API_KEY: string;
	NEO_VAULT_ENCRYPTION_KEY: string;
}

const router = new Router();
const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const MAX_ADMIN_BYTES = 64 * 1024;
const encoder = new TextEncoder();
const PROVIDERS = new Set(["openrouter", "groq", "bazaarlink", "nvidia", "orcarouter", "electronhub", "numes", "zro", "opencode", "antigravity", "codex", "claude"]);
type ExportedVaults = { CredentialVault: DurableObjectNamespace<CredentialVault> };
const vaultFor = (ctx: ExecutionContext) => (ctx.exports as unknown as ExportedVaults).CredentialVault.getByName("neo-personal");

function json(data: unknown, status = 200, requestId?: string): Response {
	return Response.json(data, {
		status,
		headers: {
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			...(requestId ? { "X-Request-ID": requestId } : {}),
		},
	});
}

function apiError(message: string, type: string, status: number, requestId: string): Response {
	return json({ error: { message, type } }, status, requestId);
}

async function constantTimeSecretMatch(supplied: string, expected: string): Promise<boolean> {
	if (supplied.length > 4096 || expected.length < 32) return false;
	const [actualHash, expectedHash] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
		crypto.subtle.digest("SHA-256", encoder.encode(expected)),
	]);
	const actual = new Uint8Array(actualHash);
	const wanted = new Uint8Array(expectedHash);
	let difference = 0;
	for (let i = 0; i < wanted.length; i += 1) difference |= actual[i]! ^ wanted[i]!;
	return difference === 0;
}

async function readJsonLimited(request: Request): Promise<ChatCompletionRequest> {
	const contentLength = Number(request.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
		throw new RangeError("Request body is too large.");
	}
	if (!request.body) throw new SyntaxError("Request body is required.");

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > MAX_REQUEST_BYTES) {
				await reader.cancel();
				throw new RangeError("Request body is too large.");
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	const body = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new SyntaxError("A JSON object is required.");
	}
	const value = parsed as Partial<ChatCompletionRequest>;
	if (typeof value.model !== "string" || !value.model.trim()) {
		throw new SyntaxError("A model is required.");
	}
	if (!Array.isArray(value.messages)) throw new SyntaxError("A messages array is required.");
	return value as ChatCompletionRequest;
}

async function readAdminJson(request: Request): Promise<Credential> {
	const length = Number(request.headers.get("content-length"));
	if (Number.isFinite(length) && length > MAX_ADMIN_BYTES) throw new RangeError();
	const raw = await request.text();
	if (new TextEncoder().encode(raw).byteLength > MAX_ADMIN_BYTES) throw new RangeError();
	const parsed: unknown = JSON.parse(raw);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SyntaxError();
	const validate = (value: unknown, depth: number): boolean => {
		if (depth > 5) return false;
		if (typeof value === "string") return value.length <= 32_768;
		if (value === null || typeof value === "boolean" || typeof value === "number") return true;
		if (Array.isArray(value)) return value.length <= 32 && value.every((item) => validate(item, depth + 1));
		if (typeof value === "object") return Object.entries(value).length <= 64 && Object.entries(value).every(([key, item]) => key.length < 80 && validate(item, depth + 1));
		return false;
	};
	if (!validate(parsed, 0)) throw new SyntaxError();
	return parsed as Credential;
}

async function adminRoute(request: Request, env: Env, ctx: ExecutionContext, url: URL, requestId: string): Promise<Response> {
	const match = /^Bearer ([^\s]+)$/.exec(request.headers.get("authorization") || "");
	if (!env.NEO_ADMIN_API_KEY || env.NEO_ADMIN_API_KEY.length < 32 || !match || !(await constantTimeSecretMatch(match[1]!, env.NEO_ADMIN_API_KEY))) {
		return apiError("A valid admin bearer token is required.", "authentication_error", 401, requestId);
	}
	if (!env.NEO_VAULT_ENCRYPTION_KEY || env.NEO_ADMIN_API_KEY === env.NEO_CLIENT_API_KEY) return apiError("Credential management is not configured.", "service_unavailable", 503, requestId);
	const vault = vaultFor(ctx);
	if (url.pathname === "/v1/admin/providers" && request.method === "GET") {
		try {
			const credentials = await vault.listCredentials();
			return json({ data: [...PROVIDERS].map((provider) => ({ provider, configured: Boolean(credentials[provider]), fields: credentials[provider] ? Object.keys(credentials[provider]!) : [] })) }, 200, requestId);
		} catch { return apiError("Credential vault is unavailable.", "service_unavailable", 503, requestId); }
	}
	const providerMatch = /^\/v1\/admin\/providers\/([^/]+)\/credentials$/.exec(url.pathname);
	if (!providerMatch) return apiError("Not found.", "not_found", 404, requestId);
	let provider: string;
	try { provider = decodeURIComponent(providerMatch[1]!).toLowerCase(); }
	catch { return apiError("Invalid provider identifier.", "invalid_request_error", 400, requestId); }
	if (!PROVIDERS.has(provider)) return apiError("Unsupported provider.", "invalid_request_error", 400, requestId);
	if (request.method === "DELETE") {
		try { await vault.deleteCredentials(provider); return json({ provider, configured: false }, 200, requestId); }
		catch { return apiError("Credential vault is unavailable.", "service_unavailable", 503, requestId); }
	}
	if (request.method !== "PUT") return apiError("Method not allowed.", "invalid_request_error", 405, requestId);
	let credentials: Credential;
	try { credentials = await readAdminJson(request); }
	catch (error) { return apiError(error instanceof RangeError ? "Credential payload exceeds the 64 KiB limit." : "Credential payload must be a valid JSON object.", "invalid_request_error", error instanceof RangeError ? 413 : 400, requestId); }
	if (!Object.values(credentials).some((value) => typeof value === "string" || Array.isArray(value) || (value && typeof value === "object"))) {
		return apiError("Credential object is empty.", "invalid_request_error", 400, requestId);
	}
	try { await vault.putCredentials(provider, credentials); return json({ provider, configured: true, fields: Object.keys(credentials) }, 200, requestId); }
	catch { return apiError("Credential vault is unavailable.", "service_unavailable", 503, requestId); }
}

function visibleModels() {
	return router.getAvailableModels().filter((model) => model.category !== "local");
}

async function refreshCatalogs(): Promise<void> {
	await Promise.allSettled([
		router.refreshNvidiaModels(),
		router.refreshOrcaRouterModels(),
		router.refreshElectronHubModels(),
		router.refreshNumesModels(),
		router.refreshZroModels(),
	]);
}

async function handleChat(request: Request, requestId: string): Promise<Response> {
	let body: ChatCompletionRequest;
	try {
		body = await readJsonLimited(request);
	} catch (error) {
		if (error instanceof RangeError) {
			return apiError("Request body exceeds the 20 MiB limit.", "invalid_request_error", 413, requestId);
		}
		return apiError("Request must contain valid JSON with a model and messages array.", "invalid_request_error", 400, requestId);
	}

	body.model = body.model.trim();
	const adapter = router.resolveAdapter(body.model);
	if (adapter.name === "local") {
		return apiError("Local model routes are not enabled on this Worker.", "invalid_request_error", 400, requestId);
	}
	await refreshCatalogs();
	const available = visibleModels().some((model) =>
		model.id === body.model || model.name === body.model || model.id.endsWith(`/${body.model}`),
	);
	if (!available) {
		return apiError("The requested model is unavailable.", "model_not_found", 404, requestId);
	}
	if (!body.max_tokens && typeof body.max_completion_tokens === "number") {
		body.max_tokens = body.max_completion_tokens;
	}
	const effort = request.headers.get("x-reasoning-effort") || request.headers.get("x-effort");
	if (!body.reasoning_effort && effort) body.reasoning_effort = effort.toLowerCase();

	if (body.stream === false) {
		try {
			const response = await adapter.handleUnary(body, request.signal);
			return json(response, 200, requestId);
		} catch {
			return apiError("The selected inference provider failed to complete the request.", "upstream_error", 502, requestId);
		}
	}

	const abortController = new AbortController();
	const abort = () => abortController.abort();
	request.signal.addEventListener("abort", abort, { once: true });
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			void adapter.handleStream(body, (chunk) => controller.enqueue(encoder.encode(chunk)), abortController.signal)
				.then(() => controller.close())
				.catch(() => {
					try {
						controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { message: "The selected inference provider failed to complete the request.", type: "upstream_error" } })}\n\ndata: [DONE]\n\n`));
						controller.close();
					} catch {
						// The client may have disconnected while the provider was streaming.
					}
				});
		},
		cancel() {
			abortController.abort();
			request.signal.removeEventListener("abort", abort);
		},
	});
	return new Response(stream, {
		status: 200,
		headers: {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-store, no-transform",
			"X-Accel-Buffering": "no",
			"X-Content-Type-Options": "nosniff",
			"X-Request-ID": requestId,
		},
	});
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const requestId = crypto.randomUUID();
		const url = new URL(request.url);
		if (url.pathname.startsWith("/v1/admin/")) return adminRoute(request, env, ctx, url, requestId);
		const configuredSecret = env.NEO_CLIENT_API_KEY;
		if (!configuredSecret || configuredSecret.length < 32 || configuredSecret === env.NEO_ADMIN_API_KEY || !env.NEO_VAULT_ENCRYPTION_KEY) {
			return apiError("Gateway is not configured.", "service_unavailable", 503, requestId);
		}

		const authorization = request.headers.get("authorization") || "";
		const match = /^Bearer ([^\s]+)$/.exec(authorization);
		if (!match || !(await constantTimeSecretMatch(match[1]!, configuredSecret))) {
			return apiError("A valid bearer token is required.", "authentication_error", 401, requestId);
		}

		try { replaceRuntimeCredentials(await vaultFor(ctx).listCredentials()); }
		catch { return apiError("Credential vault is unavailable.", "service_unavailable", 503, requestId); }
		if ((url.pathname === "/" || url.pathname === "/health") && request.method === "GET") {
			return json({ status: "ok", service: "neo" }, 200, requestId);
		}

		if ((url.pathname === "/v1/models" || url.pathname === "/models") && request.method === "GET") {
			await refreshCatalogs();
			return json({ object: "list", data: visibleModels() }, 200, requestId);
		}

		if ((url.pathname.startsWith("/v1/models/") || url.pathname.startsWith("/models/")) && request.method === "GET") {
			await refreshCatalogs();
			const prefix = url.pathname.startsWith("/v1/models/") ? "/v1/models/" : "/models/";
			let modelId: string;
			try {
				modelId = decodeURIComponent(url.pathname.slice(prefix.length)).trim();
			} catch {
				return apiError("Invalid model identifier.", "invalid_request_error", 400, requestId);
			}
			const found = visibleModels().find((model) => model.id === modelId || model.name === modelId || model.id.endsWith(`/${modelId}`));
			return found
				? json(found, 200, requestId)
				: apiError("The requested model is unavailable.", "model_not_found", 404, requestId);
		}

		if ((url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions") && request.method === "POST") {
			return handleChat(request, requestId);
		}

		// The Worker intentionally exposes no provider login, logout, or auth-status routes.
		return apiError("Not found.", "not_found", 404, requestId);
	},
} satisfies ExportedHandler<Env>;
