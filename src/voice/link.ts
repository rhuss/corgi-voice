//! How the voice session reaches Corgi: the seam between the session and the
//! `corgi` CLI link (`src/corgi/link.ts`). Mute lives in corgi-voice alone,
//! so nothing here sends voice state anywhere.
import type { Why } from "../corgi/viewers";

/** Whether a viewer would take text, the label of the pane it would go to,
 * the machine that pane is on, and why there is none (when there is none):
 * `reason` in words for the window, `why` for the code to tell the cases
 * apart. Both are null while there is a target. */
export type Seen = {
  viewer: boolean;
  focus: string | null;
  machine: string | null;
  reason: string | null;
  why: Why | null;
  /** The machine whose error forms `reason`, if one does; left out, none. */
  source?: string | null;
};
/** Where a delivery went. */
export type Typed = { machine: string; pane: number; viewer: number };
export type LinkEvents = {
  viewer: (seen: Seen) => void;
};
/**
 * The session's link to Corgi. `watch()` starts it and resolves with the
 * first view of the target; every later change comes as a `viewer` event.
 * `type()` always settles within `deadline_ms` of the call: nobody else needs
 * to bound a delivery. It rejects with `Error("Timeout")` when the text was
 * sent and no answer came in time, so it may have been typed;
 * `Error("NotSent")` when its time ran out while it waited, so it was not
 * typed and never will be; `Error("NoViewer")` when there is no target, or
 * the link closed before the text was sent; `Error("VoicePane")` when the
 * target is the pane corgi-voice runs in; or `Error(reason)` with a short
 * reason from `reasonFor()`.
 */
export interface VoiceLink {
  watch(): Promise<Seen>;
  /** Speech that would be typed is being heard: the target must be fresh
   * by its delivery. Called for every frame of it. */
  attend?(): void;
  type(text: string): Promise<Typed>;
  on<K extends keyof LinkEvents>(event: K, fn: LinkEvents[K]): void;
  close(): void;
}
/** `viewer` listeners. */
export class Events {
  private listeners: LinkEvents["viewer"][] = [];
  on<K extends keyof LinkEvents>(_event: K, fn: LinkEvents[K]): void {
    this.listeners.push(fn);
  }
  emitViewer(state: Seen): void {
    for (const fn of this.listeners) fn(state);
  }
}
/** The delivery bound (FR-012), from the handover on, and the only one: at it
 * CorgiLink rejects the delivery, and kills its `pane send` or, when that has
 * not started, never sends it. Long enough for a busy Corgi to answer again. */
export const deadline_ms = 6000;
