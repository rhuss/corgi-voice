# Feature Specification: Code-Health Cluster

**Feature Branch**: `005-code-health-cluster`

**Created**: 2026-12-22

**Status**: Draft

**Input**: User description: "Code-health cluster (brainstorm 05): rename the control server's broadcast, share one capped line splitter between the control client and the trick, make the link's 2 s timer the only delivery bound, move the window out of `main.ts` and load it on demand, and close one-ui-update-model with a comment."

## Clarifications

### Session 2026-12-22

- Q: When a waiting text's time runs out, does its row change at that moment or when its turn comes? → A: At that moment, 2 s after the handover; when its turn comes it is skipped.
- Q: What does the row of a text that was never sent say? → A: "not sent in time"; it is a failed row (a recorded one in a running recording), and the log line says `failed` with `error=NotSent`.
- Q: Are line limits counted in bytes or characters? → A: In bytes, before decoding. Corgi's and the control server's lines are UTF-8, and memory is what the limit protects.
- Q: Does the trick report every over-long line? → A: No, only the first in its lifetime, as it does for each kind of refusal by Corgi.
- Q: Does `--setup` keep loading the window? → A: No. It loads the setup modules on demand, and not the window; the list of loaded modules is checked for the light commands only.

## Context

Five entries in `brainstorm/idea-inbox.md` came out of the deep reviews of specs 001, 003 and 004: one-ui-update-model, single-delivery-bound, control-current-is-broadcast, trick-stdin-line-cap and slim-control-entry. None is a bug a user sees today. Each makes the code harder to change safely.

Checked against the code at `c83b0bf`:

- **Delivery bound**: two timers bound a delivery, the link's (2 s, from the start of the delivery's turn) and the session's safety net (2.5 s, from the handover). If a killed `corgi` process never exits, the session gives up on the next text while the link still holds it and may type it later.
- **Control commands**: `--toggle-mute`, `--status`, `--trick` and the like load every window module first. That is about 15 ms of start time instead of 8, and 13 MB instead of 7. The cost grows with every window feature.
- **Line readers**: the trick buffers a line from Corgi without a limit; the control client stops at 64 KiB.
- **Broadcast**: `current()` in the control server reads like a getter but sends the state to every watcher when it changed.
- **Window updates**: the entry says nobody listens to the session's change events. Since spec 003 the control server does, so `--watch` and the sidebar icon depend on them. The window draws on its own 20 Hz timer.

Decisions accepted by the user on 2026-12-22: the window keeps its paint timer, the link's timer is the only delivery bound, and the window moves into its own file.

The readers of this spec are maintainers of corgi-voice, so it names files and functions where the requirement is about them.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Text that was given up is never typed later (Priority: P1)

The user dictates while Corgi is stuck. A text that corgi-voice reported as failed stays failed: it does not appear in a pane seconds or minutes later, when Corgi recovers.

**Why this priority**: It is the only item with an effect on the user, and a late text can land in the wrong pane.

**Independent Test**: With a fake `corgi` that does not answer, hand over a text, let its time run out, hand over another while the first process is still being stopped, and check what was sent and what each row says.

**Acceptance Scenarios**:

1. **Given** a `corgi` that does not answer, **When** a text is delivered, **Then** it is abandoned 2 s after it was handed over, its row says "no answer in time; may have been typed", and its process is gone before the next delivery starts.
2. **Given** an abandoned delivery whose process does not exit, **When** the next text is handed over and 2 s pass, **Then** that text is given up, its row says "not sent in time" at the end of those 2 s, and it is never sent, also not after the stuck process exits.
3. **Given** scenario 2 and the stuck process has exited, **When** a further text is dictated, **Then** it is typed normally.
4. **Given** a text for a running recording that is given up while it waits, **When** its row ends, **Then** it is kept as recorded with the reason it was not typed.
5. **Given** an abandoned delivery whose process exits after it is killed, **When** the next text waits for that, **Then** it is still typed, within 2 s of its own handover.

---

### User Story 2 - Control commands and the sidebar icon stay light (Priority: P2)

The user binds `corgi-voice --toggle-mute` to a hotkey and keeps the sidebar icon running all day. Neither gets slower or larger when the voice window gains features.

**Why this priority**: No one notices 7 ms today. The value is that the cost stops growing and that the entry file becomes small enough to read.

**Independent Test**: Start each light command in a process of its own and list the modules it loaded; run the full test suite and the toggle benchmark.

**Acceptance Scenarios**:

