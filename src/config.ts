import dotenv from "dotenv";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/* Hierarchical .env resolution: cwd -> ~/.neo/.env -> ~/.morpheus/.env -> package root .env */
const packageRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const candidateEnvPaths = [
  path.resolve(process.cwd(), ".env"),
  path.join(os.homedir(), ".neo", ".env"),
  path.join(os.homedir(), ".morpheus", ".env"),
  path.join(packageRootDir, ".env"),
];

for (const envPath of candidateEnvPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
  }
}

export interface NeoConfig {
  port: number;
  host: string;
  defaultModel: string;
  antigravity: {
    endpoint: string;
    projectId: string;
    userAgent: string;
    quotaUserAgent: string;
    keychainService: string;
    keychainAccount: string;
    clientId: string;
    clientSecret: string;
  };
  local: {
    baseUrl: string;
  };
  nvidia: {
    baseUrl: string;
    apiKey?: string;
  };
  orcarouter: {
    baseUrl: string;
    apiKey?: string;
  };
  cloud: {
    openrouterBaseUrl: string;
    openrouterApiKey?: string;
  };
  groq: {
    baseUrl: string;
    apiKey?: string;
  };
  bazaarlink: {
    baseUrl: string;
    apiKey?: string;
  };
  electronhub: {
    baseUrl: string;
    apiKey?: string;
  };
  numes: {
    baseUrl: string;
    apiKey?: string;
  };
  zro: {
    baseUrl: string;
    apiKey?: string;
  };
  opencode: {
    consoleBaseUrl: string;
    goBaseUrl: string;
    apiKey?: string;
  };
  codex: {
    baseUrl: string;
    authPath: string;
    defaultModel: string;
  };
  claude: {
    baseUrl: string;
    tokenUrl: string;
    clientId: string;
    keychainService: string;
    defaultModel: string;
  };
}

export const config: NeoConfig = {
  port: parseInt(process.env.NEO_PORT || process.env.PORT || "8787", 10),
  host: process.env.NEO_HOST || "127.0.0.1",
  defaultModel: process.env.NEO_DEFAULT_MODEL || "claude-opus-4-6-thinking",
  antigravity: {
    endpoint: process.env.AGY_ENDPOINT || "https://daily-cloudcode-pa.googleapis.com",
    projectId: process.env.AGY_PROJECT_ID || "default-cli-project",
    userAgent: process.env.AGY_USER_AGENT || "antigravity/2.24.0",
    quotaUserAgent: process.env.AGY_QUOTA_USER_AGENT || "antigravity/2.24.0",
    keychainService: "gemini",
    keychainAccount: "antigravity",
    clientId: process.env.AGY_CLIENT_ID || "",
    clientSecret: process.env.AGY_CLIENT_SECRET || "",
  },
  local: {
    baseUrl: process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434",
  },
  nvidia: {
    baseUrl: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1",
    apiKey: process.env.NVIDIA_API_KEY,
  },
  orcarouter: {
    baseUrl: process.env.ORCAROUTER_BASE_URL || "https://api.orcarouter.ai/v1",
    apiKey: process.env.ORCAROUTER_API_KEY,
  },
  cloud: {
    openrouterBaseUrl: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1",
    openrouterApiKey: process.env.OPENROUTER_API_KEY,
  },
  groq: {
    baseUrl: process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY,
  },
  bazaarlink: {
    baseUrl: process.env.BAZAARLINK_BASE_URL || "https://api.bazaarlink.ai/v1",
    apiKey: process.env.BAZAARLINK_API_KEY,
  },
  electronhub: {
    baseUrl: process.env.ELECTRONHUB_BASE_URL || "https://api.electronhub.ai/v1",
    apiKey: process.env.ELECTRONHUB_API_KEY,
  },
  numes: {
    baseUrl: process.env.NUMES_BASE_URL || "https://api.numes.ai/api/v1",
    apiKey: process.env.NUMES_API_KEY,
  },
  zro: {
    baseUrl: process.env.ZRO_BASE_URL || "https://zro.moonmath.ai/v1",
    apiKey: process.env.ZRO_API_KEY,
  },
  opencode: {
    consoleBaseUrl: process.env.OPENCODE_CONSOLE_BASE_URL || process.env.OPENCODE_ZEN_BASE_URL || process.env.OPENCODE_INFERENCE_BASE_URL || "https://opencode.ai/inference/openai/v1",
    goBaseUrl: process.env.OPENCODE_GO_BASE_URL || "https://opencode.ai/inference/go/openai/v1",
    apiKey: process.env.OPENCODE_API_KEY,
  },
  codex: {
    baseUrl: process.env.CODEX_APP_SERVER_CHATGPT_BASE_URL || process.env.CODEX_BASE_URL || "https://chatgpt.com/backend-api",
    authPath: process.env.CODEX_AUTH_PATH || path.join(os.homedir(), ".codex", "auth.json"),
    defaultModel: process.env.CODEX_DEFAULT_MODEL || "gpt-6-astra",
  },
  claude: {
    baseUrl: process.env.CLAUDE_BASE_URL || "https://api.anthropic.com",
    tokenUrl: "https://platform.claude.com/v1/oauth/token",
    clientId: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
    keychainService: "Claude Code-credentials",
    defaultModel: process.env.CLAUDE_DEFAULT_MODEL || "claude-opus-5-5",
  },
};
