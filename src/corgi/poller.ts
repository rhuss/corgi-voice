//! Viewer data per machine (FR-007): one loop per machine runs
//! `corgi [--machine NAME] list --json`, each call bounded at 1.5 s, so a
//! slow machine never holds up another. Each machine is asked every 5 s while
//! nobody speaks; speech (`attend()`) asks every machine at once and then
//! every second, until 30 s after the last speech. A delivery takes data
//! under 2 s old; the window and dictation's gate take data as old as the
//! idle pace leaves it. The machines come from `corgi machine list`, asked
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
import { firstLine, jsonFrom, notFound, refusal, refused } from "./errors";
import { parseReply, resolve, not_understood, type Machine, type Resolution } from "./viewers";

export type PollerOptions = {
  cmd: string;
  /** How often each machine is asked while attending, and while not, in ms. */
  intervalMs?: number;
  idleMs?: number;
  /** How long attending lasts after the last `attend()`, in ms. */
  attendMs?: number;
  /** How long one `list --json` may take, in ms. */
  boundMs?: number;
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
  /** A `list --json` is in flight. */
  busy: boolean;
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
  slack_ms = 500;

/** A machine before its first answer. */
export function blank(name: string): Machine {
  return { name, state: "unreachable", error: "no answer yet", fetchedAt: 0, viewers: [], panes: new Map() };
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
  private readonly cmd: string;
  private readonly intervalMs: number;
  private readonly idleMs: number;
  private readonly attendMs: number;
  private readonly boundMs: number;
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
   * `freshMs` old: by default as old as the idle pace leaves it, for the
   * window; a delivery asks for `fresh_ms`. */
  resolve(freshMs = this.idleMs + this.boundMs + slack_ms): Resolution {
    return resolve(this.list, this.previous, this.now(), freshMs);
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
  /** How long a loop waits from the start of one call to the next. */
  private pace(): number {
    return this.attending() ? this.intervalMs : this.idleMs;
  }
  /** Asks every machine now that is not being asked already. */
  private wake(): void {
    for (const loop of this.loops.values())
      if (!loop.busy && !loop.stopped) {
        clearTimeout(loop.timer);
        void this.run(loop);
      }
    if (this.falling && !this.fetching) {
      clearTimeout(this.fallback);
      void this.fallBack();
    }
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
      if (out.timedOut) why = "no answer in time";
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
      loop: Loop = { machine, abort: new AbortController(), stopped: false, busy: false };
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
    this.evaluate();
    const wait = Math.max(0, this.pace() - (this.now() - started));
    loop.timer = setTimeout(() => void this.run(loop), wait);
  }
  /** One `list --json` for the loop's machine. */
  private async poll(loop: Loop): Promise<void> {
    const m = loop.machine;
    let out: subprocess.Result;
    try {
      out = await subprocess.run(on(this.cmd, m.name, "list", "--json"), {
        timeoutMs: this.boundMs,
        signal: loop.abort.signal,
      });
    } catch (error) {
      if (loop.stopped) return;
      this.fail(m, unstarted(this.cmd, error));
      return;
    }
    if (loop.stopped) return;
    if (out.timedOut) return this.fail(m, "no answer in time");
    if (out.code !== 0) return this.fail(m, refusal(out.stdout, out.stderr) ?? firstLine(out.stderr, out.code));
    this.take(m, jsonFrom(out.stdout));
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
      return;
    }
    if (m.state !== "ok") this.log(`corgi: ${m.name}: answering`);
    m.state = "ok";
    m.error = null;
    m.fetchedAt = this.now();
    m.viewers = parsed.viewers;
    m.panes = parsed.panes;
  }
  private fail(m: Machine, why: string): void {
    if (m.error !== why) this.log(`corgi: ${m.name}: ${why}`);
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
