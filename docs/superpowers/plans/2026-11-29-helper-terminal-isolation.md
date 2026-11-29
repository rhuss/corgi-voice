# Helper Terminal Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No short-lived helper of corgi-voice can reach its terminal, and a helper killed at its bound takes its own children with it.

**Architecture:** `run()` in `src/util/subprocess.ts` spawns each helper with `detached: true`, which gives it a new session without a controlling terminal, so ssh cannot open `/dev/tty` to prompt. Its timeout/abort path signals the helper's process group instead of the helper alone.

**Tech Stack:** TypeScript on Bun, `bun test`.

**Spec:** `brainstorm/04-helper-terminal-isolation.md`

## Global Constraints

- Only `subprocess.run` changes. `src/voice/whisper.ts` and `src/voice/capture.ts` keep their spawns as they are.
- Kill sequence stays SIGTERM, then SIGKILL after `kill_grace_ms` (200 ms).
- All existing tests in `tests/util/subprocess.test.ts` keep passing.

## Review Focus

- The helper already exited when the bound fires: signalling a reused or gone group must not throw (`stop()` already returns early on `exited`; the group signal is wrapped in try/catch).
- A helper whose child daemonized into its own session (ssh `ControlPersist` master) survives the group kill. That is intended; no test needed, the master is in another session.
- `bun test` run without a terminal (CI, Claude): the `/dev/tty` test must detect that its control spawn has no terminal and skip its assertion rather than pass vacuously or fail.

---

### Task 1: Detached helpers with group kill

**Files:**
- Modify: `src/util/subprocess.ts` (`run`, its `Bun.spawn` options and `stop()`)
- Test: `tests/util/subprocess.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `run(argv: string[], opts: Options): Promise<Result>`, unchanged signature.

- [ ] **Step 1: Write the failing tests** in `tests/util/subprocess.test.ts`

`test("a helper cannot open the terminal")`: spawn `script -q /dev/null bun -e <driver>` (macOS `script` syntax), where the driver imports `run` from `src/util/subprocess.ts` by absolute path and runs `sh -c '(exec 3</dev/tty) 2>/dev/null && echo has-tty || echo no-tty'` once through `run(..., { timeoutMs: 2000 })` and once through a plain `Bun.spawn` as the control, printing both results. If the control printed `no-tty`, return early (no terminal to test against). Otherwise `expect(viaRun).toContain("no-tty")`.

`test("a call past its bound also kills the helper's children")`: `run(["sh", "-c", "sleep 30 & echo $!; wait"], { timeoutMs: 200 })`; parse the pid from `out.stdout`; `expect(out.timedOut).toBe(true)`; within 1 s, `process.kill(pid, 0)` throws (poll every 50 ms).

- [ ] **Step 2: Run them to verify they fail**

Run: `bun test tests/util/subprocess.test.ts`
Expected: both new tests FAIL (`has-tty`; the `sleep` pid still alive).

- [ ] **Step 3: Implement in `src/util/subprocess.ts`**

Add `detached: true` to the `Bun.spawn` options, with a comment saying why (ssh prompts on `/dev/tty`, not on the pipes). In `stop()`, replace `child.kill(sig)` with a helper `signal(child, sig)` that calls `process.kill(-child.pid, sig)` and falls back to `child.kill(sig)` when that throws. Update the file's header comment to mention both.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/util/subprocess.test.ts && bun test`
Expected: all PASS. Then `bunx tsc --noEmit` (or the project's typecheck) is clean.

- [ ] **Step 5: Commit**

```bash
git add src/util/subprocess.ts tests/util/subprocess.test.ts brainstorm/04-helper-terminal-isolation.md docs/superpowers/plans/2026-11-29-helper-terminal-isolation.md
git commit -m "fix(subprocess): keep helpers off the terminal and kill their children"
```
