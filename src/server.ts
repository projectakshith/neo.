import http from "node:http";
import pc from "picocolors";
import { config } from "./config.js";
import { Router } from "./adapters/router.js";
import type { ChatCompletionRequest } from "./adapters/types.js";

export function createServer(): http.Server {
  const router = new Router();

  const server = http.createServer(async (req, res) => {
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
          role: "Universal Proxy & Protocol Router",
          version: "0.1.0",
        })
      );
      return;
    }

    /* GET /v1/models or /models */
    if (req.method === "GET" && (pathname === "/v1/models" || pathname === "/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: router.getAvailableModels(),
        })
      );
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
        const adapter = router.resolveAdapter(model);

        /* Pre-flight check: verify required credentials before starting request */
        if (adapter.name === "cloud") {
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

        const isStream = requestBody.stream !== false;
        console.log(
          `${pc.dim(new Date().toLocaleTimeString())} ${pc.green("POST")} /v1/chat/completions ${pc.cyan(model)} ${pc.dim(`[${adapter.name}]`)} ${isStream ? pc.magenta("stream") : pc.yellow("unary")}`
        );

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
            console.error(pc.red(`Streaming error [${adapter.name}]:`), message);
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
            console.error(pc.red(`Unary error [${adapter.name}]:`), message);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message, type: "upstream_error" } }));
          }
        }
      });
      return;
    }

    /* 404 for any other path */
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: `Route not found: ${pathname}` } }));
  });

  return server;
}