1. **Given** a running corgi-voice, **When** a control command (`--mute`, `--unmute`, `--toggle-mute`, `--status`, `--watch`) runs, **Then** no window, microphone, Whisper, session, recorder or Corgi-link module is loaded.
2. **Given** Corgi starts `corgi-voice --trick`, or the user runs `--install-trick`, `--help` or a command with wrong flags, **Then** the same holds.
3. **Given** the change, **When** any command runs with any flags, **Then** its output, messages and exit code are the same as before, apart from the changes FR-009 names.
4. **Given** a trick installed before the change, or the `corgi-voice` command on PATH, **When** it is started, **Then** it works without a reinstall.
5. **Given** a voice window or a trick that has been running, **When** the checkout it was started from changes, **Then** it never loads a module from the changed checkout.

---

### User Story 3 - Both line readers have a limit (Priority: P3)

A maintainer finds one line reader with one tested behavior for long lines, instead of two hand-written ones of which one has no limit.

**Why this priority**: Only the trusted Corgi daemon writes to the trick, so this is about alike behavior, not an open hole.

**Independent Test**: Feed the reader chunks of every shape (split lines, split characters, over-long lines) and check the lines and the overflow reports.

**Acceptance Scenarios**:

1. **Given** a line over the trick's limit on its input, **When** more lines follow, **Then** the over-long line is skipped, one diagnostic line says so, and the lines after it work.
2. **Given** an endless line without a newline, **When** it keeps coming, **Then** the memory held for it stays within the limit plus one chunk.
3. **Given** a control server that answers with a line over 64 KiB, **When** a client reads it, **Then** the client reports no answer. Today a complete line slightly over the limit can still be accepted; that ends.

---

### User Story 4 - Names and comments say what the code does (Priority: P3)

A maintainer who reads the control server or the window's paint loop is not misled about what a call does or why the window draws on a timer.

**Why this priority**: Cheap, and prevents a wrong change later.

**Independent Test**: Review of the diff; the existing control server tests pass with no change but the import path of `muteWhileRecording`.

**Acceptance Scenarios**:

1. **Given** the control server, **When** a maintainer reads a call that updates the state, **Then** its name says it refreshes, and its comment says it tells the watchers.
2. **Given** the paint timer, **When** a maintainer asks why the window does not listen to the session's change events, **Then** a comment at the timer answers it and names who does listen.

### Edge Cases

