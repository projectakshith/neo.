/**
 * Small, process-local round-robin selector for first-party API-key providers.
 * Configure more than one credential with <PROVIDER>_API_KEYS (comma-separated)
 * or numbered <PROVIDER>_API_KEY_1, <PROVIDER>_API_KEY_2, ... variables.
 * A single key remains supported through the legacy <PROVIDER>_API_KEY name.
 */
export class ApiKeyPool {
  private static readonly cursors = new Map<string, number>();

  public static keys(provider: string, singleKeyEnv: string, fallbackKey?: string | null): string[] {
    const pluralKeyEnv = singleKeyEnv.replace(/_API_KEY$/, "_API_KEYS");
    const values: string[] = [];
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
    const index = this.cursors.get(provider) ?? 0;
    this.cursors.set(provider, (index + 1) % keys.length);
    return keys[index % keys.length] ?? null;
  }

  public static clear(provider?: string): void {
    if (provider) this.cursors.delete(provider);
    else this.cursors.clear();
  }
}
