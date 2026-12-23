# Implementation Plan: Code-Health Cluster

**Branch**: `005-code-health-cluster` | **Date**: 2026-12-22 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/005-code-health-cluster/spec.md`

## Summary

Four independent changes, one commit each, in the order of the user stories:

1. Make the link's timer the only delivery bound, running from `type()` on. A text whose time runs out while it waits is never sent.
2. Move the window from `src/main.ts` to `src/window.ts` and load it on demand.
3. Add `src/util/lines.ts`, a line splitter with a byte limit, and use it in the control client and the trick.
4. Rename the control server's `current()` to `refresh()`, and say at the paint timer why the window draws on a timer.

A last commit does the bookkeeping: inbox, overview, benchmark numbers.

## Technical Context

**Language/Version**: TypeScript 5.9 (type check only), run by Bun 1.4

**Primary Dependencies**: none at run time (`tests/contract.test.ts` pins that); `@types/bun` and `typescript` for development

**Storage**: N/A

**Testing**: `bun test`, `bun run check` (`tsc --noEmit`), by hand `bun run bench:toggle`

**Target Platform**: macOS and Linux terminals

**Project Type**: command-line tool with a terminal window

**Performance Goals**: `--toggle-mute` p95 under 200 ms over 20 runs, p50 not above the one before the change (003 FR-009, SC-003)

**Constraints**: `src/main.ts` stays the entry file; no module is loaded while a window or trick runs; no `bun:ffi`; the running corgi-voice and trick on this machine are not touched

**Scale/Scope**: about 450 lines moved, about 150 new or changed in `src/`, plus tests

## Constitution Check

`.specify/memory/constitution.md` is the unfilled template, so there are no project gates. The rules that do exist are in `tests/contract.test.ts` (imports, no runtime dependencies, only `src/corgi/` runs `corgi`, no native code). The design keeps them. Re-checked after Phase 1: no violation.

## Project Structure

### Documentation (this feature)

```text
specs/005-code-health-cluster/
├── spec.md
├── plan.md              # This file
├── research.md
├── data-model.md        # States of a delivery, the line splitter
├── quickstart.md        # Checks and benchmark results
├── contracts/
│   ├── delivery.md      # What type() promises
│   └── light-commands.md # Which modules a light command may load
└── tasks.md             # From /speckit-tasks
```

### Source Code (repository root)

```text
src/
├── main.ts              # CHANGED: flags, control commands, trick, install, dispatch, load()
├── window.ts            # NEW: everything after the terminal check, moved from main.ts
├── control/
│   ├── client.ts        # CHANGED: uses LineSplitter
│   └── server.ts        # CHANGED: current() is refresh()
├── corgi/link.ts        # CHANGED: one timer from type() on, waiting deliveries
├── trick/trick.ts       # CHANGED: lines() uses LineSplitter with 1 MiB
├── ui/ui.ts             # CHANGED: a comment at the paint timer
├── util/lines.ts        # NEW: LineSplitter
└── voice/
    ├── link.ts          # CHANGED: contract comment, bounded() removed
    └── session.ts       # CHANGED: safety_ms and deliverTimeoutMs removed, "not sent in time"
