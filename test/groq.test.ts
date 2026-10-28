import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import { GroqAdapter } from "../src/adapters/groq.js";

describe("Groq adapter", () => {
  it("does not forward Neo's prompt cache key to Groq", async () => {
    const adapter = new GroqAdapter();
    const previousApiKey = config.groq.apiKey;
    const previousBaseUrl = config.groq.baseUrl;
    const previousFetch = globalThis.fetch;
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    config.groq.apiKey = "test-groq-key";
    config.groq.baseUrl = "https://groq.test/openai/v1";
    globalThis.fetch = (async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ id: "test", choices: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      await adapter.handleUnary({
        model: "groq/openai/gpt-oss-120b",
        messages: [{ role: "user", content: "hello" }],
        prompt_cache_key: "stable-session-id",
      });
      assert.equal(capturedUrl, "https://groq.test/openai/v1/chat/completions");
      const body = JSON.parse(String(capturedInit?.body));
      assert.equal(body.model, "openai/gpt-oss-120b");
      assert.equal(body.stream, false);
      assert.equal("prompt_cache_key" in body, false);
    } finally {
      config.groq.apiKey = previousApiKey;
      config.groq.baseUrl = previousBaseUrl;
      globalThis.fetch = previousFetch;
    }
  });
});
