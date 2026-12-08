import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ClaudeAuthProvider } from "../src/auth/providers/claude.js";
import { FileAuthStore } from "../src/auth/store.js";

describe("Claude auth credential precedence", () => {
  it("uses Keychain credentials before stale Neo store credentials", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "neo-keychain-"));
    const previousPath = process.env.PATH;
    const originalGetProvider = FileAuthStore.getProvider;
    const originalSetProvider = FileAuthStore.setProvider;
    const stored = { accessToken: "stale-store-token", refreshToken: "store-refresh" };
    let migrated: unknown;

    try {
      const executable = path.join(directory, "security");
      const payload = {
        claudeAiOauth: {
          accessToken: "fresh-keychain-token",
          refreshToken: "keychain-refresh",
          expiresAt: Date.now() + 3_600_000,
          scopes: ["user:read"],
          subscriptionType: "max",
        },
      };
      fs.writeFileSync(
        executable,
        ["#!/bin/sh", `echo '${JSON.stringify(payload)}'`].join("\n"),
        { mode: 0o755 }
      );
      process.env.PATH = `${directory}${path.delimiter}${previousPath ?? ""}`;
      delete process.env.CLAUDE_ACCESS_TOKEN;
      FileAuthStore.getProvider = (() => stored) as typeof FileAuthStore.getProvider;
      FileAuthStore.setProvider = ((_provider: string, entry: unknown) => {
        migrated = entry;
      }) as typeof FileAuthStore.setProvider;

      const credentials = ClaudeAuthProvider.getCredentials();
      assert.equal(credentials?.accessToken, "fresh-keychain-token");
      assert.equal(credentials?.refreshToken, "keychain-refresh");
      assert.equal((migrated as { accessToken: string }).accessToken, "fresh-keychain-token");
    } finally {
      process.env.PATH = previousPath;
      FileAuthStore.getProvider = originalGetProvider;
      FileAuthStore.setProvider = originalSetProvider;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns Neo's saved credentials when Keychain is unavailable", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "neo-no-security-"));
    const previousPath = process.env.PATH;
    const originalGetProvider = FileAuthStore.getProvider;
    const stored = {
      accessToken: "stored-access-token",
      refreshToken: "stored-refresh-token",
      email: "neo@example.com",
      subscriptionType: "max",
    };

    try {
      process.env.PATH = directory;
      FileAuthStore.getProvider = (() => stored) as typeof FileAuthStore.getProvider;
      assert.deepEqual(ClaudeAuthProvider.getCredentials(), stored);
    } finally {
      process.env.PATH = previousPath;
      FileAuthStore.getProvider = originalGetProvider;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
