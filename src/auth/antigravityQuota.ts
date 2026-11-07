import { config } from "../config.js";
import { TokenManager } from "./tokenManager.js";

export interface AntigravityQuotaWindow {
  remainingPercent: number;
  resetsAt: string;
}

export interface AntigravityQuotaSnapshot {
  gemini?: { weekly?: AntigravityQuotaWindow; fiveHour?: AntigravityQuotaWindow };
  claudeGpt?: { weekly?: AntigravityQuotaWindow; fiveHour?: AntigravityQuotaWindow };
  fetchedAt: number;
}

interface QuotaApiBucket {
  displayName?: unknown;
  window?: unknown;
  remainingFraction?: unknown;
  resetTime?: unknown;
  disabled?: unknown;
}

interface QuotaApiGroup {
  displayName?: unknown;
  buckets?: unknown;
}

interface QuotaApiResponse {
  groups?: unknown;
  buckets?: unknown;
}

export function parseAntigravityQuotaResponse(
  value: unknown,
  fetchedAt = Date.now()
): AntigravityQuotaSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const result: AntigravityQuotaSnapshot = { fetchedAt };
  const apiResponse = value as QuotaApiResponse;
  const inputGroups = apiResponse.groups;
  if (Array.isArray(inputGroups)) for (const rawGroup of inputGroups) {
    if (!rawGroup || typeof rawGroup !== "object") continue;
    const group = rawGroup as QuotaApiGroup;
    const name = typeof group.displayName === "string" ? group.displayName : "";
    const key = name === "Gemini Models" ? "gemini" : name === "Claude and GPT models" ? "claudeGpt" : null;
    if (!key || !Array.isArray(group.buckets)) continue;
    const parsed: NonNullable<AntigravityQuotaSnapshot["gemini"]> = {};
    for (const rawBucket of group.buckets) {
      if (!rawBucket || typeof rawBucket !== "object") continue;
      const bucket = rawBucket as QuotaApiBucket;
      if (bucket.disabled === true || typeof bucket.remainingFraction !== "number" ||
          !Number.isFinite(bucket.remainingFraction) || bucket.remainingFraction < 0 || bucket.remainingFraction > 1 ||
          typeof bucket.resetTime !== "string" || !Number.isFinite(Date.parse(bucket.resetTime))) continue;
      const window = bucket.window === "weekly" ? "weekly" : bucket.window === "5h" ? "fiveHour" : null;
      if (!window) continue;
      parsed[window] = {
        remainingPercent: bucket.remainingFraction * 100,
        resetsAt: new Date(bucket.resetTime).toISOString(),
      };
    }
    if (Object.keys(parsed).length) result[key] = parsed;
  }

  if (Array.isArray(apiResponse.buckets)) {
    const geminiBuckets = apiResponse.buckets.filter((bucket): bucket is QuotaApiBucket & { modelId: string } =>
      Boolean(bucket && typeof bucket === "object" && typeof (bucket as { modelId?: unknown }).modelId === "string" &&
        (bucket as { modelId: string }).modelId.startsWith("gemini-")));
    const valid = geminiBuckets.filter((bucket) => typeof bucket.remainingFraction === "number" &&
      Number.isFinite(bucket.remainingFraction) && bucket.remainingFraction >= 0 && bucket.remainingFraction <= 1 &&
      typeof bucket.resetTime === "string" && Number.isFinite(Date.parse(bucket.resetTime)));
    if (valid.length) {
      const current = result.gemini ?? {};
      current.fiveHour = {
        remainingPercent: Math.min(...valid.map((bucket) => bucket.remainingFraction as number)) * 100,
        resetsAt: new Date(valid[0].resetTime as string).toISOString(),
      };
      result.gemini = current;
    }
  }

  return result.gemini || result.claudeGpt ? result : null;
}

async function fetchQuotaSummary(): Promise<unknown> {
  const accessToken = await TokenManager.getAccessToken();
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    "User-Agent": config.antigravity.userAgent,
  };
  const body = JSON.stringify({ project: config.antigravity.projectId });
  const [quotaResponse, summaryResponse] = await Promise.all([
    fetch(`${config.antigravity.endpoint}/v1internal:retrieveUserQuota`, { method: "POST", headers, body }),
    fetch(`${config.antigravity.endpoint}/v1internal:retrieveUserQuotaSummary`, { method: "POST", headers, body }),
  ]);
  if (!quotaResponse.ok) throw new Error(`Antigravity quota request failed (${quotaResponse.status})`);
  const quota = await quotaResponse.json() as QuotaApiResponse;
  if (!summaryResponse.ok) return quota;
  const summary = await summaryResponse.json() as QuotaApiResponse;
  return { ...quota, ...summary };
}

export class AntigravityQuotaCache {
  private snapshot: AntigravityQuotaSnapshot | null = null;
  private lastAttemptAt = 0;
  private inFlight: Promise<void> | null = null;

  constructor(
    private readonly readSummary: () => Promise<unknown> = fetchQuotaSummary,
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
    this.inFlight = this.readSummary()
      .then((data) => {
        const parsed = parseAntigravityQuotaResponse(data, this.now());
        if (parsed) this.snapshot = parsed;
      })
      .catch(() => undefined)
      .finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
}

export const antigravityQuotaCache = new AntigravityQuotaCache();
