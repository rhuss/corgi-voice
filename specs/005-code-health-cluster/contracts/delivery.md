# Contract: `VoiceLink.type()`

`type(text)` hands one text to the link. The returned promise always settles within `deadline_ms` (2 s) of the call. Only the link bounds a delivery; the session adds no timer.

| Outcome | Meaning |
|---------|---------|
| resolves `{ machine, pane, viewer }` | typed there |
| rejects `Error("Timeout")` | sent, no answer in time; it may have been typed |
| rejects `Error("NotSent")` | its time ran out while it waited; it was not typed and never will be |
| rejects `Error("NoViewer")` | no target, or the link closed before it was sent |
| rejects `Error("VoicePane")` | the target is the pane corgi-voice runs in |
| rejects `Error(<reason>)` | `corgi` failed; the reason in short words |

Deliveries run one at a time in the order they were handed over. The process of an abandoned delivery is gone before the next one is sent.

`close()` ends the waiting deliveries at once and kills the process of the one that was sent. `type()` after `close()` rejects at once with `NoViewer`.
