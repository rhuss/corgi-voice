# Data Model: Code-Health Cluster

## Delivery (in `CorgiLink`)

| Field | Meaning |
|-------|---------|
| `text` | what to type |
| `started` | when it was handed over; the logged `ms` counts from here |
| `phase` | `waiting`, `sent` or `over` |
| `abort` | ends its `pane send` |
| `timer` | its only bound, `deadline_ms` from `started` |
| `resolve`, `reject` | settle the promise `type()` returned |

### Transitions

| From | Event | To | Promise | Log |
|------|-------|----|---------|-----|
| (new) | `type()` | waiting | pending | |
| (new) | `type()` after `close()` | over | rejects `NoViewer` at once, no timer | `failed ms=0 error=NoViewer` |
| waiting | its turn, target fine | sent | pending | |
| waiting | its turn, no target, own pane, pane gone or closed | over | rejects with the reason, as before | `failed ... error=<reason>`, as before |
| waiting | its time runs out | over | rejects `NotSent` | `failed ms=... error=NotSent` |
| waiting | `close()` | over | rejects `NoViewer` | `failed ms=... error=NoViewer` |
| sent | process exits with 0 | over | resolves | `delivered` |
| sent | process exits with another code | over | rejects with the reason | `failed` |
| sent | its time runs out | over | rejects `Timeout` at once | `abandoned`, once the process is gone |
| sent | `close()` | over | rejects `Timeout` once the process is gone or at its bound, whichever is first | `abandoned`, once the process is gone |
| waiting or sent | its turn throws where nothing should | over | rejects with that error | `failed unexpectedly: ...`, as before |
| over | its turn comes | over | | |

Rules:

- A delivery is logged exactly once and its promise settles exactly once.
- Its timer is cleared whenever it becomes `over`.
- At most one delivery is `sent`. The next one's turn starts only after the process of the one before is gone.

## Utterance (in `VoiceSession`)

| `type()` ends with | Status without a recording | Status in a recording | Reason | `maybe_typed` |
|---|---|---|---|---|
| resolved | `delivered` | `delivered` | none | false |
| `Timeout` | `failed` | `recorded` | "no answer in time; may have been typed" | true |
| `NotSent` | `failed` | `recorded` | "not sent in time" | false |
| any other error | `failed` | `recorded` | as before | false |

## Line splitter (`src/util/lines.ts`)

| State | Meaning |
|-------|---------|
| pieces, `held` | copies of the bytes of the line in progress, at most `max` |
| skipping | the line in progress is over `max` and was reported; bytes are dropped up to the next newline |

A line of exactly `max` bytes is taken; `max + 1` is not.
