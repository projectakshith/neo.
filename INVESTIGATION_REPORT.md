# Forensic Codebase Investigation & Root Cause Analysis

## 1. Issue Overview & Observed Symptoms

Two provider-authentication issues were investigated.

- Claude credentials in `~/.neo/auth.json` could take precedence over a newer Claude Code Keychain session. Neo could therefore continue using a stale token after Claude Code login.
- Codex rate-limit probing writes JSON-RPC requests to a spawned `codex app-server` process. If the child closes stdin early, a write can emit `EPIPE`. The probe could fail to settle cleanly or leave its timeout active.

## 2. Reproduction Steps & Baseline Evidence

### Claude

`ClaudeAuthProvider.getCredentials()` originally read Neo's saved provider entry before querying macOS Keychain. The new regression test seeds a stale file-store result and puts a fake `security` executable first on `PATH`. It verifies that Keychain credentials win and are migrated to the file store. A second test removes the Keychain command from `PATH` and verifies the saved Neo credentials remain a fallback.

Focused verification passed: `npx tsx --test test/claudeAuth.test.ts test/codexAuth.test.ts` reported 4 tests passed after the fixes.

### Codex

The new subprocess tests put a temporary fake `codex` executable first on `PATH`. One closes stdin before returning a response. The other exits without responding. Both verify that the private rate-limit probe settles with `null` rather than hanging.

Full verification passed: `npm test` reported 46 tests passed and 0 failed. `npm run typecheck` completed successfully.

## 3. Root Cause Analysis & Callstack Trace

### Claude credential precedence

The caller path is `ClaudeAdapter` → `ClaudeAuthProvider.getCredentials()` → credential selection. The earlier selection order checked `CLAUDE_ACCESS_TOKEN`, then Neo's saved file entry, then Keychain. The file entry can be a snapshot from an older login, so it masked the latest Keychain identity.

The provider now preserves explicit `CLAUDE_ACCESS_TOKEN` precedence, then checks Keychain, persists a valid Keychain credential, and only falls back to Neo's file store when Keychain lookup fails or has no usable token.

### Codex subprocess lifecycle

The rate-limit path is `CodexAuthProvider.getStatus()` → `probeRateLimits()` → spawn `codex app-server --listen stdio://` → write initialize and rate-limit JSON-RPC messages to child stdin. Previously, writes were unguarded and the child lifecycle lacked an exit handler. An early child shutdown can close the pipe and produce `EPIPE`.

The probe now routes writes through a guarded helper, handles stdin errors and child exit, terminates the child after `EPIPE`, and clears the timeout through the common completion path. Completion remains idempotent.

## 4. Affected Components & Blast Radius

- `src/auth/providers/claude.ts`: changes Claude credential source precedence. Explicit environment credentials remain first. Keychain now wins over Neo's persisted snapshot. File-store fallback remains available.
- `src/auth/providers/codex.ts`: hardens only the rate-limit probe subprocess lifecycle. It does not change Codex model routing or request authentication.
- `test/claudeAuth.test.ts`: covers Keychain precedence and file-store fallback with temporary command fixtures and stubbed store methods.
- `test/codexAuth.test.ts`: covers early stdin closure and child exit with temporary fake executables.

## 5. Proposed Remediation Plan & Regression Prevention

The remediation is implemented. Regression tests cover the two credential-source outcomes and the two early subprocess shutdown paths. Verification passed with `npm test` (46 passed, 0 failed), `npm run typecheck`, and the focused provider tests (4 passed, 0 failed).

The tests do not exercise a real macOS Keychain or installed Codex CLI. They isolate those external boundaries with temporary executables. A full integration check on macOS with actual Claude Code and Codex logins remains useful to confirm provider-specific credential payload compatibility.

## Evidence and limitations

- `src/auth/providers/claude.ts` and `src/auth/providers/codex.ts` contain the implemented fixes.
- Focused provider tests passed after the final test changes.
- The full suite and TypeScript typecheck passed after the final source and test changes.
- No live provider API calls were made. The tests validate source selection and subprocess failure handling locally.
- The repository had pre-existing local commits (`main...origin/main [ahead 21]`). This investigation did not create commits or push changes.

## 6. Change Receipt

See `CHANGE_RECEIPT.md` for the file-level change summary and verification results.
