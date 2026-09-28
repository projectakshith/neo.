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

/* Handle 'neo login' subcommand */
if (process.argv.includes("login") || process.argv.includes("auth")) {
  console.log(`${pc.green("●")} Starting Google OAuth authentication flow...`);
  try {
    const { TokenManager } = await import("../src/auth/tokenManager.js");
    await TokenManager.login();
    console.log(`${pc.green("✔")} Successfully authenticated and saved credentials to macOS Keychain!`);
    process.exit(0);
  } catch (err: unknown) {
    console.error(`${pc.red("✖")} Login failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const server = createServer();

server.listen(config.port, config.host, async () => {
  const { TokenManager } = await import("../src/auth/tokenManager.js");
  const hasAuth = TokenManager.hasAuthToken();

  console.log(
    `${pc.green("●")} Neo proxy router listening on ${pc.bold(pc.cyan(`http://${config.host}:${config.port}`))}`
  );
  console.log(`  ${pc.dim("Default Model:")}   ${pc.white(config.defaultModel)}`);
  console.log(`  ${pc.dim("Antigravity:")}     ${pc.green(config.antigravity.endpoint)}`);
  console.log(
    `  ${pc.dim("Keychain Auth:")}   ${hasAuth ? pc.green("Active (macOS Keychain)") : pc.yellow("Missing (run `neo login`)")}`
  );
  console.log(`  ${pc.dim("Local (Ollama):")}   ${pc.yellow(config.local.baseUrl)}`);
  console.log(`  ${pc.dim("Cloud Provider:")}   ${pc.blue(config.cloud.openrouterBaseUrl)}`);
  console.log(`\n${pc.dim("Endpoints ready:")}`);
  console.log(`  ${pc.cyan("GET")}  /health`);
  console.log(`  ${pc.cyan("GET")}  /v1/models`);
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
