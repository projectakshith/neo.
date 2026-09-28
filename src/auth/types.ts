export type AuthType = "oauth" | "api_key" | "none";

export interface AuthStatus {
  provider: string;
  name: string;
  authType: AuthType;
  authenticated: boolean;
  identity?: string;
  expiry?: string;
  details?: Record<string, unknown>;
  error?: string;
}

export interface LoginOptions {
  provider?: string;
  apiKey?: string;
  baseUrl?: string;
  [key: string]: unknown;
}

export interface AuthProvider {
  readonly id: string;
  readonly name: string;
  readonly authType: AuthType;
  readonly description: string;

  getStatus(): Promise<AuthStatus>;
  login(options?: LoginOptions): Promise<AuthStatus>;
  logout?(): Promise<void>;
}
