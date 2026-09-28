import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TokenManager } from "../src/auth/tokenManager.js";

describe("TokenManager", () => {
  it("parses valid go-keyring-base64 payload", () => {
    const samplePayload = {
      token: {
        access_token: "mock-access-token-12345",
        token_type: "Bearer",
        refresh_token: "mock-refresh-token",
        expiry: "2099-01-01T00:00:00Z",
      },
      auth_method: "consumer",
    };

    const b64 = Buffer.from(JSON.stringify(samplePayload)).toString("base64");
    const formatted = `go-keyring-base64:${b64}`;

    /* Use private method via any cast for testing */
    const parsed = (TokenManager as any).parseTokenPayload(formatted);
    assert.equal(parsed.token.access_token, "mock-access-token-12345");
    assert.equal(parsed.token.refresh_token, "mock-refresh-token");
    assert.equal(parsed.auth_method, "consumer");
  });

  it("handles raw base64 without prefix", () => {
    const samplePayload = {
      token: {
        access_token: "raw-token-abc",
        token_type: "Bearer",
        refresh_token: "raw-refresh",
        expiry: "2099-01-01T00:00:00Z",
      },
    };

    const b64 = Buffer.from(JSON.stringify(samplePayload)).toString("base64");
    const parsed = (TokenManager as any).parseTokenPayload(b64);
    assert.equal(parsed.token.access_token, "raw-token-abc");
  });

  it("detects keychain auth status", () => {
    const hasAuth = TokenManager.hasAuthToken();
    assert.equal(typeof hasAuth, "boolean");
  });
});
