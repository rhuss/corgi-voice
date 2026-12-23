# Deep Review Findings

**Date:** 2026-12-22
**Branch:** 005-code-health-cluster
**Rounds:** 2 (round 1 fixed the Important finding and most Minor ones, round 2 only Minor ones from the re-review and the test run)
**Gate Outcome:** PASS
**Invocation:** quality-gate (ship pipeline, oversight never, `--no-external`)

## Summary

| Severity | Found | Fixed | Remaining |
|----------|-------|-------|-----------|
| Critical | 0 | 0 | 0 |
| Important | 1 | 1 | 0 |
| Minor | 20 | 18 | 2 |
| Notable | 1 | - | 1 |
| **Total** | **22** | **19** | **3** |

**Agents completed:** 5/5 internal (Goal Alignment skipped: no PR) + 2 re-review agents for the five perspectives
**External tools:** none, by `--no-external`
**Agents failed:** none

## Findings

### FINDING-1: An expired text could still be sent
- **Severity:** Important
- **Confidence:** 80
- **File:** src/corgi/link.ts:155-157
- **Category:** security
- **Source:** security-agent (as Minor; raised, since FR-002 says MUST never be sent)
- **Round found:** 1
- **Resolution:** fixed (round 1, 6f4b657)

**What is wrong:** `deliver()` looked only at `phase`. When the event loop was blocked past the bound, the queue's callback could run before the overdue timer, so an expired text started its `pane send`.

**Why this matters:** FR-002: such a text must never be sent, and its row must not say it may have been typed. With a real child process a text went out 2611 ms after its handover and ended as `Timeout`. The timer killed the process milliseconds later, so late typing was unlikely, but not ruled out.

**How it was resolved:** `deliver()` compares the time since the handover with the bound before it resolves a target, and gives the text up as `NotSent`. A test blocks the loop for 400 ms. A re-review fuzz of 2100 rounds found no violation; without the check it finds the bug.

### FINDING-2: The splitter kept one array per chunk
- **Severity:** Minor
- **Confidence:** 90
- **File:** src/util/lines.ts
- **Category:** production-readiness
- **Source:** production-readiness-agent (also: security-agent)
- **Round found:** 1
- **Resolution:** fixed (round 1, d2846b9)

**What is wrong:** The limit counted bytes, not the objects that held them.

**Why this matters:** 1 MiB in 1-byte chunks cost 100 to 130 MB, against the header's promise. Both writers are trusted and write whole lines.

**How it was resolved:** One buffer that doubles up to the limit. Peak growth in that case is now about 17 MB of process memory.

### FINDING-3: A file that does not parse was not named
- **Severity:** Minor
- **Confidence:** 85
- **File:** src/main.ts:236-256
- **Category:** correctness
- **Source:** correctness-agent (also: production-readiness-agent)
- **Round found:** 1
- **Resolution:** fixed (round 1, f641d11)

**What is wrong:** `load()` printed `Unexpected ;` or `3 errors building ...`. Bun keeps the place in `position`, and several errors in an `AggregateError`.

**Why this matters:** The likely cause is a half-updated checkout, and "the window" is then rarely the broken file.

**How it was resolved:** `loadError()` takes the first error and adds its file and line.

### FINDING-4: The `NotSent` log line does not name the stuck send
- **Severity:** Minor
- **Confidence:** 80
- **File:** src/corgi/link.ts:148-152
- **Category:** production-readiness
- **Source:** production-readiness-agent
- **Round found:** 1
- **Resolution:** open

**What is wrong:** While a killed `pane send` does not exit, each later text logs `error=NotSent`, and nothing says which machine and pane block the queue. The `abandoned` line comes only once the process is gone.

**Why this matters:** A user who looks into the log during such a hang finds no cause.

**How it was resolved:** Left open. FR-004 fixes the form of this line and the late `abandoned` line, so adding `behind=...` is a decision on the spec. The case needs a process that survives SIGKILL, which the spec calls rare.

### FINDING-5: Quitting does not wait for the SIGKILL
- **Severity:** Minor
- **Confidence:** 85
- **File:** src/corgi/link.ts (close), src/window.ts (cleanup)
- **Category:** production-readiness
- **Source:** production-readiness-agent
- **Round found:** 1
- **Resolution:** open (older than this branch)

**What is wrong:** `close()` sends SIGTERM through the abort; SIGKILL follows 200 ms later from a timer in corgi-voice. When corgi-voice ends sooner, a `corgi` that ignores SIGTERM lives on, and the delivery has no log line.

**Why this matters:** In an experiment such a process typed its text after the exit, when whisper-server stopped within 20 ms.

