import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import { describeOpenCodeUpstreamError, OpenCodeAdapter } from "../src/adapters/opencode.js";
import { OpenCodeAuthProvider } from "../src/auth/providers/opencode.js";

describe("OpenCode adapter", () => {
  it("turns Go entitlement and region errors into actionable guidance", () => {
    const message = describeOpenCodeUpstreamError(
      "go",
      400,
      '{"error":{"message":"This Go model requires Global regions."}}',
    );
    assert.match(message, /OpenCode Go/);
    assert.match(message, /region policy/);
    assert.match(
      describeOpenCodeUpstreamError("go", 403, "An active OpenCode Go subscription is required to use Go models."),
      /no active Go subscription/,
    );
  });

  it("requires an API key rather than Console browser OAuth for inference", async () => {
    await assert.rejects(
      () => new OpenCodeAuthProvider().login(),
      /Connect OpenCode with `opencode auth login opencode`/,
    );
  });

  it("rejects OAuth tokens and legacy keys where a Console inference key is required", async () => {
    await assert.rejects(
      () => new OpenCodeAuthProvider().login({ apiKey: "st_console-oauth-token" }),
      /OpenCode Console API keys start with `oc_sk_`/,
    );
  });

  it("sends pay-as-you-go calls directly to the OpenCode Console inference gateway", async () => {
    const adapter = new OpenCodeAdapter();
    const previousKey = config.opencode.apiKey;
    const previousFetch = globalThis.fetch;
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    config.opencode.apiKey = "test-opencode-key";
    globalThis.fetch = (async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ id: "test", choices: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      await adapter.handleUnary({
        model: "opencode/deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hello" }],
        prompt_cache_key: "stable-session-id",
      });
      assert.equal(capturedUrl, "https://opencode.ai/inference/openai/v1/chat/completions");
      const headers = new Headers(capturedInit?.headers);
      assert.equal(headers.get("Authorization"), "Bearer test-opencode-key");
      assert.equal(headers.get("x-opencode-session"), "stable-session-id");
      const body = JSON.parse(String(capturedInit?.body));
      assert.equal(body.model, "deepseek-v4.1-flash");
      assert.equal(body.stream, false);
      assert.equal("prompt_cache_key" in body, false);
    } finally {
      config.opencode.apiKey = previousKey;
      globalThis.fetch = previousFetch;
    }
  });

  it("routes Go calls to the Go gateway", async () => {
    const adapter = new OpenCodeAdapter();
    const previousKey = config.opencode.apiKey;
    const previousFetch = globalThis.fetch;
    let capturedUrl = "";
    config.opencode.apiKey = "test-opencode-key";
    globalThis.fetch = (async (input) => {
      capturedUrl = String(input);
      return new Response(JSON.stringify({ id: "test", choices: [] }), { status: 200 });
    }) as typeof fetch;
    try {
      await adapter.handleUnary({ model: "opencode-go/deepseek-v4.1-flash", messages: [] });
      assert.equal(capturedUrl, "https://opencode.ai/inference/go/openai/v1/chat/completions");
    } finally {
      config.opencode.apiKey = previousKey;
      globalThis.fetch = previousFetch;
    }
  });
});
