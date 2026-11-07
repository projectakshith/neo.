import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

export interface ClaudeQuotaSnapshot {
  fiveHourUsedPercent: number;
  weeklyUsedPercent: number;
  fiveHourReset?: string;
  weeklyReset?: string;
  fetchedAt: number;
}

function readWindow(result: string, label: "Current session" | "Current week"): { usedPercent: number; reset?: string } | null {
  const heading = label === "Current week" ? "Current week(?:\\s+\\([^\\n)]*\\))?" : "Current session";
  const match = result.match(new RegExp(`^${heading}:\\s*(\\d+(?:\\.\\d+)?)% used(?:\\s*[·•-]\\s*resets\\s+([^\\n(]+))?`, "im"));
  if (!match) return null;
  const usedPercent = Number(match[1]);
  if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) return null;
  return { usedPercent, ...(match[2]?.trim() ? { reset: match[2].trim() } : {}) };
}

export function parseClaudeUsageJson(output: string, fetchedAt = Date.now()): ClaudeQuotaSnapshot | null {
  let envelope: { result?: unknown; is_error?: boolean };
  try {
    envelope = JSON.parse(output) as { result?: unknown; is_error?: boolean };
  } catch {
    return null;
  }
  if (envelope.is_error || typeof envelope.result !== "string") return null;
  const fiveHour = readWindow(envelope.result, "Current session");
  const weekly = readWindow(envelope.result, "Current week");
  if (!fiveHour || !weekly) return null;
  return {
    fiveHourUsedPercent: fiveHour.usedPercent,
    weeklyUsedPercent: weekly.usedPercent,
    ...(fiveHour.reset ? { fiveHourReset: fiveHour.reset } : {}),
    ...(weekly.reset ? { weeklyReset: weekly.reset } : {}),
    fetchedAt,
  };
}

function runClaudeUsage(binary: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, ["--print", "/usage", "--output-format", "json"], {
      timeout: 20_000,
      maxBuffer: 64 * 1024,
      encoding: "utf8",
    }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function readClaudeUsage(): Promise<string> {
  const configured = process.env.CLAUDE_BIN?.trim();
  const candidates = configured
    ? [configured]
    : ["claude", path.join(os.homedir(), ".local", "bin", "claude")];
  let lastError: unknown;
  for (const binary of [...new Set(candidates)]) {
    try {
      return await runClaudeUsage(binary);
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EACCES") throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Claude CLI was not found.");
}

export class ClaudeQuotaCache {
  private snapshot: ClaudeQuotaSnapshot | null = null;
  private lastAttemptAt = 0;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly readUsage: () => Promise<string> = readClaudeUsage,
    private readonly now: () => number = Date.now,
    private readonly refreshMs = 60_000
  ) {}

  public getCached(): ClaudeQuotaSnapshot | null {
    if (this.now() - this.lastAttemptAt >= this.refreshMs) void this.refresh();
    return this.snapshot;
  }

  public refresh(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.lastAttemptAt = this.now();
    this.inFlight = this.readUsage()
      .then((text) => {
        const parsed = parseClaudeUsageJson(text, this.now());
        if (parsed) this.snapshot = parsed;
      })
      .catch(() => undefined)
      .finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
}

export const claudeQuotaCache = new ClaudeQuotaCache();
