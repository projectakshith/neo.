import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Router } from "../src/adapters/router.js";

describe("Neo Router", () => {
  const router = new Router();

  it("routes claude models to antigravity adapter", () => {
    const adapter = router.resolveAdapter("claude-opus-4-6-thinking");
    assert.equal(adapter.name, "antigravity");
  });

  it("routes gemini models to antigravity adapter", () => {
    const adapter = router.resolveAdapter("gemini-3.8-flash-high");
    assert.equal(adapter.name, "antigravity");
  });

  it("routes agy/ prefixed models to antigravity adapter", () => {
    const adapter = router.resolveAdapter("agy/claude-sonnet-4-6");
    assert.equal(adapter.name, "antigravity");
  });

  it("routes local/ and ollama models to local adapter", () => {
    const adapter1 = router.resolveAdapter("local/qwen2.5-coder:7b");
    assert.equal(adapter1.name, "local");

    const adapter2 = router.resolveAdapter("ollama/llama3.3");
    assert.equal(adapter2.name, "local");
  });

  it("routes cloud/ and openrouter models to cloud adapter", () => {
    const adapter1 = router.resolveAdapter("cloud/stealth/space-bunny-alpha");
    assert.equal(adapter1.name, "cloud");

    const adapter2 = router.resolveAdapter("openrouter/anthropic/claude-3.5-sonnet");
    assert.equal(adapter2.name, "cloud");
  });

  it("routes OpenCode Zen and Go models to the OpenCode adapter", () => {
    assert.equal(router.resolveAdapter("opencode/deepseek-v4.1-flash").name, "opencode");
    assert.equal(router.resolveAdapter("opencode-go/deepseek-v4.1-flash").name, "opencode");
  });

  it("lists available models across all providers", () => {
    const models = router.getAvailableModels();
    assert.ok(models.length > 0);
    const modelIds = models.map((m) => m.id);
    assert.ok(modelIds.includes("claude-opus-4-6-thinking"));
    assert.ok(modelIds.includes("gemini-3.8-flash-high"));
    assert.ok(modelIds.includes("local/qwen2.5-coder:7b"));
    assert.ok(modelIds.includes("opencode/deepseek-v4.1-flash"));
  });
});
