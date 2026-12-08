import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AuthRegistry } from "../src/auth/registry.js";
import type { AuthProvider, AuthStatus } from "../src/auth/types.js";

describe("AuthRegistry and Modular Providers", () => {
  it("initializes with default built-in providers", () => {
    const registry = new AuthRegistry();
    const providers = registry.getAll();
    const ids = providers.map((p) => p.id);

    assert.ok(ids.includes("codex"));
    assert.ok(ids.includes("claude"));
    assert.ok(ids.includes("antigravity"));
    assert.ok(ids.includes("openrouter"));
    assert.ok(ids.includes("opencode"));
    assert.ok(ids.includes("nvidia"));
    assert.ok(ids.includes("orcarouter"));
    assert.ok(ids.includes("local"));
  });

  it("retrieves provider summaries", () => {
    const registry = new AuthRegistry();
    const summaries = registry.getProvidersSummary();

    assert.equal(summaries.length, 8);
    const codex = summaries.find((s) => s.id === "codex");
    assert.ok(codex);
    assert.equal(codex?.authType, "oauth");

    const claude = summaries.find((s) => s.id === "claude");
    assert.ok(claude);
    assert.equal(claude?.authType, "oauth");

    const agy = summaries.find((s) => s.id === "antigravity");
    assert.ok(agy);
    assert.equal(agy?.authType, "oauth");

    const or = summaries.find((s) => s.id === "openrouter");
    assert.ok(or);
    assert.equal(or?.authType, "api_key");

    const opencode = summaries.find((s) => s.id === "opencode");
    assert.ok(opencode);
    assert.equal(opencode?.authType, "oauth");

    const local = summaries.find((s) => s.id === "local");
    assert.ok(local);
    assert.equal(local?.authType, "none");
  });

  it("allows registering custom future providers (e.g. OpenAI or Anthropic)", async () => {
    const registry = new AuthRegistry();

    class CustomOpenAIProvider implements AuthProvider {
      public readonly id = "openai";
      public readonly name = "OpenAI Direct";
      public readonly authType = "api_key" as const;
      public readonly description = "Direct connection to OpenAI API";

      private apiKey?: string;

      public async getStatus(): Promise<AuthStatus> {
        return {
          provider: this.id,
          name: this.name,
          authType: this.authType,
          authenticated: Boolean(this.apiKey),
          identity: this.apiKey ? "sk-openai-...custom" : undefined,
        };
      }

      public async login(options?: Record<string, unknown>): Promise<AuthStatus> {
        if (!options?.apiKey) {
          throw new Error("API key is required for OpenAI login");
        }
        this.apiKey = String(options.apiKey);
        return this.getStatus();
      }

      public async logout(): Promise<void> {
        this.apiKey = undefined;
      }
    }

    registry.register(new CustomOpenAIProvider());

    const registered = registry.get("openai");
    assert.ok(registered);
    assert.equal(registered?.name, "OpenAI Direct");

    /* Test login on custom provider */
    const loginResult = await registry.login("openai", { apiKey: "sk-test-12345" });
    assert.equal(loginResult.authenticated, true);
    assert.equal(loginResult.identity, "sk-openai-...custom");

    /* Test logout */
    await registry.logout("openai");
    const statusAfterLogout = (await registry.getStatus("openai")) as AuthStatus;
    assert.equal(statusAfterLogout.authenticated, false);
  });

  it("throws error for unknown provider login", async () => {
    const registry = new AuthRegistry();
    await assert.rejects(
      async () => {
        await registry.login("non-existent-provider");
      },
      {
        message: /Unknown auth provider: 'non-existent-provider'/,
      }
    );
  });
});
