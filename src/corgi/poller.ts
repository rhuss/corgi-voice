//! Viewer data per machine (FR-007): one loop per machine asks `corgi` who
//! looks at what, each call bounded at 1.5 s, so a slow machine never holds
//! up another. The first answer is `list --json`, with every pane's label;
//! that is megabytes in a big Corgi, so from then on the loop asks for the
//! viewers alone (`rpc` with `viewer.list`), and the full list comes beside
//! it, every 30 s or when a pane is new. A corgi that does not know
//! `viewer.list` keeps being asked for the full list. Each machine is asked
//! every 5 s while nobody speaks; speech (`attend()`) asks every machine at
//! once and then every second, until 30 s after the last speech. A delivery
//! takes data under 2 s old; the window and dictation's gate take data as old
//! as the idle pace leaves it. A machine that misses a call is asked again
//! at the faster pace and keeps its target for 6 s from the first miss: a
//! busy Corgi is not a missing one. The machines come from `corgi machine list`, asked
//! on start and every 30 s. Without it, only the local machine gets a loop
//! and `list --all-machines --json` fills in the others at the same pace,
//! bounded like any viewer fetch (it waits for every machine, so one slow
//! machine leaves the others without data meanwhile). A change in the
//! resolved target, its label or the reason there is none is announced.
//! Each distinct failure, of a machine or of `machine list`, is logged once,
//! and its recovery once.
import * as subprocess from "../util/subprocess";
import { Failure } from "../util/failure";
import { controls } from "../util/text";
import { firstLine, isMiss, jsonFrom, notFound, refusal, refused, unanswered } from "./errors";
import { parseReply, resolve, not_understood, type Machine, type Resolution, type Viewer } from "./viewers";

export type PollerOptions = {
  cmd: string;
  /** How often each machine is asked while attending, and while not, in ms. */
  intervalMs?: number;
  idleMs?: number;
  /** How long attending lasts after the last `attend()`, in ms. */
  attendMs?: number;
  /** How long one call for viewers may take, in ms. */
  boundMs?: number;
  /** How long a machine that misses calls keeps its target, in ms. */
  graceMs?: number;
  /** How often the panes are listed again, in ms. */
  panesMs?: number;
  /** How often the machine list is asked again, in ms. */
  machineListMs?: number;
  /** How often `list --all-machines` runs when there is no machine list, in ms. */
  fallbackMs?: number;
  now?: () => number;
  log?: (line: string) => void;
};
type Loop = {
  machine: Machine;
  abort: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  stopped: boolean;
  /** A call for viewers is in flight. */
  busy: boolean;
  /** Until when that call is `list --json` instead of `viewer.list`:
   * Infinity before the first answer and after a definite failure, 30 s on
   * when this corgi does not know `viewer.list`, 0 else. */
  fullUntil: number;
  /** The panes are being listed beside the loop. */
  listing: boolean;
  /** When the panes were last asked for. */
  listedAt: number;
  /** The focused panes that were missing then, joined. */
  missing: string;
};

export const interval_ms = 1000,
  idle_ms = 5000,
  attend_ms = 30_000,
  bound_ms = 1500,
  machine_list_ms = 30_000,
  /** `list --all-machines` as a fallback: as often as the per-machine loops,
   * so its data stays fresh (FR-007), and bounded below 2 s like them. */
  fallback_ms = interval_ms,
  /** The bound of `machine list`. */
  slow_bound_ms = 3000,
  /** What timers may run late by, on top of an idle interval and a call's bound. */
  slack_ms = 500,
  /** How long a machine that misses calls keeps its last target, from the first miss on. */
  grace_ms = 6000,
  /** How old a machine's panes (their labels, and whether they take text) may get. */
  panes_ms = 30_000;

/** The `rpc` request for a machine's viewers alone. */
const viewer_list = '{"op":"viewer.list"}';