tests/
├── main.test.ts         # CHANGED: imports; new tests for loading
├── fixtures/loaded.ts   # NEW: runs main and reports the loaded modules
├── contract.test.ts     # CHANGED: dynamic imports only in main.ts
├── control/{client,server}.test.ts
├── corgi/link.test.ts
├── trick/trick.test.ts
├── util/lines.test.ts   # NEW
└── voice/session.test.ts
```

**Structure Decision**: the existing single project. `tests/main.test.ts` keeps its tests and only changes import paths, so the diff shows that the assertions did not change. There is no `tests/window.test.ts`.

## Design

### 1. Refresh and the paint timer (FR-015, FR-016)

- `src/control/server.ts`: rename the local function and its five calls. Its comment becomes: the state now; when it changed since the last look, every watcher gets it. It is not a getter.
- `src/ui/ui.ts`, at `setInterval(paint, 50)`: the window draws on a timer and does not listen to the session's `change` events, because the microphone level changes with every frame, so there is something to draw on nearly every tick, and because the gauge, the clocks, the microphone list and the filter switch change without an event. `Screen` writes only changed rows. The events are for the control channel.

### 2. Line splitter (FR-011 to FR-013)

`src/util/lines.ts` exports `class LineSplitter`:

- `constructor(max: number)`: the longest line taken, in bytes, newline aside.
- `push(chunk: Uint8Array): (string | null)[]`: the lines the chunk completed, in order; `null` stands for one that is over the limit. The `null` comes as soon as the limit is passed, once per line, and the rest of that line is dropped up to its newline.
- `end(): string | null`: the last line without a newline, or `null` when there is none (an over-long one was reported already).
- `held: number`: the bytes held for the line in progress, for the test of SC-005.

It collects copies of the byte pieces and joins and decodes them once the newline comes, so a character split across chunks stays whole and a long line in many chunks costs no repeated copying. It copies because Bun may reuse a socket's buffer.

- **Client**: `max_answer` stays `16 * max_line`. `data` walks `push(chunk)`, stops once settled, and finishes with `no_answer` on `null`.
- **Trick**: `lines(stream, onLong?)` in `src/trick/trick.ts` keeps its name and yields strings. It uses `new LineSplitter(max_event)` with `max_event = 1024 * 1024` and calls `onLong` for the first over-long line only. `main.ts` passes an `onLong` that writes `corgi-voice trick: skipped a line from Corgi over 1 MiB` to standard error.

### 3. One delivery bound (FR-001 to FR-005)

See [contracts/delivery.md](contracts/delivery.md) and [data-model.md](data-model.md).

In `CorgiLink`:

- `type(text)` creates a delivery record (`text`, `started`, `phase`, `abort`, `resolve`, `reject`, `timer`), adds it to `waiting`, starts its timer and appends its turn to the queue.
- The timer: a waiting delivery ends as not sent (`report("failed", ..., "error=NotSent")`, reject with `NotSent`); a sent one is rejected with `Timeout` and its process is aborted, as today.
- A delivery's turn starts by checking its phase: when it is over, the turn returns at once. Otherwise it leaves `waiting`, and the checks (closed, no viewer, own pane, gone) and `pane send` run as today.
- `close()` ends every waiting delivery as `NoViewer` and clears its timer, then stops the poller and aborts the running one, as today.
- Every end goes through one function that clears the timer, so no timer outlives its delivery. That includes the queue's `.catch` for a turn that throws where nothing should.
- `type()` on a closed link rejects at once with `NoViewer`, logs it and starts no timer.

In `VoiceSession`: `await this.deps.link.type(u.text!)`. `reason()` maps `NotSent` to "not sent in time". `maybe_typed` stays tied to `Timeout`. `safety_ms`, `deliverTimeoutMs` and `bounded()` go, and the header comments that mention the net are rewritten.

Tests: the three session tests that used the bound get a `FakeLink.reply` that rejects with `Timeout` after the same time. The two tests about the net are removed; new ones take their place in `tests/corgi/link.test.ts`. The process that does not exit is simulated by a delivery whose `subprocess.run` settles late: a fake `corgi` cannot survive SIGKILL, so `CorgiLinkOptions` gets a `run` option (default `subprocess.run`), used by tests only, like `poller`.

### 4. The window on demand (FR-006 to FR-010)

- `src/window.ts` takes from `main.ts`: `message()` for start-up failures, `corgiCommand`, `ownPaneFrom`, the part of `main()` after the terminal check as `open(given: Flags): Promise<number>`, `Held`, `ending`, `voice`, `muteWhileRecording`, `quitter` and `lateMessage`. It imports `Flags` from `main.ts` as a type only.
- `src/main.ts` keeps `version`, `usage`, `flags`, `control`, `installTrick`, `workingFolder` and `main`. Its own messages (`Usage`, `NoWorkingFolder`, `TerminalRequired`) are constants there. `message()` in the window loses these three cases, and `open()` always returns 1 on a failure: nothing after the flags throws `Usage`. `Flags` is exported.
- `main()` loads `./voice/setup` for `--setup` and `./window` for the window with a dynamic import, through one helper: when the import fails, it prints `corgi-voice: cannot load <what>: <reason>`, with only the first line of the reason, and returns 1. The import comes after the terminal check and before `open()`, so before old settings are taken over, the lock and the terminal.
- `src/voice/settings.ts` is imported by `main.ts` as a type only.
- Check of loaded modules: `tests/fixtures/loaded.ts` imports `main`, runs it with the arguments given and `terminal: true`, and writes the corgi-voice files in `Object.keys(require.cache)` (`package.json` included, the fixture not), relative to the repository, as a JSON list to the file named by `CV_TEST_LOADED`. The test runs it once per light command and compares each list with the allowed set in [contracts/light-commands.md](contracts/light-commands.md). One control case loads the window and must fall outside the set, so the check cannot pass by listing nothing.
- `tests/contract.test.ts`: a dynamic `import(` appears in `src/main.ts` only, twice, which covers FR-008 together with the order in `main()`.

### 5. Bookkeeping (FR-017, FR-018)

Remove the five entries from `brainstorm/idea-inbox.md`, add row 05 to `brainstorm/00-overview.md`, and record the benchmark before (main checkout at `c83b0bf`) and after in `quickstart.md`, three runs each, alternating.

## Risks

- **A moved function changes by accident.** The move is one commit without other edits to the moved text; `git diff --color-moved` shows it. All tests of the moved functions stay.
- **A type import becomes a value import later** and pulls a module into the light path. The module test catches it.
- **The 2 s bound now includes the wait.** The session hands over one delivery at a time, so the wait is at most the 250 ms in which an abandoned process dies.

## Complexity Tracking

No violations.