- A delivery's time runs out at the moment its turn starts: it is either sent or given up as not sent, never both.
- corgi-voice closes while a text waits: the text is rejected at once as `NoViewer`, logged once and never sent, and its timer is cleared.
- Several texts are handed over at once: each has its own 2 s, and those whose time runs out before their turn are not sent. The session itself hands over one at a time.
- A failed delivery (an exit code, no viewer, pane gone, the voice's own pane) behaves as before.
- A line of exactly the limit is accepted; one byte more is not.
- A multi-byte character is split across two chunks: it arrives whole.
- The last line of the trick's input has no newline: it is still read, unless it is over the limit.
- One chunk holds an over-long line and complete lines after it: only the over-long one is skipped.
- `--setup` is not a light command: it loads the setup modules on demand, but not `src/window.ts` or `src/ui/ui.ts`. The theme names that `settings.ts` checks against may load.
- The window's module cannot be loaded: corgi-voice prints one line with the reason and exits 1, before it takes over old settings, the lock or the terminal.

## Requirements *(mandatory)*

### Functional Requirements

**Delivery bound**

- **FR-001**: Each delivery MUST be bounded by exactly one timer, owned by the link. It starts when the text is handed over (`type()`) and ends the delivery after 2 s (`deadline_ms`). This replaces the start at the delivery's turn and refines 001 FR-012, which stays in force.
- **FR-002**: A delivery whose time runs out before its `pane send` started MUST be rejected and MUST never be sent afterwards. It is rejected at the end of its 2 s, not when its turn comes. Its row MUST say "not sent in time" and MUST NOT say it may have been typed (`maybe_typed` stays false).
- **FR-003**: A delivery whose time runs out after its `pane send` started MUST behave as before: rejected at once as "no answer in time; may have been typed", its process group killed, the next delivery started only after the process is gone.
- **FR-004**: The session's own delivery bound (`safety_ms`, the `deliverTimeoutMs` option and `bounded()`) MUST be removed. The `VoiceLink` contract MUST say that `type()` always settles within the bound, and that `Error("NotSent")` means the text was never sent. A delivery's end MUST still be logged once, without the text: an abandoned one once its process is gone, as before; one that was never sent when its time runs out, as `failed` with `error=NotSent`, and not again when its turn comes. The logged `ms` counts from the handover.
- **FR-005**: Every delivery test in place MUST keep its assertions, apart from those about the removed bound and the one link test that hands over a second text while the first is stuck. That test hands over the second text after the first was rejected, as the session does, and keeps its other assertions. Session tests that used the session's bound only to end a delivery get a fake link that rejects with `Timeout` after the same time, and keep their assertions.

**Light commands**

- **FR-006**: The control commands, `--trick`, `--install-trick`, `--help` and usage errors MUST load only these modules of corgi-voice: `src/main.ts`, `src/control/`, `src/trick/`, `src/voice/models.ts`, and from `src/util/` `errors`, `paths`, `text` and the line splitter, plus `package.json` for the version. `src/control/server.ts` may stay loaded, since the client shares its constants.
- **FR-007**: The window's code MUST live in `src/window.ts`, loaded on demand. `src/main.ts` MUST stay the entry file and keep the flags, the control commands and the dispatch, with the few messages it prints itself (wrong flags, a removed working folder, no terminal, a window or setup that cannot be loaded). Everything after the terminal check, including the run's cleanup, quitting and the start-up error messages, belongs to the window.
- **FR-008**: All modules a mode needs MUST be loaded before that mode starts its work. No module may be loaded later, while a window or a trick runs.
- **FR-009**: Flags, output, messages and exit codes MUST stay the same, apart from the changes FR-002, FR-004, FR-012 and FR-013 name and the message for a window or setup that cannot be loaded.
- **FR-010**: An automated test MUST check the loaded modules of each light command, by listing them and not by timing. It checks against the list in FR-006, so any other module fails it.

**Line reader**

- **FR-011**: One line splitter in `src/util/` MUST serve the control client and the trick. The caller gives the limit in bytes as received, newline aside. The splitter reports an over-long line to the caller once, holds no more than the limit plus one chunk, and keeps characters split across chunks whole.
- **FR-012**: The control client MUST treat a line over 64 KiB as no answer, whether its newline has arrived or not.
- **FR-013**: The trick MUST skip a line over 1 MiB up to its newline, write one diagnostic line to standard error for the first such line only, and go on. Only the end of its input ends it (004 FR-006, FR-007).
- **FR-014**: The control server keeps its own reader for its single 4 KiB request (003 FR-002). It MUST NOT change.

**Names, comments and records**

- **FR-015**: `current()` in the control server MUST be renamed to `refresh()`, with a comment that a change goes to every watcher. No behavior changes.
- **FR-016**: A comment at the window's paint timer MUST say why the window draws on a timer and who the session's change events are for. The way the window draws MUST NOT change.
- **FR-017**: The five entries MUST be removed from `brainstorm/idea-inbox.md`, and `brainstorm/00-overview.md` MUST get row 05 (code-health-cluster, `005-code-health-cluster`). The missing row 04 is out of scope. The brainstorm document itself is in the user's main checkout and not part of this branch.
- **FR-018**: The numbers of the toggle benchmark before and after MUST be recorded in `specs/005-code-health-cluster/quickstart.md`, as spec 003 does.

### Key Entities

- **Delivery**: one text on its way to a pane. It waits, is sent, and ends as delivered, failed, abandoned (sent, no answer in time) or not sent (its time ran out while it waited).
- **Light command**: a start of corgi-voice that opens no window and needs no microphone, Whisper or Corgi: the control commands, the trick, its install, the help and usage errors.
- **Line splitter**: turns chunks of bytes into lines, with a limit per line and a report when a line is over it.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In every automated run with a stuck `corgi`, a text that was given up while waiting is typed 0 times, and each delivery ends within 2 s of its handover (2.4 s allowed in tests, for a busy machine).
- **SC-002**: Each light command loads 0 modules of the window, the microphone, Whisper or the Corgi link in the automated check.
- **SC-003**: `--toggle-mute` stays under 200 ms at the 95th percentile over 20 runs, and its p50 is not higher than before, both measured on the same machine in the same session, best of three runs (at the time of writing: p50 21 to 22 ms, p95 24 to 28 ms).
- **SC-004**: All tests in place before the change pass with their assertions unchanged, apart from the ones FR-005 names, with new tests for every acceptance scenario that can be automated. Tests may change where they import a moved function from; `main.ts` MUST NOT re-export window code to avoid that. Where a function is split between `main.ts` and `src/window.ts`, its test may call both parts; the expected texts stay the same. The type check is clean.
- **SC-005**: Holding an endless line costs at most its limit plus one chunk of buffered data in the automated check.

## Assumptions

- The session hands over one delivery at a time, so in practice a text waits only for the process of an abandoned delivery before it, up to about 250 ms. That is taken from its 2 s.
- A process that survives SIGKILL is rare (a call stuck in the kernel). Tests stand in for it with a helper that settles late.
- 1 MiB is far above any event Corgi sends to a trick. The limit is there to bound memory, not to reject real events.
- The row text for a delivery that was not sent is new wording; no script reads it.
- Out of scope: the instance lock, whisper-server authentication, the end-to-end mismatch test, the other inbox entries, and any change to how the window draws.
- A running voice window and sidebar trick keep the old code until the user restarts them.