/** A machine before its first answer. */
export function blank(name: string): Machine {
  return { name, state: "unreachable", error: "no answer yet", fetchedAt: 0, lateSince: null, viewers: [], panes: new Map() };
}
/** The argv for `cmd` on `machine`: `--machine` is left out for the local one. */
export function on(cmd: string, machine: string, ...args: string[]): string[] {
  return machine === "local" ? [cmd, ...args] : [cmd, "--machine", machine, ...args];
}
/** Whether `name` can go after `--machine` as a value: never an option, no spaces or controls. */
export function machineName(name: unknown): name is string {
  return typeof name === "string" && machine_name.test(name);
}
const machine_name = new RegExp(`^[^\\s${controls}-][^\\s${controls}]*$`);
/** The machine names in a `machine list` reply, or null when it is not one. */
export function machineNames(text: string): string[] | null {
  const reply = jsonFrom(text) as { machines?: unknown } | null;
  if (!reply || !Array.isArray(reply.machines)) return null;
  const names: string[] = [];
  for (const m of reply.machines) {
    const name = m && typeof m === "object" ? (m as { name?: unknown }).name : null;
    if (machineName(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

export class Poller {
  private list: Machine[] = [];
  /** The machine of the last successful delivery, for the tie-break. */
  private previous: string | null = null;
  /** What `machine list` last failed with, so each failure is logged once. */
  private listing_failure = new Failure();
  private loops = new Map<string, Loop>();
  private listeners: ((r: Resolution) => void)[] = [];
  private shown: string | null = null;
  private tick?: ReturnType<typeof setInterval>;
  private listing?: ReturnType<typeof setInterval>;
  /** Whether `list --all-machines` stands in for a machine list, its next call, and whether one is in flight. */
  private falling = false;
  private fallback?: ReturnType<typeof setTimeout>;
  private fetching = false;
  /** Attending, the faster pace, lasts until this time. */
  private until = 0;
  /** Kills the `machine list` and `--all-machines` calls in flight on stop. */
  private abort = new AbortController();
  /** The order `machine list` gave, or null while there is none. */
  private order: string[] | null = null;
  private stopped = false;
  /** Those waiting in `answer()` for the next call to be over. */
  private waiting: (() => void)[] = [];
  private readonly cmd: string;
  private readonly intervalMs: number;
  private readonly idleMs: number;
  private readonly attendMs: number;
  private readonly boundMs: number;
  private readonly graceMs: number;
  private readonly panesMs: number;
  private readonly machineListMs: number;
  private readonly fallbackMs: number;
  readonly now: () => number;
  private readonly log: (line: string) => void;
  constructor(opts: PollerOptions) {
    this.cmd = opts.cmd;
    this.intervalMs = opts.intervalMs ?? interval_ms;
    this.idleMs = opts.idleMs ?? idle_ms;
    this.attendMs = opts.attendMs ?? attend_ms;
    this.boundMs = opts.boundMs ?? bound_ms;
    this.graceMs = opts.graceMs ?? grace_ms;
    this.panesMs = opts.panesMs ?? panes_ms;
    this.machineListMs = opts.machineListMs ?? machine_list_ms;
    this.fallbackMs = opts.fallbackMs ?? fallback_ms;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }
  /** Starts polling; resolves once the local machine answered (or failed)
   * the first time. The machine list is asked meanwhile, never waited for. */
  async start(): Promise<void> {
    const first = this.add("local");
    void this.refresh();
    this.listing = setInterval(() => void this.refresh(), this.machineListMs);
    // Data ages even when no answer comes: staleness is checked every interval.
    this.tick = setInterval(() => this.evaluate(), this.intervalMs);
    await first;
  }
  on(_event: "change", fn: (r: Resolution) => void): void {
    this.listeners.push(fn);
  }
  /** The machines in Corgi's listing order. */
  get machines(): readonly Machine[] {
    return this.list;
  }
  /** The target now, from the newest data of every machine at most
   * `freshMs` old, as a delivery asks with `fresh_ms`. Without it, the
   * window's view: data as old as the idle pace leaves it, and that of a
   * late machine during its grace. */
  resolve(freshMs?: number): Resolution {
    return freshMs === undefined
      ? resolve(this.list, this.previous, this.now(), this.idleMs + this.boundMs + slack_ms, this.graceMs)
      : resolve(this.list, this.previous, this.now(), freshMs);
  }
  /** Asks `machine` now, unless a call is in flight or, for a late machine,
   * due within an interval; resolves once the next call of any machine is over. */
  answer(machine: string): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const over = new Promise<void>(resolve => this.waiting.push(resolve)),
      loop = this.loops.get(machine);
    if (loop) {
      if (!this.late(loop.machine)) this.hurry(loop);
    } else this.hurryFallback();
    return over;
  }
  /** A call is over: whoever waits in `answer()` looks again. */
  private settled(): void {
    for (const resolve of this.waiting.splice(0)) resolve();
  }
  /** Whether `m` misses calls and still has its grace. */
  private late(m: Machine): boolean {
    return m.lateSince !== null && this.now() - m.lateSince <= this.graceMs;
  }
  /** Speech is being heard: when the pace was idle, every machine is asked
   * at once; then every interval until `attendMs` after the last call. */
  attend(): void {
    if (this.stopped) return;
    const idle = !this.attending();
    this.until = this.now() + this.attendMs;
    if (idle) this.wake();
  }
  private attending(): boolean {
    return this.now() < this.until;
  }
  /** How long `m`'s loop waits from the start of one call to the next. */
  private pace(m: Machine): number {
    return this.attending() || this.late(m) ? this.intervalMs : this.idleMs;
  }
  /** Asks every machine now that is not being asked already. */
  private wake(): void {
    for (const loop of this.loops.values()) this.hurry(loop);
    this.hurryFallback();
  }
  private hurry(loop: Loop): void {
    if (loop.busy || loop.stopped) return;
    clearTimeout(loop.timer);
    void this.run(loop);
  }
  private hurryFallback(): void {
    if (!this.falling || this.fetching) return;
    clearTimeout(this.fallback);
    void this.fallBack();
  }
  /** A delivery to `machine` succeeded: it wins the next tie between machines. */
  delivered(machine: string): void {
    this.previous = machine;
  }
  /** Stops every loop and kills the calls in flight. */
  stop(): void {
    this.stopped = true;
    clearInterval(this.tick);
    clearInterval(this.listing);
    clearTimeout(this.fallback);
    this.abort.abort();
    for (const name of [...this.loops.keys()]) this.drop(name);
    this.settled();
  }
  /** Asks `machine list` and gives each listed machine a loop, dropping the
   * machines no longer listed. Without an answer, falls back to `--all-machines`. */
  private async refresh(): Promise<void> {
    let names: string[] | null = null,
      why: string | null = null;
    try {
      const out = await subprocess.run([this.cmd, "machine", "list"], {
        timeoutMs: slow_bound_ms,
        signal: this.abort.signal,
      });
      if (out.timedOut) why = unanswered;
      else if (out.code !== 0) why = firstLine(out.stderr, out.code);
      else if (!(names = machineNames(out.stdout))) why = not_understood;
    } catch (error) {
      why = unstarted(this.cmd, error);
    }
    if (this.stopped) return;
    if (why !== null) {
      if (this.listing_failure.changed(why)) this.log(`corgi: machine list: ${why}`);
    } else if (this.listing_failure.clear()) this.log("corgi: machine list: answering");
    if (!names) {
      // The machines known so far keep their loops until a list says otherwise.
      if (this.order === null && !this.falling) {
        this.falling = true;
        void this.fallBack();
      }
      return;
    }
    if (this.falling) {
      this.falling = false;
      clearTimeout(this.fallback);
      // Machines the fallback filled in get loops of their own now.
      this.list = this.list.filter(m => this.loops.has(m.name));
    }
    if (this.order === null || this.order.join("\n") !== names.join("\n")) this.log(`corgi: machines ${names.join(", ")}`);
    this.order = names;
    for (const name of names) void this.add(name);
    for (const name of [...this.loops.keys()]) if (name !== "local" && !names.includes(name)) this.drop(name);
    this.sort();
    this.evaluate();
  }
  /** Keeps `machines` in the listing's order; local, when unlisted, first. */
  private sort(): void {
    const order = this.order ?? [];
    this.list.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  }
  /** `list --all-machines --json`: every machine but the local one, which has
   * its own loop. Its exit code counts for nothing when its JSON parses. */
  private async fallBack(): Promise<void> {
    const started = this.now();
    let out: subprocess.Result;
    this.fetching = true;
    try {
      out = await subprocess.run([this.cmd, "list", "--all-machines", "--json"], {
        timeoutMs: this.boundMs,
        signal: this.abort.signal,
      });
    } catch {
      this.fetching = false;
      return this.again(started);
    }
    this.fetching = false;
    if (this.stopped || !this.falling) return;
    this.again(started);
    const reply = jsonFrom(out.stdout) as { machines?: unknown } | null;
    if (!reply || !Array.isArray(reply.machines)) return;
    const listed = new Set<string>(["local"]);
    for (const entry of reply.machines) {
      const e = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null,
        name = machineName(e?.machine) ? e.machine : null;
      if (!e || !name || name === "local") continue;
      listed.add(name);
      let m = this.list.find(x => x.name === name);
      if (!m) this.list.push((m = blank(name)));
      if (e.ok === false) this.fail(m, typeof e.err === "string" ? e.err : "unreachable");
      else this.take(m, e);
    }
    this.list = this.list.filter(m => listed.has(m.name));
    this.evaluate();
    this.settled();
  }
  /** The next `--all-machines` call, an interval after the last one started:
   * `fallbackMs` while attending, else no sooner than the idle pace. */
  private again(started: number): void {
    if (this.stopped || !this.falling) return;
    const pace = this.attending() ? this.fallbackMs : Math.max(this.fallbackMs, this.idleMs);
    this.fallback = setTimeout(() => void this.fallBack(), Math.max(0, pace - (this.now() - started)));
  }
  /** Starts a loop for `name`; resolves after its first poll. */
  private add(name: string): Promise<void> {
    if (this.loops.has(name) || this.stopped) return Promise.resolve();
    const machine = this.list.find(m => m.name === name) ?? blank(name),
      loop: Loop = {
        machine,
        abort: new AbortController(),
        stopped: false,
        busy: false,
        fullUntil: Infinity,
        listing: false,
        listedAt: 0,
        missing: "",
      };
    if (!this.list.includes(machine)) this.list.push(machine);
    this.loops.set(name, loop);
    return this.run(loop);
  }
  /** Stops polling `name`, killing a call in flight, and forgets its data. */
  private drop(name: string): void {
    const loop = this.loops.get(name);
    if (!loop) return;
    loop.stopped = true;
    loop.abort.abort();
    clearTimeout(loop.timer);
    this.loops.delete(name);
    this.list = this.list.filter(m => m !== loop.machine);
    if (!this.stopped) this.log(`corgi: ${name} no longer listed`);
  }
  private async run(loop: Loop): Promise<void> {
    const started = this.now();
    loop.busy = true;
    await this.poll(loop);
    loop.busy = false;
    if (loop.stopped) return;
    const wait = Math.max(0, this.pace(loop.machine) - (this.now() - started));
    loop.timer = setTimeout(() => void this.run(loop), wait);
    this.evaluate();
    this.settled();
  }
  /** Runs one listing for the loop's machine: its JSON, or why there is none. */
  private async ask(loop: Loop, timeoutMs: number, ...args: string[]): Promise<{ reply: unknown } | { why: string }> {
    let out: subprocess.Result;
    try {
      out = await subprocess.run(on(this.cmd, loop.machine.name, ...args), { timeoutMs, signal: loop.abort.signal });
    } catch (error) {
      return { why: unstarted(this.cmd, error) };
    }
    if (out.timedOut) return { why: unanswered };
    if (out.code !== 0) return { why: refusal(out.stdout, out.stderr) ?? firstLine(out.stderr, out.code) };
    return { reply: jsonFrom(out.stdout) };
  }
  /** One call for the viewers of the loop's machine: the small one, or the
   * full list while `fullUntil` says so. When the small one fails for
   * anything but time, the full list decides what that means. */
  private async poll(loop: Loop): Promise<void> {
    const m = loop.machine,
      small = this.now() >= loop.fullUntil;
    if (small) {
      const got = await this.ask(loop, this.boundMs, "rpc", viewer_list);
      if (loop.stopped) return;
      if ("why" in got && isMiss(got.why)) return this.fail(m, got.why);
      const parsed = "reply" in got ? parseReply(got.reply) : null;
      if (parsed?.ok) {
        this.answered(m, parsed.viewers);
        void this.listPanes(loop);
        return;
      }
    }
    const asked = this.now(),
      got = await this.ask(loop, this.boundMs, "list", "--json");
    if (loop.stopped) return;
    if ("why" in got) this.fail(m, got.why);
    else this.take(m, got.reply);
    if (m.state === "ok") {
      loop.listedAt = asked;
      loop.missing = "";
      if (small) loop.fullUntil = this.now() + this.panesMs;
      else if (loop.fullUntil === Infinity) loop.fullUntil = 0;
    } else if (!isMiss(m.error ?? "")) loop.fullUntil = Infinity;
    else if (loop.fullUntil === Infinity) loop.fullUntil = 0;
  }
  /** Lists the panes beside the loop, which goes on meanwhile, when it is
   * time: a focused pane is new or takes no text (it may again by now), or
   * the list is old. A pane that stays missing is looked up at the idle
   * pace. Only the panes are taken: the viewers are newer in the loop. */
  private async listPanes(loop: Loop): Promise<void> {
    const m = loop.machine,
      now = this.now(),
      focused = m.viewers.flatMap(v => (v.pane === null ? [] : [v.pane])),
      missing = focused.filter(id => !m.panes.has(id)).join(),
      gone = focused.some(id => m.panes.get(id)?.exited || m.panes.get(id)?.dormant),
      age = now - loop.listedAt;
    if (loop.listing || !(gone || (missing && missing !== loop.missing) || age >= (missing ? this.idleMs : this.panesMs)))
      return;
    loop.listing = true;
    loop.listedAt = now;
    loop.missing = missing;
    const got = await this.ask(loop, slow_bound_ms, "list", "--json");
    loop.listing = false;
    if (loop.stopped || "why" in got) return;
    const parsed = parseReply(got.reply);
    if (!parsed.ok) return;
    m.panes = parsed.panes;
    this.evaluate();
  }
  /** A machine's `list --json` reply, parsed (from its own call or `--all-machines`). */
  private take(m: Machine, reply: unknown): void {
    const parsed = parseReply(reply);
    if (!parsed.ok) {
      const why = refused(reply);
      if (why) return this.fail(m, why);
      if (m.state !== "not-understood") this.log(`corgi: ${m.name}: ${not_understood}`);
      m.state = "not-understood";
      m.error = not_understood;
      m.lateSince = null;
      return;
    }
    m.panes = parsed.panes;
    this.answered(m, parsed.viewers);
  }
  /** `m` answered with its viewers. */
  private answered(m: Machine, viewers: Viewer[]): void {
    if (m.state !== "ok") this.log(`corgi: ${m.name}: answering`);
    m.state = "ok";
    m.error = null;
    m.lateSince = null;
    m.fetchedAt = this.now();
    m.viewers = viewers;
  }
  /** A call for `m` failed. A miss right after an answer makes it late; more
   * misses leave it so, and anything definite ends that. */
  private fail(m: Machine, why: string): void {
    if (m.error !== why) this.log(`corgi: ${m.name}: ${why}`);
    if (!isMiss(why)) m.lateSince = null;
    else if (m.state === "ok") m.lateSince = this.now();
    m.state = "unreachable";
    m.error = why;
  }
  /** Announces the target when it, its label, the reason or the machine the
   * reason comes from changed: the same reason from another machine changes
   * whether the window points to voice.json (FR-011). */
  private evaluate(): void {
    if (this.stopped) return;
    const r = this.resolve(),
      key = JSON.stringify(r.target ? [r.target.machine, r.target.pane, r.target.label] : [r.reason, r.source]);
    if (key === this.shown) return;
    this.shown = key;
    for (const fn of this.listeners) fn(r);
  }
}
/** Why `cmd` could not be run at all: not found, or what the spawn failed with. */
export function unstarted(cmd: string, error: unknown): string {
  const name = (error as Error)?.message;
  return name === "FileNotFound" || name === "AccessDenied" ? notFound(cmd) : String(name);
}
