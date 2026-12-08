import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CodexAuthProvider } from "../src/auth/providers/codex.js";
import { FileAuthStore } from "../src/auth/store.js";
import { config } from "../src/config.js";

const originalPath = process.env.PATH;
const tempDirs: string[] = [];

afterEach(() => {
  process.env.PATH = originalPath;
  for (const directory of tempDirs.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const fakeJwt = (expMs: number) =>
  "eyJhbGciOiJSUzI1NiJ9." +
  Buffer.from(JSON.stringify({ exp: Math.floor(expMs / 1000), email: "test@example.com" })).toString("base64") +
  ".sig";

describe("Codex auth credential precedence", () => {
  it("uses ~/.codex/auth.json credentials before stale Neo store credentials", () => {
    const originalAuthPath = config.codex.authPath;
    const originalGetProvider = FileAuthStore.getProvider;
    const originalSetProvider = FileAuthStore.setProvider;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "neo-codex-auth-"));
    tempDirs.push(tempDir);

    const fakeCodexAuth = path.join(tempDir, "auth.json");
    const freshToken = fakeJwt(Date.now() + 3_600_000);
    fs.writeFileSync(
      fakeCodexAuth,
      JSON.stringify({
        tokens: {
          access_token: freshToken,
          account_id: "fresh-account-id",
        },
      })
    );

    const staleToken = fakeJwt(Date.now() - 3_600_000);
    const stored = { accessToken: staleToken, accountId: "stale-account-id" };
    let migrated: unknown;

    try {
      config.codex.authPath = fakeCodexAuth;
      delete process.env.CODEX_ACCESS_TOKEN;
      delete process.env.CODEX_ACCOUNT_ID;
      FileAuthStore.getProvider = (() => stored) as typeof FileAuthStore.getProvider;
      FileAuthStore.setProvider = ((_provider: string, entry: unknown) => {
        migrated = entry;
      }) as typeof FileAuthStore.setProvider;

      const creds = CodexAuthProvider.getCredentials();
      assert.equal(creds?.accessToken, freshToken);
      assert.equal(creds?.accountId, "fresh-account-id");
      assert.equal((migrated as { accessToken: string })?.accessToken, freshToken);
    } finally {
      config.codex.authPath = originalAuthPath;
      FileAuthStore.getProvider = originalGetProvider;
      FileAuthStore.setProvider = originalSetProvider;
    }
  });

  it("returns Neo saved credentials when ~/.codex/auth.json is unavailable and token is valid", () => {
    const originalAuthPath = config.codex.authPath;
    const originalGetProvider = FileAuthStore.getProvider;
    const freshToken = fakeJwt(Date.now() + 3_600_000);
    const stored = {
      accessToken: freshToken,
      accountId: "saved-account-id",
      email: "saved@example.com",
    };

    try {
      config.codex.authPath = "/non/existent/path/auth.json";
      delete process.env.CODEX_ACCESS_TOKEN;
      delete process.env.CODEX_ACCOUNT_ID;
      FileAuthStore.getProvider = (() => stored) as typeof FileAuthStore.getProvider;

      const creds = CodexAuthProvider.getCredentials();
      assert.deepEqual(creds, stored);
    } finally {
      config.codex.authPath = originalAuthPath;
      FileAuthStore.getProvider = originalGetProvider;
    }
  });
});

describe("Codex auth rate limit probe", () => {
  it("settles when the Codex child closes stdin before responding", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "neo-codex-epipe-"));
    tempDirs.push(directory);
    const executable = path.join(directory, "codex");
    fs.writeFileSync(executable, "#!/bin/sh\\nexec 0<&-\\nsleep 5\\n", { mode: 0o755 });
    process.env.PATH = `${directory}${path.delimiter}${originalPath ?? ""}`;

    const provider = new CodexAuthProvider();
    const probeRateLimits = (provider as unknown as {
      probeRateLimits: () => Promise<unknown>;
    }).probeRateLimits.bind(provider);

    assert.equal(await probeRateLimits(), null);
  });

  it("settles when the Codex child exits before responding", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "neo-codex-probe-"));
    tempDirs.push(directory);
    const executable = path.join(directory, "codex");
    fs.writeFileSync(executable, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    process.env.PATH = `${directory}${path.delimiter}${originalPath ?? ""}`;

    const provider = new CodexAuthProvider();
    const probeRateLimits = (provider as unknown as {
      probeRateLimits: () => Promise<unknown>;
    }).probeRateLimits.bind(provider);

    assert.equal(await probeRateLimits(), null);
  });
});
