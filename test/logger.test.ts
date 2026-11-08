import assert from "node:assert/strict";
import test from "node:test";
import { logger } from "../src/logging/logger.js";

test("logger emits structured records and redacts credential fields", () => {
  const originalLog = console.log;
  const previousFormat = process.env.NEO_LOG_FORMAT;
  let output = "";
  process.env.NEO_LOG_FORMAT = "json";
  console.log = (message?: unknown) => { output = String(message); };
  try {
    logger.info("test.event", {
      authorization: "Bearer private-token",
      api_key: "sk-abcdefghijklmnop",
      result: "completed",
    });
  } finally {
    console.log = originalLog;
    if (previousFormat === undefined) delete process.env.NEO_LOG_FORMAT;
    else process.env.NEO_LOG_FORMAT = previousFormat;
  }

  const record = JSON.parse(output) as Record<string, unknown>;
  assert.equal(record.level, "info");
  assert.equal(record.event, "test.event");
  assert.equal(record.authorization, "[REDACTED]");
  assert.equal(record.api_key, "[REDACTED]");
  assert.equal(record.result, "completed");
  assert.equal(typeof record.timestamp, "string");
});
