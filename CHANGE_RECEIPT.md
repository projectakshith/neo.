# Change Receipt

## Summary

Fixed Claude credential selection so an available Claude Code Keychain session overrides an older Neo file-store snapshot. Hardened the Codex rate-limit probe against early child shutdown and stdin `EPIPE`.

## Changed files

- `src/auth/providers/claude.ts`
  - Preserved `CLAUDE_ACCESS_TOKEN` as the highest-priority source.
  - Moved Keychain lookup before Neo's persisted Claude entry.
  - Kept Neo's file store as a fallback when Keychain credentials are unavailable.
- `src/auth/providers/codex.ts`
  - Added guarded JSON-RPC writes.
  - Handles stdin errors and early process exit through an idempotent completion path.
  - Kills the child after `EPIPE` and clears the probe timeout on completion.
- `test/claudeAuth.test.ts`
  - Verifies Keychain credentials beat stale stored credentials.
  - Verifies stored credentials remain usable when Keychain is unavailable.
- `test/codexAuth.test.ts`
  - Verifies probe completion when the child closes stdin early.
  - Verifies probe completion when the child exits without responding.
- `INVESTIGATION_REPORT.md`
  - Records symptoms, reproduction, root causes, impact, remediation, and limitations.

## Verification

- `npx tsx --test test/claudeAuth.test.ts test/codexAuth.test.ts`: 4 tests passed, 0 failed.
- `npm test`: 46 tests passed, 0 failed.
- `npm run typecheck`: passed.

## Limitations

Tests use controlled fake executables and stubbed file-store methods. They do not exercise a real macOS Keychain, live Claude credentials, or an installed Codex CLI. No commit or push was performed.
