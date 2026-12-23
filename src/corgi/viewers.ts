//! Viewer data as `corgi` reports it and the choice of target (FR-006):
//! pure functions, so the rules can be tested without Corgi.
import { spaced } from "../util/text";

export type MachineState = "ok" | "unreachable" | "not-understood";
export type Viewer = {
  id: number;
  /** The focused pane; null while the viewer does not show this machine. */
  pane: number | null;
  workspace: number | null;
  /** Grows with the viewer's input; per machine, never compared across machines. */
  active: number;
  /** The viewer's terminal window has OS focus. */
  watched: boolean;
};
export type PaneInfo = { id: number; label: string; exited: boolean; dormant: boolean };
export type Machine = {
  name: string;
  state: MachineState;
  /** Why the latest poll failed, when it did. */
  error: string | null;
  /** When the latest successful poll finished (ms); 0 before the first. */
  fetchedAt: number;
  /** Since when it misses calls it used to answer; null while it answers,
   * and once it failed for a definite reason. */
  lateSince: number | null;
  viewers: Viewer[];
  panes: Map<number, PaneInfo>;
};
export type Target = {
  machine: string;
  viewer: number;
  pane: number;
  /** The viewer's `active` in the poll that chose it. */
  active: number;
  label: string;
  /** The pane has exited or is hibernated: it takes no text. */
  gone: boolean;
};
/** Why there is no target, as the code tells the cases apart; `reason` is
 * the same in words, for the window and the history. "unreachable" covers
 * Corgi as a whole and the one machine a viewer shows. */
export type Why = "no_viewer" | "unreachable" | "not_understood";
/** `source` is the machine whose error forms the reason, if one does: the
 * window points a mismatched local `corgi` command out (FR-011). */
export type Resolution =
  | { target: Target; reason: null; why: null; source: null }
  | { target: null; reason: string; why: Why; source: string | null };
export type Parsed = { ok: true; viewers: Viewer[]; panes: Map<number, PaneInfo> } | { ok: false; reason: "not-understood" };

/** How old a machine's data may be and still choose a target at delivery
 * (FR-007). The window and dictation's gate allow more: the poller's own
 * bound, which covers its slower pace while nobody speaks. */
export const fresh_ms = 2000;
export const not_understood = "Corgi output not understood";
export const no_viewer = "no viewer attached";

const object = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** An id as Corgi gives them: a whole number, not negative. */
const id = (v: unknown): number | null => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);

/** The viewers and panes in a parsed `list --json` reply, in one machine's
 * entry of `list --all-machines --json`, or in a `viewer.list` reply, which
 * has no panes. Unknown fields are
 * ignored; a reply without a `viewers` array, or with a viewer lacking a
 * whole-number `id` or a numeric `active`, is not understood: dictation holds
 * off rather than guess which viewer the user works in. */
export function parseReply(data: unknown): Parsed {
  const reply = object(data);
  const viewers = reply && Array.isArray(reply.viewers) ? viewersOf(reply.viewers) : null;
  if (!reply || !viewers) return { ok: false, reason: "not-understood" };
  return { ok: true, viewers, panes: panesOf(object(reply.result)?.panes) };
}
/** The viewers of one machine's entry, as `parseReply` reads them, or null
 * when one lacks a required field. A pane that is not an id reads as none. */
export function viewersOf(list: unknown[]): Viewer[] | null {
  const viewers: Viewer[] = [];
  for (const item of list) {
    const v = object(item);
    const vid = id(v?.id),
      active = number(v?.active);
    if (!v || vid === null || active === null) return null;
    viewers.push({ id: vid, pane: id(v.pane), workspace: number(v.workspace), active, watched: v.watched === true });
  }
  return viewers;
}
/** The panes of `result.panes`, by id. */
export function panesOf(list: unknown): Map<number, PaneInfo> {
  const panes = new Map<number, PaneInfo>();
  if (!Array.isArray(list)) return panes;
  for (const item of list) {
    const p = object(item),
      pid = id(p?.id);
    if (!p || pid === null) continue;
    panes.set(pid, { id: pid, label: paneLabel(p), exited: p.exited === true, dormant: p.dormant === true });
  }
  return panes;
}
/** A pane's label: its `name`, else its agent (or command) and the last
 * segment of its `cwd`, else `pane <id>`. */
