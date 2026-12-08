export type RuntimeProviderCredential = Record<string, unknown>;

const credentials = new Map<string, RuntimeProviderCredential>();

export function replaceRuntimeCredentials(
  next: Record<string, RuntimeProviderCredential>,
): void {
  credentials.clear();
  for (const [provider, value] of Object.entries(next)) {
    credentials.set(provider.toLowerCase(), value);
  }
}

export function getRuntimeCredential(provider: string): RuntimeProviderCredential | undefined {
  return credentials.get(provider.toLowerCase());
}
