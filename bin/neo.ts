#!/usr/bin/env node
import pc from "picocolors";
import { execFileSync } from "node:child_process";
import { config } from "../src/config.js";
import { logger } from "../src/logging/logger.js";

process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && /SQLite is an experimental feature/i.test(warning.message)) return;
  logger.warn("runtime.warning", { name: warning.name, message: warning.message });
});

const bannerWidth = 56;
const bannerLine = (plain: string, styled = plain) =>
  `${pc.green("│")} ${styled}${" ".repeat(Math.max(0, bannerWidth - plain.length - 1))}${pc.green("│")}`;
console.log([
  pc.green(`┌${"─".repeat(bannerWidth)}┐`),
  bannerLine("N E O", pc.bold(pc.white("N E O"))),
  bannerLine("OpenAI-compatible API gateway", pc.dim("OpenAI-compatible API gateway")),
  pc.green(`└${"─".repeat(bannerWidth)}┘`),
].join("\n"));

const { createServer } = await import("../src/server.js");

async function readHiddenInput(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error("A TTY is required for hidden API-key entry. Set NVIDIA_API_KEY in the environment instead.");
  }

  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let value = "";
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();

    const finish = (error?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value.trim());
    };

    const onData = (chunk: Buffer) => {
      for (const character of chunk.toString("utf8")) {
        if (character === "\u0003") return finish(new Error("API-key entry cancelled."));
        if (character === "\r" || character === "\n") return finish();
        if (character === "\u007f" || character === "\b") value = value.slice(0, -1);
        else value += character;
      }
    };

    stdin.on("data", onData);
  });
}

/* Handle `neo auth`, `neo status`, and `neo whoami`. */
if (process.argv.includes("auth") || process.argv.includes("status") || process.argv.includes("whoami")) {
  const { authRegistry } = await import("../src/auth/registry.js");
  const statuses = await authRegistry.getAllStatuses();
  console.log("Provider status\n");
  for (const status of statuses) {
    const icon = status.authenticated ? pc.green("✓") : pc.yellow("!");
    const identity = status.provider === "openrouter" && status.authenticated
      ? "API key configured"
      : status.identity;
    const state = status.authenticated ? identity || "Ready" : status.error || "Not configured";
    console.log(`  ${icon} ${pc.white(status.name.padEnd(32))}  ${status.authenticated ? pc.green(state) : pc.yellow(state)}`);
  }
  process.exit(0);
}

/* Handle `neo login [provider]`. */
if (process.argv.includes("login")) {
  const loginIndex = process.argv.indexOf("login");
  const provider = process.argv[loginIndex + 1] || "antigravity";
  const extraArg = process.argv[loginIndex + 2];
  const { authRegistry } = await import("../src/auth/registry.js");
  logger.info("auth.login.started", { provider });

  try {
    const options: Record<string, unknown> = {};
    if (provider === "openrouter" && extraArg) options.apiKey = extraArg;
    else if (provider === "nvidia") {
      if (extraArg === "--clipboard") {
        const apiKey = execFileSync("pbpaste", [], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
        if (!apiKey) throw new Error("Clipboard is empty. Copy the NVIDIA API key first.");
        options.apiKey = apiKey;
      } else {
        options.apiKey = await readHiddenInput("NVIDIA API key (input hidden): ");
      }
    }
    else if (provider === "orcarouter") {
      if (extraArg === "--clipboard") {
        const apiKey = execFileSync("pbpaste", [], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
        if (!apiKey) throw new Error("Clipboard is empty. Copy the OrcaRouter API key first.");
        options.apiKey = apiKey;
      } else {
        options.apiKey = await readHiddenInput("OrcaRouter API key (input hidden): ");
      }
    }
    else if (provider === "local" && extraArg) options.baseUrl = extraArg;

    const result = await authRegistry.login(provider, options);
    logger.info("auth.login.completed", { provider });
    console.log(`Authentication completed for ${provider}.`);
    if (result.identity) console.log(`Account: ${result.identity}`);
    process.exit(0);
  } catch (error: unknown) {
    logger.error("auth.login.failed", {
      provider,
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
}

const server = createServer();
const address = `http://${config.host}:${config.port}`;

server.on("error", (error) => {
  logger.error("server.error", { address, error: error.message });
  process.exitCode = 1;
});

server.listen(config.port, config.host, () => {
  void import("../src/auth/registry.js")
    .then(({ authRegistry }) => authRegistry.getAllStatuses())
    .then((statuses) => {
      console.log(`\n${pc.green("✓")} Neo API gateway listening on ${pc.bold(pc.cyan(address))}`);
      console.log(`  ${pc.dim("Default model:")} ${pc.white(config.defaultModel)}`);
      console.log(`\n${pc.dim("Providers")}`);
      for (const status of statuses) {
        const icon = status.authenticated ? pc.green("✓") : pc.yellow("!");
        const identity = status.provider === "openrouter" && status.authenticated
          ? "API key configured"
          : status.identity;
        const state = status.authenticated ? identity || "Ready" : status.error || "Not configured";
        console.log(`  ${icon} ${pc.white(status.name.padEnd(32))}  ${status.authenticated ? pc.green(state) : pc.yellow(state)}`);
      }
      console.log(`\n${pc.dim("Endpoints")}`);
      console.log(`  ${pc.cyan("GET")}  /health`);
      console.log(`  ${pc.cyan("GET")}  /v1/models`);
      console.log(`  ${pc.cyan("GET")}  /v1/auth/providers`);
      console.log(`  ${pc.cyan("GET")}  /v1/auth/status`);
      console.log(`  ${pc.cyan("POST")} /v1/auth/login`);
      console.log(`  ${pc.cyan("POST")} /v1/auth/logout`);
      console.log(`  ${pc.cyan("POST")} /v1/chat/completions\n`);
    })
    .catch((error: unknown) => {
      logger.error("provider.status_check_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
});

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("server.shutdown.started", { signal });
  server.close((error) => {
    if (error) {
      logger.error("server.shutdown.failed", { error: error.message });
      process.exitCode = 1;
      return;
    }
    logger.info("server.stopped");
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
