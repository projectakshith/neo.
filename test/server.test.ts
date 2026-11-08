import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { createServer } from "../src/server.js";

describe("Neo HTTP Server", () => {
  let server: Server;
  const testPort = 8799;

  before(async () => {
    server = createServer();
    await new Promise<void>((resolve) => {
      server.listen(testPort, "127.0.0.1", () => resolve());
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it("responds to GET /health with 200 and json", async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/health`, {
      headers: { "x-request-id": "server-test-request" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-request-id"), "server-test-request");
    const body = (await res.json()) as any;
    assert.equal(body.status, "ok");
    assert.equal(body.service, "neo");
  });

  it("responds to GET /v1/models with model list", async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/v1/models`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.object, "list");
    assert.ok(Array.isArray(body.data));
    assert.ok(body.data.length > 0);
  });

  it("responds to GET /v1/auth/providers with provider list", async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/v1/auth/providers`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.ok(Array.isArray(body.providers));
    const ids = body.providers.map((p: any) => p.id);
    assert.ok(ids.includes("antigravity"));
    assert.ok(ids.includes("openrouter"));
    assert.ok(ids.includes("local"));
  });

  it("responds to GET /v1/auth/status with all provider statuses", async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/v1/auth/status`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.ok("authenticated" in body);
    assert.ok(Array.isArray(body.providers));
    assert.ok(body.providers.length >= 3);
  });

  it("responds to GET /v1/auth/status?provider=local with provider-specific status", async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/v1/auth/status?provider=local`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.provider, "local");
    assert.equal(body.authType, "none");
  });

  it("returns 400 when attempting login with unknown provider", async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "non-existent" }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as any;
    assert.ok(body.error.includes("Unknown auth provider"));
  });

  it("returns 404 for unknown routes", async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/unknown-route`);
    assert.equal(res.status, 404);
  });
});