export function paneLabel(pane: Record<string, unknown>): string {
  if (typeof pane.name === "string" && pane.name.trim()) return spaced(pane.name.trim());
  // `agent` is an object in current Corgi (its `provider` names it), a name in older ones.
  const agent = object(pane.agent),
    who =
      (typeof pane.agent === "string" && pane.agent) ||
      (typeof agent?.provider === "string" && agent.provider) ||
      (typeof pane.command === "string" && pane.command) ||
      "";
  if (who) {
    const where = typeof pane.cwd === "string" ? (pane.cwd.split("/").filter(Boolean).at(-1) ?? "") : "";
    return spaced(where ? `${who} · ${where}` : who);
  }
  return `pane ${number(pane.id) ?? "?"}`;
}
/** Whether `m` may choose a target at `now`: its data is at most `freshMs`
 * old, or it has been late for no more than `graceMs`. */
export function isFresh(m: Machine, now: number, freshMs = fresh_ms, graceMs = 0): boolean {
  if (m.fetchedAt <= 0 || (m.state !== "ok" && m.lateSince === null)) return false;
  return now - m.fetchedAt <= freshMs || (graceMs > 0 && m.lateSince !== null && now - m.lateSince <= graceMs);
}
/** Each fresh machine's candidate: its viewer with a focused pane and the
 * highest `active` (ties: lower id). */
function candidate(m: Machine): Viewer | null {
  let best: Viewer | null = null;
  for (const v of m.viewers)
    if (v.pane !== null && (!best || v.active > best.active || (v.active === best.active && v.id < best.id))) best = v;
  return best;
}
/**
 * The target among `machines` (in Corgi's listing order) at `now` (FR-006):
 * one candidate per fresh machine (`isFresh`); then the only
 * watched one; then the machine of the `previous` successful delivery, then
 * `local`, then the first listed. `active` values of different machines are
 * never compared.
 */
export function resolve(
  machines: Machine[],
  previous: string | null,
  now: number,
  freshMs = fresh_ms,
  graceMs = 0,
): Resolution {
  const fresh = machines.filter(m => isFresh(m, now, freshMs, graceMs));
  const found: { m: Machine; v: Viewer }[] = [];
  for (const m of fresh) {
    const v = candidate(m);
    if (v) found.push({ m, v });
  }
  if (!found.length) return { target: null, ...whyNone(machines, fresh) };
  let pool = found;
  // Watched candidates win over the others; among several, or none, the tie-break goes on.
  if (pool.length > 1) {
    const watched = pool.filter(c => c.v.watched);
    if (watched.length) pool = watched;
  }
  const chosen =
    pool.length === 1
      ? pool[0]
      : (pool.find(c => c.m.name === previous) ?? pool.find(c => c.m.name === "local") ?? pool[0]);
  const { m, v } = chosen,
    pane = v.pane!,
    info = m.panes.get(pane);
  return {
    target: {
      machine: m.name,
      viewer: v.id,
      pane,
      active: v.active,
      label: info?.label ?? `pane ${pane}`,
      gone: !!info && (info.exited || info.dormant),
    },
    reason: null,
    why: null,
    source: null,
  };
}
/** Why there is no target: Corgi's output not understood; a machine that
 * stopped answering while a viewer seems to show it; no viewer; or Corgi
 * unreachable; and the machine whose error that is, if any. */
function whyNone(machines: Machine[], fresh: Machine[]): { reason: string; why: Why; source: string | null } {
  const misread = (m: Machine) => ({ reason: not_understood, why: "not_understood", source: m.name }) as const,
    local = machines.find(m => m.name === "local");
  if (local?.state === "not-understood") return misread(local);
  if (fresh.length) {
    // A viewer without a focused pane on any machine that answers shows
    // another machine: one that stopped answering, when there is one.
    const elsewhere = fresh.some(m => m.viewers.some(v => v.pane === null)),
      down = machines.filter(m => !fresh.includes(m) && m.state !== "not-understood"),
      // The one whose last answer had a focused viewer is the likeliest.
      likely = down.find(m => m.viewers.some(v => v.pane !== null)) ?? down[0];
    if (elsewhere && likely)
      return {
        reason: `${likely.name} unreachable: ${likely.error ?? "no answer in time"}`,
        why: "unreachable",
        source: likely.name,
      };
    return { reason: no_viewer, why: "no_viewer", source: null };
  }
  const misreading = machines.find(m => m.state === "not-understood");
  if (misreading) return misread(misreading);
  const failed = (local?.state === "unreachable" ? local : null) ?? machines.find(m => m.error);
  return {
    reason: `Corgi unreachable: ${failed?.error ?? "no answer in time"}`,
    why: "unreachable",
    source: failed?.name ?? null,
  };
}
