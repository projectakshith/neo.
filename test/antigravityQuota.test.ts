import assert from "node:assert/strict";
import test from "node:test";
import { AntigravityQuotaCache, parseAntigravityQuotaResponse } from "../src/auth/antigravityQuota.js";

const response = {
  buckets: [
    { modelId: "gemini-2.5-pro", remainingFraction: 0.75, resetTime: "2026-11-07T17:58:58Z" },
    { modelId: "gemini-2.5-flash", remainingFraction: 0.98, resetTime: "2026-11-07T17:58:58Z" },
  ],
  groups: [
    {
      displayName: "Gemini Models",
      buckets: [
        { window: "weekly", remainingFraction: 0.98, resetTime: "2026-11-14T12:58:58Z" },
        { window: "5h", remainingFraction: 0.75, resetTime: "2026-11-07T17:58:58Z" },
      ],
    },
    {
      displayName: "Claude and GPT models",
      buckets: [
        { window: "weekly", remainingFraction: 1, resetTime: "2026-11-10T16:40:17Z" },
        { window: "5h", remainingFraction: 1, resetTime: "2026-11-07T20:24:07Z" },
      ],
    },
  ],
};

test("parses Antigravity quota API groups and validates bucket values", () => {
  assert.deepEqual(parseAntigravityQuotaResponse(response, 1234), {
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
  assert.equal(parseAntigravityQuotaResponse({ groups: [{ displayName: "Gemini Models", buckets: [
    { window: "weekly", remainingFraction: 1.5, resetTime: "2026-11-14T12:58:58Z" },
  ] }] }), null);
});

test("quota cache deduplicates refreshes and retains parsed snapshots", async () => {
  let now = 10_000;
  let calls = 0;
  const cache = new AntigravityQuotaCache(async () => { calls++; return response; }, () => now, 60_000);

  await Promise.all([cache.refresh(), cache.refresh()]);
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