**How it was resolved:** Left open: the base commit does the same, and a bounded wait in the cleanup changes how corgi-voice quits. Captured in brainstorm/idea-inbox.md as quit-outruns-sigkill.

### FINDING-6: The 1 MiB report was worded away from its limit
- **Severity:** Minor
- **Confidence:** 80
- **File:** src/trick/trick.ts, src/main.ts
- **Category:** architecture
- **Source:** architecture-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, f641d11)

**What is wrong:** The message stood in main.ts, the constant in trick.ts, and the prefix in both.

**Why this matters:** A changed limit would leave a wrong message.

**How it was resolved:** `lines()` words it from `max_event`, with the prefix the trick's other lines use.

### FINDING-7: Two comments contradicted each other
- **Severity:** Minor
- **Confidence:** 78
- **File:** src/control/server.ts:259-261
- **Category:** architecture
- **Source:** architecture-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, 9ca1997)

**What is wrong:** The server said every change the window can show reaches the watchers; the new comment at the paint timer says some do not.

**Why this matters:** User Story 4 is about exactly this.

**How it was resolved:** The server's comment now speaks of changes of the state (`VoiceState`).

### FINDING-8: A test name promised a removed guarantee
- **Severity:** Minor
- **Confidence:** 78
- **File:** tests/voice/session.test.ts:166
- **Category:** architecture
- **Source:** architecture-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, 9ca1997)

**What is wrong:** "a delivery that never returns fails at the bound" now has a link that does return.

**Why this matters:** The session no longer protects against a link that never settles.

**How it was resolved:** Renamed; its assertions are unchanged.

### FINDING-9: The comment on the logged time was wrong for unsent texts
- **Severity:** Minor
- **Confidence:** 75
- **File:** src/corgi/link.ts (report)
- **Category:** architecture
- **Source:** architecture-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, 6f4b657)

**What is wrong:** It said the time ends when the process is gone; for an unsent text there is none.

**Why this matters:** Misleads a reader of the log.

**How it was resolved:** Comment reworded.

### FINDING-10: A delivery's state was kept twice
- **Severity:** Minor
- **Confidence:** 72
- **File:** src/corgi/link.ts
- **Category:** architecture
- **Source:** architecture-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, 6f4b657)

**What is wrong:** `waiting` and `running` repeated what `phase` says, only for `close()`.

**Why this matters:** A later edit that misses one would make `close()` treat a sent text as unsent.

**How it was resolved:** One set, `open`; `close()` asks `phase`.

### FINDING-11: The window took all command-line flags
- **Severity:** Minor
- **Confidence:** 70
- **File:** src/window.ts:75
- **Category:** architecture
- **Source:** architecture-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, f641d11)

**What is wrong:** `open(given: Flags)` imported a type from main.ts with modes that cannot reach it.

**Why this matters:** The two files depended on each other.

**How it was resolved:** It takes `VoiceFlags` and `verbose`; `Flags` is private again.

### FINDING-12: No test for an answer just after the bound
- **Severity:** Minor
- **Confidence:** 88
- **File:** tests/corgi/link.test.ts
- **Category:** test-quality
- **Source:** test-quality-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, 6f4b657)

**What is wrong:** A process that exits 0 while its pipes stay open past the bound was not covered.

**Why this matters:** A mutation logged it as delivered and joined the next text with a space.

**How it was resolved:** Test added; it fails with the mutation.

### FINDING-13: No test for a setup that cannot load, or for its model
- **Severity:** Minor
- **Confidence:** 90
- **File:** tests/main.test.ts
- **Category:** test-quality
- **Source:** test-quality-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, f641d11)

**What is wrong:** Three mutations survived: exit 0, the wrong name in the message, a dropped `--model`.

**Why this matters:** FR-007 and FR-009 name the message.

**How it was resolved:** Tests added.

### FINDING-14: The terminal check was tested as a constant only
- **Severity:** Minor
- **Confidence:** 85
- **File:** tests/main.test.ts
- **Category:** test-quality
- **Source:** test-quality-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, f641d11)

**What is wrong:** Without the check all tests passed.

**Why this matters:** It now also decides whether the window loads.

**How it was resolved:** A test starts corgi-voice without a terminal.

### FINDING-15: The memory test read a counter
- **Severity:** Minor
- **Confidence:** 85
- **File:** tests/util/lines.test.ts
- **Category:** test-quality
- **Source:** test-quality-agent
- **Round found:** 1
- **Resolution:** fixed (rounds 1 and 2)

**What is wrong:** `held` was kept by hand and could differ from what was stored.

**Why this matters:** SC-005 rests on it.

**How it was resolved:** `held` is now the size of the buffer itself; see also FINDING-19.

