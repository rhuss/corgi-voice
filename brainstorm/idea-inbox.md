# Idea Inbox

Ideas captured from code reviews for future brainstorming.

### delivery-queue-wedge

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 001-corgi-voice-extraction
- **Summary**: A delivery queue chained without a rejection handler would stop every later delivery after one unexpected exception.

> No current path throws there, but a future change could silently stop dictation.

### whisper-server-no-auth

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 001-corgi-voice-extraction
- **Summary**: whisper-server listens on 127.0.0.1 without authentication; a fixed port removes the only protection.

> Inherited from the source design; document it or move to a socket or key when whisper-server supports one.

### kill-subprocess-group

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 001-corgi-voice-extraction
- **Summary**: Timed-out helper calls signal only the direct child, not grandchildren such as ssh.

> If corgi does not take its ssh child down on SIGTERM, abandoned polls could pile up for unreachable machines.

### os-level-instance-lock

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 001-corgi-voice-extraction
- **Summary**: The path-based single-instance lock keeps a narrow window when a reaper dies mid-reap; flock would close it but bun:ffi is banned.

> Decide whether a native lock primitive is worth relaxing the no-FFI rule.

### lock-reaper-windows

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 001-corgi-voice-extraction
- **Summary**: Each path-based reaper design (rename aside, reaper turn) leaves a narrow multi-process race.

> Track alongside os-level-instance-lock; any path protocol needs an OS primitive to be airtight.

### recording-stop-waits-on-noise

- **Source**: walkthrough
- **Date**: 2026-11-20
- **Reference**: 001-corgi-voice-extraction (RUNBOOK step 8)
- **Summary**: Stopping a recording waited the full 10 s (`waited_ms=10001 late=0`) because background noise above the recording threshold kept the segmenter in speech; speech still going at stop does not belong to the recording (005 FR-004a), so stop should not wait for it.

> Bug. Reproduce with noise above threshold 20 at the moment `R` is pressed.

### prompt-folder-tab-completion

- **Source**: walkthrough (user request)
- **Date**: 2026-11-20
- **Reference**: 001-corgi-voice-extraction FR-021
- **Summary**: The recording file prompt lost Corgi's folder browser; the user wants Tab completion of folder names in the name field instead of a browser.

> Small feature in src/ui/prompt.ts.

### setup-checks-corgi-reaches-runtime

- **Source**: walkthrough
- **Date**: 2026-11-20
- **Reference**: 001-corgi-voice-extraction FR-003, FR-004 (RUNBOOK steps 3 and 5)
- **Summary**: `--setup` reported `[ok] corgi` for an old release that could not talk to the running Corgi (`JSON Parse error: Unexpected identifier "HTTP"`); setup should try `list --json` and warn, and the window's error should hint that the `corgi` command may not match the running Corgi (set `corgi` in voice.json).

> Two small changes: a reachability check in setup, a hint for protocol-looking errors.

### reach-classify-first-line

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 002-walkthrough-fixes
- **Summary**: Setup's probe classifies all of corgi's standard error while FR-008 says the first line, so setup and the window can disagree on one failure.

> Either update the FR-008 wording (all of the text is more robust for Bun errors) or classify the first line only.

### tab-cycle-accept-descend

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 002-walkthrough-fixes
- **Summary**: While Tab cycles through matches there is no way to accept one and go a level deeper; another key has to end cycling first.

> Matches FR-005; zsh menu users may expect `/` to accept the match.

### completion-lexical-containment

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 002-walkthrough-fixes
- **Summary**: Completion and resolve keep names inside the transcript folder as written, not on disk: a link inside it to a folder outside is offered and accepted.

> As the spec asks; compare real paths if a guarantee on disk is ever wanted.

### bidi-characters-on-screen

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 002-walkthrough-fixes
- **Summary**: `spaced()` keeps bidi and format characters, and folder completion is a new way for them to reach the screen.

> No escape injection, but a name can look like another; extend `controls` if spoofing matters.

### probe-kill-process-group

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 002-walkthrough-fixes
- **Summary**: A timed-out subprocess is killed, but not its process group, so a `corgi` wrapper script that does not `exec` leaves the real process running.

> Spawn detached and kill the group if it ever matters.

### fr011-end-to-end-test

- **Source**: deep-review
- **Date**: 2026-11-20
- **Reference**: 002-walkthrough-fixes
- **Summary**: No single test drives a mismatch reply from the fake corgi through poller, link, session and window to the hinted status line.

> Each layer is tested on its own; one end-to-end test would pin the walkthrough scenario.

### tmp-fallback-squatting

- **Source**: deep-review
- **Date**: 2026-11-21
- **Reference**: 003-control-channel
- **Summary**: On a shared /tmp another user can create `corgi-voice-<uid>` first; the checks refuse it, which denies the control channel.

> Fails closed and is safe; a README note or a less predictable name derived the same way by server and client would help.

### install-from-worktree-path

- **Source**: deep-review
- **Date**: 2026-11-22
- **Reference**: 004-sidebar-voice-icon
- **Summary**: `--install-trick` pins the realpath of the `main.ts` it ran from, so an install from a temporary checkout or worktree breaks once that folder is removed.

> Printing the written command after the install, or warning on a `/worktrees/` path, would make the pinned path visible.

### bun-reads-current-folder

- **Source**: deep-review
- **Date**: 2026-12-22
- **Reference**: 005-code-health-cluster
- **Summary**: The `#!/usr/bin/env bun` start lets Bun read `bunfig.toml` and `.env` from the folder corgi-voice is started in: a `preload` there runs before corgi-voice, and `.env` can set `CORGI_APP_EXE`.

> Started inside an untrusted clone, it runs that clone's code. Shown with a planted `bunfig.toml`; `env -S bun --no-env-file --config=/dev/null` stopped it, and the trick's manifest command would need the same flags.

### quit-outruns-sigkill

- **Source**: deep-review
- **Date**: 2026-12-22
- **Reference**: 005-code-health-cluster
- **Summary**: On quit nothing waits for the `pane send` in flight: corgi-voice can end before the SIGKILL that follows its SIGTERM after 200 ms, and before that delivery is logged.

> A `corgi` that ignores SIGTERM then still types the text after the window is gone. A wait of at most 300 ms in the cleanup, next to whisper-server's, would close it.

### list-poll-timeouts

- **Source**: walkthrough
- **Date**: 2026-12-23
- **Reference**: 005-code-health-cluster (RUNBOOK step 1)
- **Summary**: `corgi list --json` returns 1.6 MB, and on a busy machine it takes longer than the poller's 1.5 s bound; the window then loses its target, and what is said meanwhile is discarded or fails.

> Older than 005, which does not change the polling. On 2026-12-22 one window lost the local Corgi 22 times between 21:57 and 23:41; a call took up to 1.0 s when timed by hand. 1.35 MB of the reply is `conversations`, which the poller does not need. Options: a smaller query, if Corgi offers or takes one, or a longer bound, which has to stay below the 2 s freshness of 001 FR-007 or change it.
