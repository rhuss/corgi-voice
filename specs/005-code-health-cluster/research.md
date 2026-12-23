# Research: Code-Health Cluster

## Where the delivery timer starts

- **Decision**: at `type()`, in the link.
- **Rationale**: a delivery waiting behind a process that does not exit has no timer today except the session's net, which gives up without telling the link. The link then types the text when its turn comes. One owner that knows the phase of each delivery can end a waiting one and skip its turn.
- **Alternatives**: a timer from the turn's start alone (a waiting delivery never ends when the process before it hangs); a second timer for the wait for a dead process (again two timers).

## How a process that does not exit is tested

- **Decision**: a `run` option on `CorgiLinkOptions`, default `subprocess.run`.
- **Rationale**: SIGKILL ends every process a test can start. The option follows `poller`, which exists for tests as well.
- **Alternatives**: a mocked module (`mock.module` in Bun leaks into other test files); a fake `subprocess` with a longer kill grace (tests a different thing).

## How the loaded modules are listed

- **Decision**: `Object.keys(require.cache)` in a process of its own, after `main()` returned.
- **Rationale**: checked with Bun 1.4.5: the list holds ES modules, including `package.json`. It shows what really ran, also through indirect imports.
- **Alternatives**: a static walk over `import` lines (has to tell type imports apart by itself); timing (depends on the machine, excluded by FR-010).

## Lazy window: one file or many imports

- **Decision**: one dynamic import of `src/window.ts`, and one of `src/voice/setup.ts` for `--setup`.
- **Rationale**: everything the window needs is a static import of `window.ts`, so it is loaded before `open()` runs, and nothing is loaded later from a checkout that may have changed.
- **Alternatives**: dynamic imports inside `voice()` (more than a dozen, some during the run).

## Measurements before the change

Apple Silicon Mac, Bun 1.4.5, 40 starts each, 2026-12-22:

| Start | p50 | p95 | Memory after load |
|-------|-----|-----|-------------------|
| bare Bun | 5.1 ms | 6.5 ms | 4.1 MB |
| modules of a light command | 7.9 ms | 9.7 ms | 6.7 MB |
| all of `main.ts` | 15.0 ms | 17.2 ms | 13.2 MB |

`bun run bench:toggle`: p50 22 ms, p95 25 and 28 ms in two runs.

## Limits of the line readers

- **Decision**: 64 KiB for the control client (as now), 1 MiB for the trick, both in bytes.
- **Rationale**: an answer is a few hundred bytes. A Corgi event is small too, but `ready` carries the trick's config and stored values, so the limit leaves room. Skipping an over-long line keeps the trick alive, as spec 004 asks.
- **Alternatives**: ending the trick on an over-long line (contradicts 004 FR-006 and FR-007).
