import dotenv from "dotenv";
import path from "node:path";
import os from "node:os";

/* Load environment variables from local .env or fallback locations */
dotenv.config();

export interface NeoConfig {
  port: number;
  host: string;
  defaultModel: string;
  antigravity: {
    endpoint: string;
    projectId: string;
    userAgent: string;
    keychainService: string;
    keychainAccount: string;
    clientId: string;
    clientSecret: string;
  };
  local: {
    baseUrl: string;
  };
  cloud: {
    openrouterBaseUrl: string;
    openrouterApiKey?: string;
  };
}

export const config: NeoConfig = {
  port: parseInt(process.env.NEO_PORT || process.env.PORT || "8787", 10),
  host: process.env.NEO_HOST || "127.0.0.1",
  defaultModel: process.env.NEO_DEFAULT_MODEL || "claude-opus-4-6-thinking",
  antigravity: {
    endpoint: process.env.AGY_ENDPOINT || "https://daily-cloudcode-pa.googleapis.com",
    projectId: process.env.AGY_PROJECT_ID || "default-cli-project",
    userAgent: "antigravity/0.22.5",
    keychainService: "gemini",
    keychainAccount: "antigravity",
    clientId: process.env.AGY_CLIENT_ID || "",
    clientSecret: process.env.AGY_CLIENT_SECRET || "",
  },
  local: {
    baseUrl: process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434",
  },
  cloud: {
    openrouterBaseUrl: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
    openrouterApiKey: process.env.OPENROUTER_API_KEY,
  },
};
