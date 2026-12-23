# Brainstorm: Helper Terminal Isolation

**Date:** 2026-11-29
**Status:** done (f60e63b, 005600a)

## Problem Framing

The voice window stopped taking keys, and its footer showed `roland@marovo's password:`. corgi-voice polls `corgi --machine marovo list --json` every second and delivers with `corgi --machine marovo pane send`. Corgi runs those over `ssh` with `BatchMode=no`. When key login to marovo failed, ssh asked for a password. It asked on the terminal it opened itself (`/dev/tty`), not on the pipes corgi-voice gave it, because every helper shares corgi-voice's controlling terminal. ssh then read the keys meant for the TUI. When the 1.5 s bound ran out, corgi-voice killed only `corgi`; the `ssh` below it could stay behind, holding the terminal and possibly leaving it in line mode.

Corgi is fixed separately (tals/corgi#249, branch `fix/no-prompt-without-tty` in the fork: no prompt unless stdin is a terminal). corgi-voice must not depend on that: no helper, of any build, may reach its terminal.

Success:
- A helper that wants to prompt fails instead, and the window shows the existing "marovo unreachable" reason (`Permission denied (` already maps to it in `src/corgi/errors.ts`).
- A helper killed at its bound takes its children with it.
- Keys keep working in the window whatever a helper does.

Non-goals:
- Telling the user that a password was wanted. "unreachable" plus the verbose log is enough; the fix is on the ssh side.
- The long-lived `whisper` and capture processes. They have `stdin: "ignore"` and never prompt; detaching them would also stop them getting a hangup when the terminal closes.

## Approaches

- **New session per helper (chosen).** `Bun.spawn(..., { detached: true })` in `src/util/subprocess.ts` puts each helper in its own session with no controlling terminal (verified: a detached child cannot open `/dev/tty`). ssh then has nowhere to prompt and fails at once. On a bound or abort, signal the whole process group (`process.kill(-pid, ...)`) so `ssh` dies with `corgi`. One choke point covers every Corgi call (`poller.ts`, `link.ts`, `command.ts`) and the setup probes.
- **ssh environment only** (`SSH_ASKPASS=/usr/bin/false`, `SSH_ASKPASS_REQUIRE=force`). Stops ssh's password prompt, but not host-key questions answered on the tty, nor any other tool that opens `/dev/tty`. Kept out: the session covers it.
- **Re-assert raw mode in the TUI** after each helper. Repairs a symptom; the helper would still have read the keys. Not done.

## Design

`subprocess.run` spawns with `detached: true`. `stop()` sends SIGTERM, then SIGKILL after 200 ms, to `-child.pid` (the group), falling back to `child.kill()` if the group signal throws. Persisted ssh control masters daemonize into their own session, so killing the group leaves them alone.

Tests in `tests/util/subprocess.test.ts`:
- a helper cannot open `/dev/tty` (run under `script` so the test itself has a terminal);
- a helper's own child (`sh -c 'sleep 30 & echo $!; wait'`) is gone after the bound kills the helper.
