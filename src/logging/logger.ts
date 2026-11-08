import pc from "picocolors";

type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, string | number | boolean | null | undefined | string[]>;

const levels: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const secretPattern = /\b(?:Bearer\s+)[A-Za-z0-9._~+\/-]+=*|\bsk-[A-Za-z0-9_-]{12,}|\bAIza[A-Za-z0-9_-]{20,}/gi;

function configuredLevel(): LogLevel {
  const value = process.env.NEO_LOG_LEVEL?.toLowerCase();
  return value === "debug" || value === "warn" || value === "error" ? value : "info";
}

function safeValue(key: string, value: LogFields[string]): LogFields[string] {
  if (/authorization|token|secret|password|api.?key|credential/i.test(key)) return "[REDACTED]";
  if (typeof value === "string") return value.replace(secretPattern, "[REDACTED]").slice(0, 500);
  return value;
}

function write(level: LogLevel, event: string, fields: LogFields = {}): void {
  if (levels[level] < levels[configuredLevel()]) return;
  const timestamp = new Date().toISOString();
  const safeFields = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, safeValue(key, value)]));
  let line: string;
  if (process.env.NEO_LOG_FORMAT?.toLowerCase() === "json") {
    line = JSON.stringify({ timestamp, level, event, ...safeFields });
  } else {
    const levelLabel = level.toUpperCase().padEnd(5);
    const colorLevel = level === "error" ? pc.red : level === "warn" ? pc.yellow : level === "debug" ? pc.dim : pc.green;
    const values = Object.entries(safeFields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${formatValue(value)}`)
      .join(" ");
    line = `${pc.dim(timestamp)} ${colorLevel(levelLabel)} ${pc.bold(event)}${values ? ` ${values}` : ""}`;
  }
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

function formatValue(value: LogFields[string]): string {
  if (typeof value === "string") return /^[A-Za-z0-9._:/-]+$/.test(value) ? value : JSON.stringify(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  return String(value);
}

export const logger = {
  debug: (event: string, fields?: LogFields) => write("debug", event, fields),
  info: (event: string, fields?: LogFields) => write("info", event, fields),
  warn: (event: string, fields?: LogFields) => write("warn", event, fields),
  error: (event: string, fields?: LogFields) => write("error", event, fields),
};
