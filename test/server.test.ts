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
    const res = await fetch(`http://127.0.0.1:${testPort}/health`);
    assert.equal(res.status, 200);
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

  it("returns 404 for unknown routes", async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/unknown-route`);
    assert.equal(res.status, 404);
  });
});
