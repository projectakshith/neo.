import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

export interface AntigravityQuotaWindow {
  remainingPercent: number;
  resetsAt: string;
}

export interface AntigravityQuotaSnapshot {
  gemini?: { weekly?: AntigravityQuotaWindow; fiveHour?: AntigravityQuotaWindow };
  claudeGpt?: { weekly?: AntigravityQuotaWindow; fiveHour?: AntigravityQuotaWindow };
  fetchedAt: number;
}

type QuotaWindowName = "weekly" | "fiveHour";
type QuotaGroups = Record<"gemini" | "claudeGpt", Partial<Record<QuotaWindowName, AntigravityQuotaWindow>>>;

export function parseAntigravityUsage(text: string, fetchedAt = Date.now()): AntigravityQuotaSnapshot | null {
  const groups: QuotaGroups = { gemini: {}, claudeGpt: {} };
  for (const line of text.split(/\r?\n/)) {
    const [group, label, percentText, resetsAt] = line.trim().split("\t");
    const window: QuotaWindowName | null = label === "Weekly Limit Remaining"
      ? "weekly"
      : label === "Five Hour Limit Remaining" ? "fiveHour" : null;
    const match = percentText?.trim().match(/^(\d+(?:\.\d+)?)%?$/);
    const percent = match ? Number(match[1]) : NaN;
    if (!group || !window || !Number.isFinite(percent) || percent < 0 || percent > 100) continue;
    const reset = new Date(resetsAt ?? "");
    if (!Number.isFinite(reset.getTime())) continue;
    const key = group === "Gemini Models"
      ? "gemini"
      : group === "Claude and GPT models" ? "claudeGpt" : null;
    if (!key) continue;
    groups[key] ??= {};
    groups[key][window] = { remainingPercent: percent, resetsAt: reset.toISOString() };
  }
  if (!Object.keys(groups.gemini).length && !Object.keys(groups.claudeGpt).length) return null;
  return {
    ...(Object.keys(groups.gemini).length ? { gemini: groups.gemini } : {}),
    ...(Object.keys(groups.claudeGpt).length ? { claudeGpt: groups.claudeGpt } : {}),
    fetchedAt,
  };
}

function runAgyUsage(binary: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, ["--print", "/usage"], {
      timeout: 20_000,
      maxBuffer: 64 * 1024,
      encoding: "utf8",
    }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function readAgyUsage(): Promise<string> {
  const configured = process.env.AGY_BIN?.trim();
  const candidates = configured
    ? [configured]
    : ["agy", path.join(os.homedir(), ".local", "bin", "agy")];
  let lastError: unknown;
  for (const binary of [...new Set(candidates)]) {
    try {
      return await runAgyUsage(binary);
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EACCES") throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Antigravity CLI was not found.");
}

export class AntigravityQuotaCache {
  private snapshot: AntigravityQuotaSnapshot | null = null;
  private lastAttemptAt = 0;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly readUsage: () => Promise<string> = readAgyUsage,
    private readonly now: () => number = Date.now,
    private readonly refreshMs = 60_000
  ) {}

  public getCached(): AntigravityQuotaSnapshot | null {
    if (this.now() - this.lastAttemptAt >= this.refreshMs) void this.refresh();
    return this.snapshot;
  }

  public refresh(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.lastAttemptAt = this.now();
    this.inFlight = this.readUsage()
      .then((text) => {
        const parsed = parseAntigravityUsage(text, this.now());
        if (parsed) this.snapshot = parsed;
      })
      .catch(() => undefined)
      .finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
}

export const antigravityQuotaCache = new AntigravityQuotaCache();
