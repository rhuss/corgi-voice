# Tasks: Code-Health Cluster

**Input**: Design documents from `specs/005-code-health-cluster/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: asked for by the spec (FR-005, FR-010, SC-004). Write each new test before the change it covers and see it fail, apart from the guards that say otherwise.

**Organization**: by user story. Each story ends in one commit of its own; `bun run check` and the full suite pass at each commit.

## Phase 1: Setup

- [X] T001 Install the development dependencies in the worktree with `bun install --frozen-lockfile` (`node_modules/` is ignored by git) and confirm the baseline: `bun run check` clean, `bun test` 690 pass, 0 fail

## Phase 2: Foundational

None. The stories do not depend on each other.

## Phase 3: User Story 1 - Text that was given up is never typed later (P1) 🎯 MVP

**Goal**: the link's timer, running from `type()` on, is the only bound of a delivery.

**Independent Test**: `bun test tests/corgi/link.test.ts tests/voice/session.test.ts`

- [X] T002 [US1] Write tests in `tests/corgi/link.test.ts` for contracts/delivery.md and the transitions in data-model.md, with a new test-only option `run` of `CorgiLinkOptions` (default `subprocess.run`) that stands in for a process that does not exit: (a) a text handed over while an abandoned process hangs is rejected with `NotSent` at its own bound, is never sent, also after the hang ends, and the text after that is typed normally (US1 scenarios 2 and 3); (b) with the fake `corgi`, a text handed over right after an abandoned one waits for the dead process, is still typed, and settles within 2 s of its handover, 2.4 s allowed (scenario 5, SC-001); (c) several texts handed over at once behind a hang each end at their own bound and none is sent; (d) `close()` while a text waits rejects it at once with `NoViewer`, logs it once, never sends it, and leaves no timer (a child `bun` process with a `deliverMs` of 20 s closes the link while a second text waits behind a sent one whose `run` stand-in settles with `timedOut: true` when its signal aborts, and exits within a few seconds); `type()` after `close()` rejects at once with `NoViewer`, also behind a hanging process; (e) a `NotSent` delivery logs exactly one line `delivery: failed ms=<n> error=NotSent`, without the text, and nothing more when its turn comes; (f) the logged `ms` counts from the handover; (g) a turn that throws where nothing should, with a short `deliverMs`, still has exactly one log line after its bound has passed
- [X] T003 [US1] Change the one test "a delivery with no answer is abandoned at 2 s, killed, and the next waits for it" in `tests/corgi/link.test.ts` to hand over the second text after the first was rejected; keep every other assertion (FR-005). Give "deliveries run strictly one at a time in order" a larger `deliverMs`, assertions unchanged: its four texts now share one bound, which a busy machine could reach
- [X] T004 [US1] Implement the delivery record and its phases `waiting`, `sent`, `over` in `src/corgi/link.ts` as in plan.md "One delivery bound" and data-model.md: one timer per delivery from `type()` on, `NotSent` for a waiting one, `Timeout` plus abort for a sent one, a turn that finds its delivery over returns at once, `close()` ends the waiting ones, `type()` on a closed link rejects at once without a timer, one function ends a delivery and clears its timer, also from the queue's `.catch`; update the file header and the comment in `deliver`
- [X] T005 [US1] In `src/voice/link.ts` remove `bounded()`, and rewrite the comments of `VoiceLink` and `deadline_ms` to contracts/delivery.md: `type()` always settles within the bound, `NotSent` means never sent, the link's timer is the only bound
- [X] T006 [US1] In `src/voice/session.ts` remove `safety_ms`, the `deliverTimeoutMs` option and the use of `bounded()`, map `NotSent` to "not sent in time" in `reason()`, keep `maybe_typed` tied to `Timeout`, and rewrite the header comment that mentions the net
- [X] T007 [US1] In `tests/voice/session.test.ts` remove the two tests about the net ("the session's safety net lies above…", "the session's own delivery bound is a 2.5 s safety net") and the `timeout` option of the `session()` helper; give the three tests that used it ("a delivery that never returns fails at the bound…", "a Corgi that is slow to take text…", "a recorded passage whose typing gets no answer…") a fake link that rejects with `Timeout` after the same time, with their assertions unchanged; add tests that `NotSent` gives a failed row "not sent in time" with `maybe_typed` false, and in a running recording a recorded row with that reason (US1 scenarios 2 and 4)
- [X] T008 [US1] Run `bun run check` and the full suite, then commit as `refactor(corgi): one timer bounds a delivery, from the handover on`

**Checkpoint**: story 1 works on its own.

## Phase 4: User Story 2 - Control commands and the sidebar icon stay light (P2)

**Goal**: the window lives in `src/window.ts` and is loaded on demand.

**Independent Test**: `bun test tests/main.test.ts -t "loads only"`

- [X] T009 [US2] Write a test in `tests/main.test.ts` that starts corgi-voice through a symlink to `src/main.ts`, as the command on PATH does: `--status` returns 3 and `--setup --corgi <missing>` finds the setup module (US2 scenario 4). Use the temporary folders and the sparse model and filter files of T010, so it neither reaches the user's running corgi-voice nor the network. It passes before the change too: it guards what must not break
- [X] T010 [US2] Add `tests/fixtures/loaded.ts` (imports `main` from `src/main.ts`, runs it with its arguments and `terminal: true`, then writes the corgi-voice files in `Object.keys(require.cache)`, relative to the repository and without the fixture itself, as a JSON list to the file named by `CV_TEST_LOADED`) and tests in `tests/main.test.ts` whose names contain "loads only": each light command in contracts/light-commands.md, run in a process of its own with a temporary `HOME`, `XDG_RUNTIME_DIR`, `XDG_STATE_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME` and `CORGI_TRICKS_DIR` (control commands against a stub server, `--watch` ended by closing it, `--trick` with an empty input), loads only the allowed files and at least `src/main.ts`; `--setup` loads neither `src/window.ts` nor `src/ui/ui.ts`, with sparse files of the pinned sizes for the model and the filter put into the temporary cache first, as `loading()` in `tests/main.test.ts` does, because setup downloads what is missing even without a `corgi`: no test may reach the network; a start with a terminal and a missing `corgi` does load `src/window.ts`, so the check can fail
- [X] T011 [US2] Create `src/window.ts` with a file header and move into it from `src/main.ts`, without editing the moved text beyond imports and exports: `message()` (without the cases `Usage`, `NoWorkingFolder`, `TerminalRequired`), `corgiCommand`, `ownPaneFrom`, `Held`, `ending`, `voice`, `muteWhileRecording`, `quitter`, `lateMessage`, and the part of `main()` after the terminal check as `open(given: Flags): Promise<number>`, which returns 0 or 1; `Flags` comes from `src/main.ts` as a type-only import
- [X] T012 [US2] In `src/main.ts` keep `version`, `usage`, `flags`, `control`, `installTrick`, `workingFolder` and `main`; export `Flags`; import `src/voice/settings.ts` as a type only; print its own three messages with the same texts and exit codes, from an exported constant `start_messages` keyed by `Usage`, `NoWorkingFolder` and `TerminalRequired`; load `./voice/setup` for `--setup` and `./window` after the terminal check through one helper that prints `corgi-voice: cannot load <what>: <reason>`, only the first line of the reason, and returns 1 when the import fails; update the file header and say at the helper why nothing is loaded later (FR-008)
- [X] T013 [US2] Update the imports of the moved functions in `tests/main.test.ts`, `tests/control/server.test.ts` and `tests/voice/session.test.ts` to `src/window`; in "startup failures read as the CLI contract words them" take the terminal text from `start_messages`, expected texts unchanged; no other assertion changes. Correct the comments that say "as main.ts wires" in `src/voice/tuning.ts`, `tests/ui/ui.test.ts`, `tests/control/server.test.ts` and `tests/voice/session.test.ts`
- [X] T014 [US2] In `tests/contract.test.ts` add a test that a dynamic `import(` appears under `src/` only in `src/main.ts`, for `./voice/setup` and `./window`; and in `tests/main.test.ts` a test that a window that cannot be loaded prints one line, returns 1, and leaves no lock, no settings and no migrated files (a copy of `src/`, `package.json` and the fixture in a temporary folder with a broken `src/window.ts` whose error message has several lines; old settings are planted as the FR-010 test in `tests/main.test.ts` does, and the lock, the settings file and the taken-over files are checked by name)
- [X] T015 [US2] Run `bun run check` and the full suite, check with `git diff --color-moved` that the moved code is unchanged, then commit as `refactor(main): load the window on demand`

**Checkpoint**: stories 1 and 2 work on their own.

## Phase 5: User Story 3 - Both line readers have a limit (P3)

**Goal**: one line splitter with a limit for the control client and the trick.

**Independent Test**: `bun test tests/util/lines.test.ts tests/control/client.test.ts tests/trick/trick.test.ts`

- [X] T016 [P] [US3] Write `tests/util/lines.test.ts`, then `src/util/lines.ts` with `class LineSplitter` as in plan.md: lines split across chunks, several lines in one chunk, empty lines, a multi-byte character split across chunks, exactly `max` bytes taken and `max + 1` reported as one `null`, the `null` before the newline arrives, a chunk with an over-long line and complete lines after it, `end()` with and without a rest and after an over-long rest, `held` never above `max` with an endless line (SC-005), and a chunk whose buffer is overwritten after `push` does not change a line
- [X] T017 [US3] Use it in `src/control/client.ts` (limit `max_answer`, `null` ends the conversation as `no_answer`, nothing is read after it settled) and in `lines(stream, onLong?)` in `src/trick/trick.ts` (limit `max_event`, 1 MiB; `onLong` for the first over-long line only; the last line without a newline is still yielded), and pass an `onLong` from `src/main.ts` that writes `corgi-voice trick: skipped a line from Corgi over 1 MiB` to standard error; add tests: in `tests/control/client.test.ts` a complete line over 64 KiB and an unfinished one are both no answer, for `request` and `watch`; in `tests/trick/trick.test.ts` an over-long line is skipped, said once for two of them, and the lines after it work; in `tests/main.test.ts` `--trick` survives an over-long line before `ready`; run `bun run check` and the full suite; commit as `refactor(util): one capped line splitter for the control client and the trick`

## Phase 6: User Story 4 - Names and comments say what the code does (P3)

**Goal**: no misleading name at the broadcast, no open question at the paint timer.

**Independent Test**: `bun test tests/control/server.test.ts` with no change to its assertions

- [X] T018 [US4] Rename `current()` to `refresh()` in `src/control/server.ts` with a comment that a change goes to every watcher (the `current` field of the recorder keeps its name), and add the comment at `setInterval(paint, 50)` in `src/ui/ui.ts` that says why the window draws on a timer and that the session's `change` events are for the control channel (plan.md, Design 1); run `bun run check` and the full suite; commit as `refactor(control): call the broadcast refresh, explain the paint timer`

## Phase 7: Polish

- [X] T019 Record in `specs/005-code-health-cluster/quickstart.md` under Results the toggle benchmark before and after (three runs each of `bun scripts/bench-toggle.ts`, alternating between the main checkout at `c83b0bf`, read only, and this branch), and compare the best p50 (FR-018, SC-003)
- [X] T020 Remove the entries one-ui-update-model, single-delivery-bound, control-current-is-broadcast, trick-stdin-line-cap and slim-control-entry from `brainstorm/idea-inbox.md`, add row 05 (2026-12-22, code-health-cluster, `005-code-health-cluster`) and the new date to `brainstorm/00-overview.md` (FR-017), correct `README.md` where it lists how a delivery ends in the log (it lacks the text that was never sent) and any other statement the change made wrong, run every command of `quickstart.md` except step 6, and commit as `docs(005): benchmark results, inbox and overview`

## Dependencies

- T001 comes first.
- Stories 1 to 4 are independent of each other. They touch shared files (`src/main.ts` in stories 2 and 3, `tests/main.test.ts`, `tests/voice/session.test.ts`), so they run one after the other in the order above.
- Inside story 1: T002 and T003, then T004 to T007, then T008. Inside story 2: T009 and T010, then T011 to T014, then T015.
- T019 needs story 2, T020 needs all stories.

## Parallel Opportunities

T016 creates only new files and can be written while story 2 is in progress. Everything else shares files and is done in order.

## Implementation Strategy

Story 1 alone is worth shipping: it is the only one with an effect on the user. Each later story is one more commit that can be dropped without touching the others.
