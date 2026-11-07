import assert from "node:assert/strict";
import test from "node:test";
import { AntigravityQuotaCache, parseAntigravityUsage } from "../src/auth/antigravityQuota.js";

const usage = [
  "Gemini Models\tWeekly Limit Remaining\t98%\t2026-11-14T12:58:58Z",
  "Gemini Models\tFive Hour Limit Remaining\t75%\t2026-11-07T17:58:58Z",
  "Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-11-10T16:40:17Z",
  "Claude and GPT models\tFive Hour Limit Remaining\t100%\t2026-11-07T20:24:07Z",
].join("\n");

test("parses Antigravity CLI usage groups into validated quota windows", () => {
  const result = parseAntigravityUsage(usage, 1234);
  assert.deepEqual(result, {
    gemini: {
      weekly: { remainingPercent: 98, resetsAt: "2026-11-14T12:58:58.000Z" },
      fiveHour: { remainingPercent: 75, resetsAt: "2026-11-07T17:58:58.000Z" },
    },
    claudeGpt: {
      weekly: { remainingPercent: 100, resetsAt: "2026-11-10T16:40:17.000Z" },
      fiveHour: { remainingPercent: 100, resetsAt: "2026-11-07T20:24:07.000Z" },
    },
    fetchedAt: 1234,
  });
  assert.equal(parseAntigravityUsage("Gemini Models\tWeekly Limit Remaining\t101%\t2026-11-14T12:58:58Z"), null);
});

test("quota cache refreshes in background, deduplicates requests, and serves cached data", async () => {
  let now = 10_000;
  let calls = 0;
  const cache = new AntigravityQuotaCache(async () => {
    calls++;
    return usage;
  }, () => now, 60_000);

  assert.equal(cache.getCached(), null);
  await cache.refresh();
  assert.equal(calls, 1);
  assert.equal(cache.getCached()?.gemini?.weekly?.remainingPercent, 98);

  now += 30_000;
  cache.getCached();
  assert.equal(calls, 1);
  now += 31_000;
  cache.getCached();
  await cache.refresh();
  assert.equal(calls, 2);
});