### FINDING-16: No test that the session has no bound
- **Severity:** Minor
- **Confidence:** 75
- **File:** tests/voice/session.test.ts
- **Category:** test-quality
- **Source:** test-quality-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, 9ca1997)

**What is wrong:** A 2.5 s race put back around `type()` survived.

**Why this matters:** FR-004 removes it.

**How it was resolved:** A test with a link that answers after 2.7 s.

### FINDING-17: A 10 s bound under a 5 s test timeout
- **Severity:** Minor
- **Confidence:** 75
- **File:** tests/corgi/link.test.ts:133
- **Category:** test-quality
- **Source:** test-quality-agent
- **Round found:** 1
- **Resolution:** fixed (round 1, 6f4b657)

**What is wrong:** "deliveries run strictly one at a time" could not use its longer bound.

**Why this matters:** It failed once at background priority.

**How it was resolved:** The test has 15 s.

### FINDING-18: Odd thrown values broke the one line
- **Severity:** Minor
- **Confidence:** 80
- **File:** src/main.ts (loadError)
- **Category:** correctness
- **Source:** re-review agent (behavior)
- **Round found:** 2
- **Resolution:** fixed (round 2)

**What is wrong:** An `AggregateError` without errors printed `undefined`; a `message` that is no string threw.

**Why this matters:** Nothing in Bun or the repository throws these today.

**How it was resolved:** An empty `AggregateError` gives its own message, and any message becomes text. A thrown object without a prototype still ends in a stack trace; that is accepted.

### FINDING-19: The tiny-chunk test passed with the old splitter
- **Severity:** Minor
- **Confidence:** 95
- **File:** tests/util/lines.test.ts
- **Category:** test-quality
- **Source:** re-review agent (tests)
- **Round found:** 2
- **Resolution:** fixed (round 2)

**What is wrong:** It read `held`, which the old code kept right as well.

**Why this matters:** The fix could be lost unnoticed.

**How it was resolved:** The test counts the arrays alive and pins the doubling. It fails with the old splitter.

### FINDING-20: No test that `--setup` hands on `--corgi`
- **Severity:** Minor
- **Confidence:** 88
- **File:** tests/main.test.ts
- **Category:** test-quality
- **Source:** re-review agent (tests)
- **Round found:** 2
- **Resolution:** fixed (round 2)

**What is wrong:** The new test checked the model only, and loosely.

**Why this matters:** A dropped flag would check the wrong command.

**How it was resolved:** The test checks the `[ok] model` line and the named command.

### FINDING-21: The time of a delivery was measured from after its handover
- **Severity:** Minor
- **Confidence:** 95
- **File:** tests/corgi/link.test.ts (ended)
- **Category:** regression
- **Source:** test suite, on a machine with load 98
- **Round found:** 2
- **Resolution:** fixed (round 2)

**What is wrong:** `ended(link.type(...))` read the clock after `type()` had set its timer, so a pause between the two shortened the measured time: 280 ms, at least 290 expected.

**Why this matters:** A test of this branch that fails on a busy machine.

**How it was resolved:** `ended()` hands the text over itself, after it read the clock.

## Notable Observations

### NOTABLE-1
- **File:** src/main.ts:1
- **Category:** security
- **Source:** security-agent
- **Description:** `#!/usr/bin/env bun` lets Bun read `bunfig.toml` and `.env` from the folder corgi-voice is started in. A `preload` there runs before corgi-voice. Older than this branch.
- **Rationale:** Started inside an untrusted clone, corgi-voice runs that clone's code. Captured in brainstorm/idea-inbox.md as bun-reads-current-folder.

## Post-Fix Spec Coverage

All 18 functional requirements were checked again after the fix loop, since the fixes removed code (`waiting`, `running`, `pieces`): all are still implemented. The map is in REVIEW-CODE.md.

## Test Suite Results

The suite ran as four parts in parallel (tests/voice, tests/main.test.ts, tests/corgi, the rest), each time with `bun run check`.

| Run | Tests | Failures | Type check |
|-----|-------|----------|------------|
| Before the fixes | 725 | 0 | clean |
| After round 1 | 733 | 0 | clean |
| After round 2 | 733 | 2 (tests/corgi, load average 98 from other work) | clean |
| Final, on the committed source (load average 88) | 733 | 0 | clean |

The two failures:

- tests/corgi/link.test.ts, "a text whose time runs out behind a stuck process ...": a test of this branch that measured wrongly. FINDING-21, fixed.
- tests/corgi/poller.test.ts:330, "a machine list that fails is logged once ...": neither the test nor src/corgi/poller.ts is touched by this branch. The test waits for the second call and then expects the first one's failure to be logged, which a busy machine can turn around. It failed 1 of 10 runs under load on a copy of the base commit too. Left open.
