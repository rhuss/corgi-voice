---
runbook_version: 1
feature: 005-code-health-cluster
status: passed
mode: light
steps_total: 6
step_results: passed,passed,passed,passed,passed,passed
drafted_at: 2393b39
drafted_fingerprint: f91b8b001b771019f3c0cf86dceaa704dd9a3da468588a31ba442e08dc42775d
tested_at: 20288d6
tested_fingerprint: f91b8b001b771019f3c0cf86dceaa704dd9a3da468588a31ba442e08dc42775d
updated: 2026-12-23
---

# Try it: Code-Health Cluster

<!-- runbook-status -->
> **Status:** passed · 6 of 6 steps (6 passed) · Mode: light · Tested at 20288d6 · 2026-12-23
<!-- /runbook-status -->







## What you're testing

corgi-voice should feel the same as before. You check that in the real window, then look at the three things that did change: control commands load no window code, an over-long line no longer grows the sidebar trick, and a text that was given up is never typed later.

Run everything from the root of the checkout that has this branch, or from main after a merge. In a fresh worktree run `bun install --frozen-lockfile` once.

## Test environment

No fixtures. Steps 1 and 2 use your own Corgi, microphone and Whisper model.

## Steps

### Step 1 of 6: Dictate with the new window (US2)

**Why this step:** the window's code moved to a file of its own, so the first thing to know is that it starts and works.

**Do:**

1. Quit the corgi-voice window that is running now. Only one can run at a time.
2. In a terminal inside this checkout, start `bun src/main.ts --model large-v3-turbo --verbose` (name the model you have installed; without `--model` it is `base.en`).
3. Focus a pane that takes text, and say a sentence.
4. Press `m` twice.

**What you should see:** the window opens as usual, the sentence is typed into the pane and shows as delivered, and `m` switches between MUTED and listening.

**If you see something else:** `cannot load the window` names the file that failed to load. `already running` means the old window is still open. `voice model ... is not installed` means `--model` names one you do not have.

**Result:** Passed, run by Roland on 2026-12-22 and 23. The window opened, and sentences were typed and delivered (`delivery: delivered machine=local pane=939 ms=88 code=0`).

The first try did not pass. Three texts were discarded with `local unreachable: no answer in time` while builds kept the machine at a load average near 30. `corgi list --json` returned 1.6 MB and took up to 1.0 s then, against the poller's limit of 1.5 s. The cause was not proven: the polling code is the same as on main, and old and new code in turns lost nothing a minute later, at a falling load.

Step text corrected before the run: it lacked `--model`, and the default `base.en` is not installed on this machine.

### Step 2 of 6: Mute from another terminal (US2)

**Why this step:** the hotkey and the sidebar icon use this path, which no longer loads the window.

**Needs:** the window from step 1.

**Run:**

```
bun src/main.ts --toggle-mute; bun src/main.ts --status; bun src/main.ts --toggle-mute
```

**What you should see:** three lines, `muted`, `muted`, `listening`, each followed by the target. The window shows a `muted from outside` and an `unmuted from outside` row.

**If you see something else:** `corgi-voice is not running` means the window from step 1 was closed.

**Result:** Passed, run by the agent on 2026-12-23 against the window from step 1.

- Three lines as expected: `muted`, `muted`, `listening`, each with `claude · corgi-voice`; exit 0.
- The window's log has `control: muted from outside` and `control: unmuted from outside`.

### Step 3 of 6: List what a control command loads (US2)

**Why this step:** the point of the split is that no window code is loaded for a hotkey.

**Run:**

```
CV_TEST_LOADED=/tmp/corgi-voice-loaded.json bun tests/fixtures/loaded.ts --help > /dev/null; jq -r '.[]' /tmp/corgi-voice-loaded.json
```

**What you should see:** about a dozen files from `src/control/`, `src/trick/`, `src/util/` and `src/voice/models.ts`. No `src/window.ts`, nothing from `src/ui/` or `src/corgi/`.

**If you see something else:** a file outside `contracts/light-commands.md` means an import crept into the light path.

**Result:** Passed, run by the agent on 2026-12-23. 12 files, all on the list in `contracts/light-commands.md`. No `src/window.ts`, nothing from `src/ui/` or `src/corgi/`.

### Step 4 of 6: Send the trick an over-long line (US3)

**Why this step:** the trick used to keep a line of any length in memory.

**Run:**

```
(head -c 1100000 /dev/zero | tr '\0' x; echo) | bun src/main.ts --trick; echo "exit $?"
```

**What you should see:** `corgi-voice trick: skipped a line from Corgi over 1 MiB`, then `exit 0`.

**If you see something else:** no message means the limit was not applied.

**Result:** Passed, run by the agent on 2026-12-23. `corgi-voice trick: skipped a line from Corgi over 1 MiB`, then `exit 0`.

### Step 5 of 6: Let a text run out of time behind a stuck corgi (US1)

**Why this step:** this is the only change a user can notice, and a real `corgi` cannot be made to hang on demand, so a test stands in for it.

**Run:**

```
bun test tests/corgi/link.test.ts -t "behind a stuck process"
```

**What you should see:** 2 pass, 0 fail. The tests hand over texts while the one before them hangs, see each given up after its time, and check that none is sent, also after the hang ends.

**If you see something else:** a failure prints what was sent.

**Result:** Passed, run by the agent on 2026-12-23. `2 pass`, `0 fail`, 27 checks.

### Step 6 of 6: Time the hotkey command (US2)

**Why this step:** the command must stay far below what you would notice.

**Run:**

```
bun run bench:toggle
```

**What you should see:** `p95 under 200 ms: ok`, with a p50 near 20 ms on an idle machine. It uses a socket of its own, not your window.

**If you see something else:** a busy machine makes it slower; try again when it is idle.

**Result:** Passed, run by the agent on 2026-12-23. `runs 20  p50 16 ms  p95 21 ms  max 22 ms`, `p95 under 200 ms: ok`, at a load average of 5.

## Not covered here

- The renamed `refresh()` and the comment at the paint timer (US4): nothing to see from outside.
- The sidebar icon in Corgi: the installed trick runs from the main checkout, so it changes only after a merge and `corgi tricks reload`.

## Coverage

- US1: step 5, through a test that stands in for a stuck `corgi`.
- US2: steps 1, 2, 3 and 6.
- US3: step 4 for the trick. The client's limit is covered by tests only, as it needs a server that misbehaves.
- US4: not covered, see above.

## Results

All 6 steps passed on 2026-12-23. The window works from its own file, control commands load no window code, an over-long line does not stop the trick, and a text that was given up is not sent.

- The full suite passed on the quiet machine: 733 pass, 0 fail, type check clean.
- Seen on the way: under heavy load Corgi can take longer than the poller's 1.5 s to answer, and what is said then is discarded. This branch does not change the polling.
