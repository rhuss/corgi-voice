# Code Review: Code-Health Cluster

**Spec:** specs/005-code-health-cluster/spec.md
**Date:** 2026-12-22
**Reviewer:** Claude (speckit.spex-gates.review-code, ship pipeline stage 7, oversight never, `--no-external`)
**Scope:** `git diff c83b0bf..HEAD` for src/, tests/, README.md and brainstorm/. plan.md and tasks.md were not read.

## Compliance Summary

**Overall Score: 100% (48/48 items) after the fix loop.** Before it the score was 98% (47/48): the first pass took FR-002 as met, and the deep review then showed that it did not hold when the process was held up past the bound.

- Functional Requirements: 18/18
- Acceptance Scenarios: 15/15 (US1 1-5, US2 1-5, US3 1-3, US4 1-2)
- Edge Cases: 10/10 listed; an 11th, a stalled event loop, came out of the review
- Success Criteria: 5/5. SC-003 rests on the numbers in quickstart.md, which this review did not measure again.

No item is superseded or retired. The spec has no `## Constants` section.

### Requirement map

| Item | Implementation | Status |
|------|----------------|--------|
| FR-001 | `CorgiLink.type()` in src/corgi/link.ts sets the one timer at the handover; `run` gets no time bound | Compliant |
| FR-002 | `expire()` gives a waiting text up as `NotSent` at its 2 s; `deliver()` skips it, and checks the time itself for a timer that comes late | Compliant after a fix (6f4b657) |
| FR-003 | `expire()` rejects a sent one with `Timeout` and aborts; the queue waits in `send()` until the process is gone | Compliant |
| FR-004 | `safety_ms`, `deliverTimeoutMs` and `bounded()` are gone; contract in src/voice/link.ts; `reason()` gives "not sent in time"; `report()` counts from the handover | Compliant |
| FR-005 | tests/corgi/link.test.ts, tests/voice/session.test.ts, compared with c83b0bf | Compliant |
| FR-006 | Imports of src/main.ts; allow-list in tests/main.test.ts | Compliant |
| FR-007 | src/main.ts keeps flags, control, dispatch and its own messages; the rest moved to src/window.ts, line for line apart from the split of `main()` | Compliant |
| FR-008 | Two `import()` calls, both in `main()`; pinned by tests/contract.test.ts | Compliant |
| FR-009 | Texts and exit codes compared with c83b0bf. The old exit 2 for `Usage` in the window's catch could not occur | Compliant |
| FR-010 | "loads only the light modules" tests, by `require.cache` | Compliant |
| FR-011 | `LineSplitter` in src/util/lines.ts | Compliant |
| FR-012 | `converse()` in src/control/client.ts ends with `no_answer` on an over-long line | Compliant |
| FR-013 | `lines()` in src/trick/trick.ts, 1 MiB, one report | Compliant |
| FR-014 | `received()` in src/control/server.ts is unchanged | Compliant |
| FR-015 | `refresh()` in src/control/server.ts | Compliant |
| FR-016 | Comment at `setInterval(paint, 50)` in src/ui/ui.ts | Compliant |
| FR-017 | Five entries gone from brainstorm/idea-inbox.md, row 05 in 00-overview.md | Compliant |
| FR-018 | Results in quickstart.md | Compliant |

### Extra behavior (not in the spec)

- The message for a module that does not parse also names the file and line. It refines "one line with the reason".
- `CorgiLinkOptions.run` exists for tests, as the spec's assumption on unkillable processes needs.

## Code Review Guide

1. **Delivery states (FR-001 to FR-004):** `type`, `end`, `expire`, `deliver`, `send` and `close` in src/corgi/link.ts. Follow `phase` from "waiting" to "sent" to "over", and check that every end goes through `end()`.
2. **What moved (FR-007):** compare src/window.ts with `git show c83b0bf:src/main.ts`. Only `open()` is new, and it is the old end of `main()`.
3. **What loads (FR-006, FR-008):** the imports at the top of src/main.ts, `load()` and `loadError()`.
4. **Line limits (FR-011 to FR-013):** src/util/lines.ts, then its two callers.
5. **Wording:** the `VoiceLink` contract in src/voice/link.ts, `refresh()`, the paint timer, and the README's paragraph on the `delivery:` line.

## Deep Review Report

**Gate Outcome:** PASS after fix round 1. 0 Critical and 0 Important findings remain. Details: `review-findings.md`.

| Severity | Found | Fixed | Remaining |
|----------|-------|-------|-----------|
| Critical | 0 | 0 | 0 |
| Important | 1 | 1 | 0 |
| Minor | 20 | 18 | 2 |
| Notable | 1 | - | 1 (captured to brainstorm/idea-inbox.md) |

### Review agents

Counts are as each agent reported them, before merging: two findings came from two agents each.

| Agent | Found | Fixed | Remaining | Status |
|-------|-------|-------|-----------|--------|
| Correctness | 1 | 1 | 0 | completed |
| Architecture & Idioms | 6 | 6 | 0 | completed |
| Security | 3 | 2 | 1 Notable | completed |
| Production Readiness | 4 | 2 | 2 | completed |
| Test Quality | 6 | 6 | 0 | completed |
| Goal Alignment | - | - | - | skipped (no PR) |
| Re-review: correctness, security, production | 1 | 1 | 0 | completed |
| Re-review: architecture, tests | 2 | 2 | 0 | completed |
| CodeRabbit, Codex, Copilot (external) | - | - | - | skipped (`--no-external`) |
| Test suite | 1 | 1 | 0 | 1 fragile test of this branch, on a machine with load 98 |

The re-review used two agents for the five perspectives, not five, because the fixes were small.

MVP: Architecture & Idioms (6 findings, tied with Test Quality, first alphabetically)

### Key fixes applied

1. A text whose time ran out while the event loop was blocked is no longer sent when its turn comes before its late timer (security).
2. The line splitter holds one buffer, not an array per chunk: 1 MiB in 1-byte chunks cost over 100 MB (production, security).
3. A window or setup that does not parse is reported with file and line (correctness, production).
4. One set of open deliveries replaces two containers that repeated `phase` (architecture).
5. The trick words its own 1 MiB report; the window takes only the flags it uses; four comments and a test name corrected (architecture).
6. Tests for a late answer, a setup that cannot load, the terminal check, `--setup --model --corgi`, the session without a bound, and what tiny chunks allocate (test quality, re-review).

### Remaining findings

No Critical or Important ones. Minor, left open:

- src/corgi/link.ts, `expire()`: the `NotSent` log line does not say which stuck send it waited behind. FR-004 fixes that line's form, so this needs a decision on the spec.
- src/corgi/link.ts, `close()`, with `cleanup` in src/window.ts: quitting does not wait for the SIGKILL to a `corgi` that ignores SIGTERM. Older than this branch; in the idea inbox.

Outside this branch: tests/corgi/poller.test.ts:330 can fail on a very busy machine. It counts the second `machine list` call before the first one's failure is logged. It failed 1 of 10 loaded runs on the base commit too.

Post-fix spec coverage: 18/18 functional requirements verified after the fix loop.
