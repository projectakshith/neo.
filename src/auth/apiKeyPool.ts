
import { getRuntimeCredential } from "./runtimeCredentials.js";

/**
 * Small, process-local round-robin selector for first-party API-key providers.
 * Configure more than one credential with <PROVIDER>_API_KEYS (comma-separated)
 * or numbered <PROVIDER>_API_KEY_1, <PROVIDER>_API_KEY_2, ... variables.
 * A single key remains supported through the legacy <PROVIDER>_API_KEY name.
 */
export class ApiKeyPool {
  private static readonly cursors = new Map<string, number>();
  private static readonly cooldowns = new Map<string, Map<string, number>>();

  public static async request(
    provider: string,
    singleKeyEnv: string,
    fallbackKey: string | null | undefined,
    send: (key: string) => Promise<Response>,
  ): Promise<Response> {
    const configured = this.keys(provider, singleKeyEnv, fallbackKey);
    if (configured.length === 0) throw new Error(`No API key configured for ${provider}.`);
    let lastErrorResponse: Response | undefined;
    const tried = new Set<string>();

    while (tried.size < configured.length) {
      let key: string | null;
      try {
        key = this.next(provider, singleKeyEnv, fallbackKey);
      } catch (error) {
        if (lastErrorResponse) return lastErrorResponse;
        throw error;
      }
      if (!key || tried.has(key)) break;
      tried.add(key);

      const response = await send(key);
      if (response.status !== 429 && response.status !== 401 && response.status !== 403) return response;

      const cooldown = response.status === 429 ? retryAfterMs(response.headers.get("retry-after")) : 15 * 60_000;
      this.cooldownsFor(provider).set(fingerprint(key), Date.now() + cooldown);
      lastErrorResponse = response.clone();
      void response.body?.cancel();
    }

    if (lastErrorResponse) return lastErrorResponse;
    throw this.cooldownError(provider);
  }

  public static keys(provider: string, singleKeyEnv: string, fallbackKey?: string | null): string[] {
    const pluralKeyEnv = singleKeyEnv.replace(/_API_KEY$/, "_API_KEYS");
    const values: string[] = [];
    const runtime = getRuntimeCredential(provider);
    const runtimeKeys = runtime?.apiKeys;
    if (Array.isArray(runtimeKeys)) {
      values.push(...runtimeKeys.filter((value): value is string => typeof value === "string"));
    }
    if (typeof runtime?.apiKey === "string") values.push(runtime.apiKey);
    const plural = process.env[pluralKeyEnv];
    if (plural) values.push(...plural.split(/[\r\n,]+/));

    const numberedPrefix = `${singleKeyEnv}_`;
    const numbered = Object.keys(process.env)
      .filter((name) => name.startsWith(numberedPrefix) && /^\d+$/.test(name.slice(numberedPrefix.length)))
      .sort((a, b) => Number(a.slice(numberedPrefix.length)) - Number(b.slice(numberedPrefix.length)));
    for (const name of numbered) {
      const value = process.env[name];
      if (value) values.push(value);
    }

    if (process.env[singleKeyEnv]) values.push(process.env[singleKeyEnv]!);
    if (fallbackKey) values.push(fallbackKey);

    const unique = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
    if (unique.length === 0) return [];

    /* Reset the cursor safely if configuration changes while Neo is running. */
    const cursor = this.cursors.get(provider) ?? 0;
    if (cursor >= unique.length) this.cursors.set(provider, 0);
    return unique;
  }

  public static next(provider: string, singleKeyEnv: string, fallbackKey?: string | null): string | null {
    const keys = this.keys(provider, singleKeyEnv, fallbackKey);
    if (keys.length === 0) return null;
    const cooldowns = this.cooldownsFor(provider);
    const now = Date.now();
    const eligible = keys.filter((key) => {
      const until = cooldowns.get(fingerprint(key));
      if (until && until <= now) cooldowns.delete(fingerprint(key));
      return !until || until <= now;
    });
    if (eligible.length === 0) throw this.cooldownError(provider);
    const index = (this.cursors.get(provider) ?? 0) % eligible.length;
    this.cursors.set(provider, (index + 1) % eligible.length);
    return eligible[index] ?? null;
  }

  private static cooldownsFor(provider: string): Map<string, number> {
    let cooldowns = this.cooldowns.get(provider);
    if (!cooldowns) {
      cooldowns = new Map();
      this.cooldowns.set(provider, cooldowns);
    }
    return cooldowns;
  }

  private static cooldownError(provider: string): Error {
    const earliest = [...this.cooldownsFor(provider).values()].sort((a, b) => a - b)[0];
    const error = new Error(earliest
      ? `All configured ${provider} keys are temporarily unavailable until ${new Date(earliest).toISOString()}.`
      : `No eligible API key is available for ${provider}.`);
    error.name = "RateLimitCooldownError";
    return error;
  }

  public static clear(provider?: string): void {
    if (provider) {
      this.cursors.delete(provider);
      this.cooldowns.delete(provider);
    } else {
      this.cursors.clear();
      this.cooldowns.clear();
    }
  }

  public static retryAt(provider: string): number | undefined {
    return [...(this.cooldowns.get(provider)?.values() ?? [])].sort((a, b) => a - b)[0];
  }
}

function fingerprint(key: string): string {
  // This identifier is only used in memory; raw API keys are never written to state or logs.
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}

function retryAfterMs(value: string | null): number {
  if (value) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.max(1000, seconds * 1000);
    const date = Date.parse(value);
    if (Number.isFinite(date)) return Math.max(1000, date - Date.now());
  }
  return 60_000;
}
