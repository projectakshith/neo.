import http from "node:http";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { Router } from "./adapters/router.js";
import { logger, type LogFields } from "./logging/logger.js";
import { ApiKeyPool } from "./auth/apiKeyPool.js";
import type { ChatCompletionRequest } from "./adapters/types.js";

export function createServer(): http.Server {
  const router = new Router();

  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const requestId = getRequestId(req.headers["x-request-id"]);
    const startedAt = Date.now();
    const requestFields: LogFields = {
      request_id: requestId,
      method: req.method || "UNKNOWN",
      path: safePath(req.url),
    };
    const operationFields: LogFields = {};
    const logRequest = req.method !== "OPTIONS";
    res.setHeader("X-Request-ID", requestId);
    if (logRequest) {
      res.once("finish", () => {
        const fields: LogFields = {
          ...requestFields,
          ...operationFields,
          status: res.statusCode,
          duration_ms: Date.now() - startedAt,
        };
        if (res.statusCode >= 500) logger.error("http.request.completed", fields);
        else if (res.statusCode >= 400) logger.warn("http.request.completed", fields);
        else logger.info("http.request.completed", fields);
      });
      res.once("close", () => {
        if (!res.writableEnded) logger.warn("http.request.aborted", requestFields);
      });
    }

    /* Set CORS headers for all requests */
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "*");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = parsedUrl.pathname;

    /* GET /health */
    if (req.method === "GET" && (pathname === "/health" || pathname === "/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          service: "neo",
          version: "0.1.0",
        })
      );
      return;
    }

    /* GET /v1/models or /models */
    if (req.method === "GET" && (pathname === "/v1/models" || pathname === "/models")) {
      await router.refreshNvidiaModels();
      await router.refreshOrcaRouterModels();
      await router.refreshElectronHubModels();
      await router.refreshNumesModels();
      await router.refreshZroModels();
      const models = router.getAvailableModels();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: models,
        })
      );
      return;
    }

    /* GET /v1/models/:model or /models/:model */
    if (req.method === "GET" && (pathname.startsWith("/v1/models/") || pathname.startsWith("/models/"))) {
      const prefix = pathname.startsWith("/v1/models/") ? "/v1/models/" : "/models/";
      const modelId = decodeURIComponent(pathname.slice(prefix.length)).trim();
      await router.refreshNvidiaModels();
      await router.refreshOrcaRouterModels();
      await router.refreshElectronHubModels();
      await router.refreshNumesModels();
      await router.refreshZroModels();
      const allModels = router.getAvailableModels();
      const found = allModels.find((m) => m.id === modelId || m.name === modelId || m.id.endsWith(`/${modelId}`));
      if (found) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(found));
      } else {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              message: `The model '${modelId}' does not exist or you do not have access to it.`,
              type: "invalid_request_error",
              param: "model",
              code: "model_not_found",
            },
          })
        );
      }
      return;
    }

    /* GET /v1/auth/providers or /auth/providers */
    if (req.method === "GET" && (pathname === "/v1/auth/providers" || pathname === "/auth/providers")) {
      const { authRegistry } = await import("./auth/registry.js");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ providers: authRegistry.getProvidersSummary() }));
      return;
    }


    /* GET /v1/auth/status or /auth/status */
    if (req.method === "GET" && (pathname === "/v1/auth/status" || pathname === "/auth/status")) {
      const { authRegistry } = await import("./auth/registry.js");
      const requestedProvider = parsedUrl.searchParams.get("provider");
      if (requestedProvider) {
        try {
          const status = await authRegistry.getStatus(requestedProvider);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(status));
        } catch (err: unknown) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
        return;
      }

      const statuses = await authRegistry.getAllStatuses();
      const agyStatus = statuses.find((s) => s.provider === "antigravity");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          authenticated: agyStatus?.authenticated || false,
          email: agyStatus?.identity,
          expiry: agyStatus?.expiry,
          providers: statuses,
        })
      );
      return;
    }

    /* POST /v1/auth/login or /auth/login */
    if (
      (req.method === "POST" || req.method === "GET") &&
      (pathname === "/v1/auth/login" || pathname === "/auth/login")
    ) {
      let body: Record<string, unknown> = {};
      if (req.method === "POST") {
        let bodyStr = "";
        await new Promise<void>((resolve) => {
          req.on("data", (chunk) => {
            bodyStr += chunk;
          });
          req.on("end", () => {
            try {
              body = JSON.parse(bodyStr || "{}");
            } catch {
              body = {};
            }
            resolve();
          });
        });
      }

      const providerId = (
        (typeof body.provider === "string" ? body.provider : "") ||
        parsedUrl.searchParams.get("provider") ||
        "antigravity"
      ).toLowerCase();
      operationFields.provider = providerId;
      operationFields.provider = providerId;

      try {
        const { authRegistry } = await import("./auth/registry.js");
        const result = await authRegistry.login(providerId, body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            provider: providerId,
            auth: result,
          })
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    /* POST /v1/auth/logout or /auth/logout */
    if (
      req.method === "POST" &&
      (pathname === "/v1/auth/logout" || pathname === "/auth/logout")
    ) {
      let body: Record<string, unknown> = {};
      let bodyStr = "";
      await new Promise<void>((resolve) => {
        req.on("data", (chunk) => {
          bodyStr += chunk;
        });
        req.on("end", () => {
          try {
            body = JSON.parse(bodyStr || "{}");
          } catch {
            body = {};
          }
          resolve();
        });
      });

      const providerId = (
        (typeof body.provider === "string" ? body.provider : "") ||
        parsedUrl.searchParams.get("provider") ||
        "antigravity"
      ).toLowerCase();

      try {
        const { authRegistry } = await import("./auth/registry.js");
        await authRegistry.logout(providerId);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            provider: providerId,
            message: `Logged out from ${providerId}`,
          })
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: message }));
      }
      return;
    }

    /* POST /v1/chat/completions or /chat/completions */
    if (req.method === "POST" && (pathname === "/v1/chat/completions" || pathname === "/chat/completions")) {
      let bodyStr = "";

      req.on("data", (chunk) => {
        bodyStr += chunk;
      });

      req.on("end", async () => {
        let requestBody: ChatCompletionRequest;
        try {
          requestBody = JSON.parse(bodyStr || "{}");
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              error: { message: "Invalid JSON request payload.", type: "invalid_request_error" },
            })
          );
          return;
        }

        const model = requestBody.model || config.defaultModel;
        requestBody.model = model;

        /* Normalize max_completion_tokens to max_tokens for reasoning model compatibility */
        if (!requestBody.max_tokens && typeof requestBody.max_completion_tokens === "number") {
          requestBody.max_tokens = requestBody.max_completion_tokens;
        }

        /* Support reasoning effort from headers if not in body */
        const headerEffort = req.headers["x-reasoning-effort"] || req.headers["x-effort"];
        if (!requestBody.reasoning_effort && typeof headerEffort === "string") {
          requestBody.reasoning_effort = headerEffort.toLowerCase();
        }

        const adapter = router.resolveAdapter(model);
        const isStream = requestBody.stream !== false;
        operationFields.model = model;
        operationFields.provider = adapter.name;
        operationFields.stream = isStream;
        if (requestBody.reasoning_effort || requestBody.effort) {
          operationFields.effort = requestBody.reasoning_effort || requestBody.effort;
        }

        /* Pre-flight check: verify required credentials before starting request */
        if (adapter.name === "nvidia") {
          const { NvidiaAuthProvider } = await import("./auth/providers/nvidia.js");
          if (!NvidiaAuthProvider.getApiKey()) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
              error: {
                message: "NVIDIA API key is not configured. Run `neo login nvidia` or set NVIDIA_API_KEY.",
                type: "authentication_error",
              },
            }));
            return;
          }
        } else if (adapter.name === "cloud") {
          const { OpenRouterAuthProvider } = await import("./auth/providers/openrouter.js");
          const apiKey = OpenRouterAuthProvider.getApiKey();
          if (!apiKey) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  message: "OpenRouter API key is not configured. Run `/login openrouter <api-key>` or set OPENROUTER_API_KEY in .env.",
                  type: "authentication_error",
                },
              })
            );
            return;
          }
        } else if (adapter.name === "antigravity") {
          const { TokenManager } = await import("./auth/tokenManager.js");
          if (!TokenManager.hasAuthToken()) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  message: "Antigravity credentials missing in macOS Keychain. Run `/login antigravity` to authenticate.",
                  type: "authentication_error",
                },
              })
            );
            return;
          }
        } else if (adapter.name === "opencode") {
          const { OpenCodeAuthProvider } = await import("./auth/providers/opencode.js");
          if (!(await OpenCodeAuthProvider.getAuthorization())) {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
              error: {
                message: "No OpenCode Console sign-in found. Run `opencode auth login opencode` and restart Neo, or set OPENCODE_API_KEY.",
                type: "authentication_error",
              },
            }));
            return;
          }
        }

        /* Handle client disconnection */
        const ac = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) {
            ac.abort();
          }
        });

        if (isStream) {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
          });

          try {
            await adapter.handleStream(
              requestBody,
              (chunk) => {
                if (!res.writableEnded) {
                  res.write(chunk);
                }
              },
              ac.signal
            );
            res.end();
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            logger.error("upstream.request_failed", {
              request_id: requestId,
              provider: adapter.name,
              model,
              mode: "stream",
              error_type: err instanceof Error ? err.name : "UnknownError",
              error: message,
            });
            if (!res.headersSent) {
              res.writeHead(500, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: { message, type: "upstream_error" } }));
            } else {
              res.write(
                `data: ${JSON.stringify({ error: { message, type: "upstream_error" } })}\n\ndata: [DONE]\n\n`
              );
              res.end();
            }
          }
        } else {
          try {
            const unaryResponse = await adapter.handleUnary(requestBody, ac.signal);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(unaryResponse));
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            logger.error("upstream.request_failed", {
              request_id: requestId,
              provider: adapter.name,
              model,
              mode: "unary",
              error_type: err instanceof Error ? err.name : "UnknownError",
              error: message,
            });
            const rateLimited = (err instanceof Error && err.name === "RateLimitCooldownError") || /upstream error \(429\)/i.test(message);
            const poolProvider = adapter.name === "cloud" ? "openrouter" : adapter.name;
            const retryAt = rateLimited ? ApiKeyPool.retryAt(poolProvider) : undefined;
            res.writeHead(rateLimited ? 429 : 500, {
              "Content-Type": "application/json",
              ...(retryAt ? { "Retry-After": String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000))) } : {}),
            });
            res.end(JSON.stringify({ error: { message, type: rateLimited ? "rate_limit_error" : "upstream_error" } }));
          }
        }
      });
      return;
    }

    /* 404 for any other path */
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: `Route not found: ${pathname}` } }));
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      logger.error("http.request.handler_failed", {
        request_id: res.getHeader("X-Request-ID"),
        method: req.method || "UNKNOWN",
        path: safePath(req.url),
        error_type: error instanceof Error ? error.name : "UnknownError",
        error: error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Internal server error", type: "internal_error" } }));
      } else {
        res.destroy();
      }
    });
  });

  return server;
}

function getRequestId(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate && /^[A-Za-z0-9._:-]{1,128}$/.test(candidate) ? candidate : randomUUID();
}

function safePath(url: string | undefined): string {
  if (!url) return "/";
  try {
    return new URL(url, "http://localhost").pathname.slice(0, 300) || "/";
  } catch {
    return "/";
  }
}
