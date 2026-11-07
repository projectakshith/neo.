import assert from "node:assert/strict";
import test from "node:test";
import { ClaudeQuotaCache, parseClaudeUsageJson } from "../src/auth/claudeQuota.js";

const output = JSON.stringify({
  type: "result",
  is_error: false,
  result: "You are using your subscription\nCurrent session: 1% used · resets Nov 8 at 12:20am (Asia/Calcutta)\nCurrent week (all models): 6% used · resets Nov 14 at 12:30pm (Asia/Calcutta)",
});

test("parses session and weekly usage from the Claude CLI JSON result", () => {
  assert.deepEqual(parseClaudeUsageJson(output, 1234), {
    fiveHourUsedPercent: 1,
    weeklyUsedPercent: 6,
    fiveHourReset: "Nov 8 at 12:20am",
    weeklyReset: "Nov 14 at 12:30pm",
    fetchedAt: 1234,
  });
  assert.equal(parseClaudeUsageJson("not json"), null);
  assert.equal(parseClaudeUsageJson(JSON.stringify({ is_error: true, result: "Current session: 1% used" })), null);
});

test("Claude quota cache deduplicates concurrent probes and caches the parsed snapshot", async () => {
  let calls = 0;
  const cache = new ClaudeQuotaCache(async () => { calls++; return output; }, () => 1234);
  await Promise.all([cache.refresh(), cache.refresh()]);
  assert.equal(calls, 1);
  assert.equal(cache.getCached()?.weeklyUsedPercent, 6);
});
