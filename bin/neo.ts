#!/usr/bin/env node
import pc from "picocolors";
import { config } from "../src/config.js";
import { createServer } from "../src/server.js";

const banner = `
${pc.green("┌────────────────────────────────────────────────────────┐")}
${pc.green("│")}  ${pc.bold(pc.white("N E O"))}  ${pc.dim("— Universal Proxy & Protocol Router")}           ${pc.green("│")}
${pc.green("│")}  ${pc.dim("The Matrix Personal Intelligence Ecosystem")}             ${pc.green("│")}
${pc.green("└────────────────────────────────────────────────────────┘")}
`;

console.log(banner);

/* Handle 'neo auth' or 'neo status' subcommand */
if (process.argv.includes("auth") || process.argv.includes("status") || process.argv.includes("whoami")) {
  const { authRegistry } = await import("../src/auth/registry.js");
  const statuses = await authRegistry.getAllStatuses();
  console.log(`${pc.bold("Provider Authentication Status:")}\n`);
  for (const s of statuses) {
    const icon = s.authenticated ? pc.green("●") : pc.yellow("○");
    const statusText = s.authenticated ? pc.green("Active") : pc.dim(s.error || "Not configured");
    console.log(`  ${icon} ${pc.bold(s.name)}: ${statusText}`);
    if (s.identity) console.log(`    ${pc.dim("Identity:")} ${pc.cyan(s.identity)}`);
    if (s.expiry) console.log(`    ${pc.dim("Expiry:")}   ${s.expiry}`);
  }
  console.log();
  process.exit(0);
}

/* Handle 'neo login' subcommand */
if (process.argv.includes("login")) {
  const loginIdx = process.argv.indexOf("login");
  const targetProvider = process.argv[loginIdx + 1] || "antigravity";
  const extraArg = process.argv[loginIdx + 2];

  const { authRegistry } = await import("../src/auth/registry.js");
  console.log(`${pc.green("●")} Authenticating provider: ${pc.bold(targetProvider)}...`);

  try {
    const opts: Record<string, unknown> = {};
    if (targetProvider === "openrouter" && extraArg) {
      opts.apiKey = extraArg;
    } else if (targetProvider === "local" && extraArg) {
      opts.baseUrl = extraArg;
    }

    const result = await authRegistry.login(targetProvider, opts);
    console.log(`${pc.green("✔")} Successfully authenticated ${pc.bold(targetProvider)}!`);
    if (result.identity) {
      console.log(`  ${pc.dim("Identity:")} ${pc.cyan(result.identity)}`);
    }
    process.exit(0);
  } catch (err: unknown) {
    console.error(`${pc.red("✖")} Login failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const server = createServer();

server.listen(config.port, config.host, async () => {
  const { authRegistry } = await import("../src/auth/registry.js");
  const statuses = await authRegistry.getAllStatuses();

  console.log(
    `${pc.green("●")} Neo proxy router listening on ${pc.bold(pc.cyan(`http://${config.host}:${config.port}`))}`
  );
  console.log(`  ${pc.dim("Default Model:")}   ${pc.white(config.defaultModel)}`);

  for (const s of statuses) {
    const icon = s.authenticated ? pc.green("●") : pc.dim("○");
    const label = `${s.name}:`.padEnd(20);
    const detail = s.authenticated
      ? pc.green(s.identity || "Active")
      : pc.dim(s.error || "Not configured");
    console.log(`  ${pc.dim(label)} ${icon} ${detail}`);
  }

  console.log(`\n${pc.dim("Endpoints ready:")}`);
  console.log(`  ${pc.cyan("GET")}  /health`);
  console.log(`  ${pc.cyan("GET")}  /v1/models`);
  console.log(`  ${pc.cyan("GET")}  /v1/auth/providers`);
  console.log(`  ${pc.cyan("GET")}  /v1/auth/status`);
  console.log(`  ${pc.cyan("POST")} /v1/auth/login`);
  console.log(`  ${pc.cyan("POST")} /v1/chat/completions\n`);
});

/* Graceful shutdown */
function shutdown() {
  console.log(`\n${pc.yellow("Shutting down Neo proxy router...")}`);
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
