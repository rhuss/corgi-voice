# Brainstorm: Code-Health Cluster

**Date:** 2026-12-22
**Status:** done (spec `005-code-health-cluster`)

Written without a dialogue, from the inbox entries, the review of 2026-12-22 and the code at `c83b0bf`. The three choices that change what gets built were accepted by Roland on 2026-12-22 (relayed by the coordinating session); see Resolved Questions. Choices still marked "(proposed)" are the author's.

## Problem Framing

Five entries in `idea-inbox.md` came out of the deep reviews of specs 001, 003 and 004. None is a bug a user sees today. Each makes the code harder to change safely: two timers where one should decide, a broadcast that reads like a getter, two line readers with different limits, and control commands that load the whole window.

The entries are up to a month old, so each was checked against the current code:

| Entry | Still true? | What the code does now |
|-------|-------------|------------------------|
| one-ui-update-model | No | The entry says nobody listens to the session's `change` events. Since spec 003 the control server does (`src/control/server.ts:269`), and `--watch` and the sidebar icon depend on it. |
| single-delivery-bound | Partly | The subprocess timeout is gone from deliveries. Two timers remain: the link's 2 s (`src/corgi/link.ts`) and the session's 2.5 s net (`safety_ms` in `src/voice/session.ts`). |
| control-current-is-broadcast | Yes | `current()` in `src/control/server.ts` sends to every watcher when the state changed. |
| trick-stdin-line-cap | Yes | `lines()` in `src/trick/trick.ts` buffers without a limit; the control client stops at 64 KiB. |
| slim-control-entry | Yes, but small | See the measurements below. |

Measured on this Mac (Bun 1.4.5):

| Start | p50 | Memory after load |
|-------|-----|-------------------|
| bare Bun | 5 ms | 4 MB |
| the modules a control command or the trick needs | 8 ms | 7 MB |
| `main.ts` with everything | 15 ms | 13 MB |

`bun run bench:toggle` gives p50 22 ms and p95 25 to 28 ms, against a budget of 200 ms (003 FR-009). Lazy loading saves about 7 ms per command. Nobody will notice that; the gain is that the cost stops growing with the window, and that `main.ts` (732 lines) splits along a natural line.

Success:
- One timer bounds a delivery, and no text is typed after its delivery was given up.
- A control command, `--trick`, `--install-trick` and `--help` load no window, microphone or Whisper module, and a test says so.
- Names and limits say what the code does.
- What the user sees stays the same, apart from the one delivery edge case below.

Failure even if it works: a rewrite of the window's drawing, or a refactor that weakens the tests that pin the delivery rules.

Non-goals: the instance lock, whisper-server authentication, the end-to-end mismatch test, and the other inbox entries.

## Approaches Considered

### Window updates

#### A: Keep the timer for the window, events for the control channel (chosen)
- Pros: no change in behavior. The microphone level changes with every 20 ms frame, so the window has something new to draw nearly every tick anyway. `Screen` writes only the rows that changed, and 001 FR-026 allows frames on a timer.
- Cons: two mechanisms stay, so a comment has to say why.

#### B: Events plus a meter tick
- Pros: one source of change.
- Cons: the meter tick still runs at 20 Hz, so no work is saved. Picker loading, filter switching, the gauge glide and the clocks would each need an event, and a missed one shows as a stale window.

### Delivery bound

#### A: One timer in the link, from the `type()` call on (chosen)
- Pros: 001 FR-012 ("complete or be abandoned within 2 seconds") holds in every case, also when an abandoned `corgi` cannot be killed. A delivery given up while it waits is never sent. Today the session's net can give up on a text that the link still types later.
- Cons: the wait for the previous process to die counts. After an abandoned delivery the next one can lose up to about 250 ms of its 2 s. The session hands over one delivery at a time, so there is no longer wait than that in practice.

#### B: One timer in the link, from the start of the delivery's turn
- Pros: smallest change; only the session's net goes.
- Cons: if a killed `corgi` never exits, the next delivery waits forever, its row stays on "delivering", and later speech fails as backlog.

#### C: Leave both timers
- Pros: nothing to do; the comments already say which one decides.
- Cons: the entry stays open, and the late-typing case stays.

### Control entry

#### A: Move the window into `src/window.ts`, loaded on demand (chosen)
- Pros: `main.ts` keeps the flags, the control commands and the dispatch. One dynamic import is the whole mechanism.
- Cons: about 450 lines move, and tests change their imports.

#### B: Dynamic imports inside today's `main.ts`
- Pros: fewer moved lines.
- Cons: `voice()` uses more than a dozen modules, so the imports clutter the code, and one static import added later undoes the gain.

#### C: Drop it
- Pros: 7 ms is not worth much.
- Cons: every window feature keeps adding to each control command and to the resident trick process.

## Decision

Do four of the five entries as separate commits, and close one-ui-update-model with a comment instead of a change. Order: rename, line splitter, delivery bound, window extraction. The two small ones go first, and the one that moves the most lines goes last.

## Key Requirements

1. **Rename.** `current()` in the control server becomes `refresh()` (proposed), with a comment that it tells the watchers. No change in behavior.
2. **Line splitter.** One splitter in `src/util/`, with a limit the caller passes, used by the control client and the trick (proposed).
   - It holds at most the limit, whatever arrives, and handles characters split across chunks.
   - The client answers `no_answer` for a line over 64 KiB, as now.
   - The trick skips a line over 1 MiB up to its newline, logs it once, and goes on, because only the end of its input may end it.
   - The control server keeps its own reader: it takes one request of 4 KiB, counted in bytes, and ignores the rest.
3. **Delivery bound.** The link's timer is the only one, and it starts at `type()`.
   - A delivery whose time runs out while it waits is rejected and never sent. Its row must not say "may have been typed".
   - A delivery whose time runs out after `pane send` started behaves as today: "no answer in time; may have been typed", process group killed, next delivery only after it is gone.
   - `safety_ms`, `deliverTimeoutMs` and `bounded()` go.
   - Tests that used the session's net get a link that rejects. The link test that hands over two texts at once hands over the second after the first was rejected, as the session does. No other delivery test loses an assertion.
4. **Window extraction.** `src/main.ts` stays the entry file: `package.json`, the `corgi-voice` symlink and every installed trick point at it.
   - A test starts each light command and checks which modules were loaded, not how long it took.
   - Everything a mode needs is loaded before that mode starts. A window or trick that has run for a day must never load a module from a checkout that has changed since.
   - Flags, messages, exit codes and output stay as they are.
5. **Window updates.** A comment at the paint timer says why the window draws on a timer and who the `change` events are for.
6. **Numbers.** `bench:toggle` before and after, recorded with the spec. Baseline: p50 22 ms, p95 25 to 28 ms.
7. **Bookkeeping.** The feature branch removes the five entries from `idea-inbox.md` and adds this document's row to `00-overview.md`.

Baseline at `c83b0bf`: 690 tests pass, `tsc --noEmit` is clean. No branch holds unmerged work on these files.

## Resolved Questions

Accepted by Roland on 2026-12-22:

- one-ui-update-model: the window keeps its 20 Hz paint timer. The entry is closed with a code comment, without a code change.
- single-delivery-bound: the link's 2 s timer is the only delivery bound, and it starts when the session hands over the text.
- slim-control-entry: the window moves into `src/window.ts`, for the split and the flat cost, not for the speed.
- The review runs without external tools (`--no-external`).

## Open Questions

None.
