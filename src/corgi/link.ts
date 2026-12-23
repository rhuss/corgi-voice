//! The voice session's link to Corgi through its CLI: the poller says where
//! text would go, and each dictated utterance is typed with
//! `corgi [--machine X] pane send ID --stdin` (FR-010 to FR-014). Deliveries
//! run one at a time in order. One that finds the target's data too old waits
//! until Corgi answers again. One timer bounds each, 6 s from its handover:
//! one that was sent is abandoned then, and its process is gone before the
//! next starts; one that still waits is given up and never sent. Each
//! delivery leaves one line in the log, which never holds the text.
import * as subprocess from "../util/subprocess";
import { ellipsis, spaced } from "../util/text";
import { Events, deadline_ms, type LinkEvents, type Seen, type Typed, type VoiceLink } from "../voice/link";
import { Poller, on } from "./poller";
import { lines, reasonFor, notFound } from "./errors";
import { fresh_ms, type Resolution, type Target } from "./viewers";

export type CorgiLinkOptions = {
  cmd: string;
  /** The pane corgi-voice runs in on the local machine (`CORGI_PANE`), never typed into. */
  ownPane?: number | null;
  intervalMs?: number;
  idleMs?: number;
  boundMs?: number;
  deliverMs?: number;
  now?: () => number;
  log?: (line: string) => void;
  /** A poller of its own, for tests. */
  poller?: Poller;
  /** Runs `pane send`, for tests: a process that does not exit when killed. */
  run?: typeof subprocess.run;
};
/** One text on its way to a pane. */
type Delivery = {
  text: string;
  /** When it was handed over: its bound and the logged time count from here. */
  started: number;
  /** "waiting" until its `pane send` starts, "sent" until it is answered or
   * its time runs out, then "over": its promise is settled. */
  phase: "waiting" | "sent" | "over";
  /** Ends its `pane send`. */
  abort: AbortController;
  /** Resolves once it is over, for what waits on its behalf. */
  over: Promise<void>;
  /** Its only bound; none for a text handed over after close(). */
  timer?: ReturnType<typeof setTimeout>;
  resolve: (typed: Typed) => void;
  reject: (error: Error) => void;
};
/** The last successful delivery, for the leading space (FR-011). */
type Last = { machine: string; viewer: number; pane: number; active: number };
/** How a delivery ended, for the log: "abandoned" got no answer by the bound. */
type Outcome = "delivered" | "failed" | "abandoned";
/** The most of corgi's own words a log line takes, in columns. */
const max_said = 120;

/** What the window shows for a resolution. */
export function seen(r: Resolution): Seen {
  return r.target
    ? { viewer: true, focus: r.target.label, machine: r.target.machine, reason: null, why: null, source: null }
    : { viewer: false, focus: null, machine: null, reason: r.reason, why: r.why, source: r.source };
}

export class CorgiLink implements VoiceLink {
  readonly poller: Poller;
  private events = new Events();
  private queue: Promise<void> = Promise.resolve();
  private last: Last | null = null;
  /** The deliveries not over yet: those that wait, and the one that was sent. */
  private open = new Set<Delivery>();
  private closed = false;
  private readonly cmd: string;
  private readonly ownPane: number | null;
  private readonly deliverMs: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly run: typeof subprocess.run;
  constructor(opts: CorgiLinkOptions) {
    this.cmd = opts.cmd;
    this.ownPane = opts.ownPane ?? null;
    this.deliverMs = opts.deliverMs ?? deadline_ms;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
    this.run = opts.run ?? subprocess.run;
    this.poller =
      opts.poller ??
      new Poller({
        cmd: opts.cmd,
        intervalMs: opts.intervalMs,
        idleMs: opts.idleMs,
        boundMs: opts.boundMs,
        now: opts.now,
        log: this.log,
      });
    this.poller.on("change", r => {
      if (!this.closed) this.events.emitViewer(seen(r));
    });
  }
  /** Starts polling; resolves with the first view of the target. */
  async watch(): Promise<Seen> {
    await this.poller.start();
    return seen(this.poller.resolve());
  }
  on<K extends keyof LinkEvents>(event: K, fn: LinkEvents[K]): void {
    this.events.on(event, fn);
  }
  /** Speech is being heard: Corgi is asked at once, then every second. */
  attend(): void {
    if (!this.closed) this.poller.attend();
  }
  /** Types `text` into the target, after the deliveries before it. */
  type(text: string): Promise<Typed> {
    return new Promise<Typed>((resolve, reject) => {
      const over = Promise.withResolvers<void>(),
        d: Delivery = {
          text,
          started: this.now(),
          phase: "waiting",
          abort: new AbortController(),
          over: over.promise,
          resolve: typed => (over.resolve(), resolve(typed)),
          reject: error => (over.resolve(), reject(error)),
        };
      if (this.closed) return this.unsent(d, "NoViewer");
      this.open.add(d);
      d.timer = setTimeout(() => this.expire(d), this.deliverMs);
      // The queue goes on once this delivery's process is gone, answered or
      // not. It never breaks: whatever a delivery throws that it should not
      // rejects that delivery alone, and the next one still runs.
      this.queue = this.queue
        .then(() => this.deliver(d))
        .catch(error => {
          this.end(d, error instanceof Error ? error : Error(String(error)));
          try {
            this.log(`delivery: failed unexpectedly: ${error instanceof Error ? error.message : String(error)}`);
          } catch {}
        });
    });
  }
  /** Ends `d` with what its promise settles with. Every end goes through
   * here, so no timer outlives its delivery; only the first one counts. */
  private end(d: Delivery, how: Typed | Error): void {
    if (d.phase === "over") return;
    d.phase = "over";
    clearTimeout(d.timer);
    this.open.delete(d);
    if (how instanceof Error) d.reject(how);
    else d.resolve(how);
  }
  /** Ends a delivery no `pane send` ran for, and logs why. */
  private unsent(d: Delivery, why: string, target?: Target): void {
    this.report("failed", d, target, `error=${why}`);
    this.end(d, Error(why));
  }
  /** `d`'s time ran out. While it waits it is given up, and its turn will
   * find it over. Once sent, the session hears at once and the process is
   * killed; the queue waits until that is gone. */
  private expire(d: Delivery): void {
    if (d.phase === "waiting") return this.unsent(d, "NotSent");
    this.end(d, Error("Timeout"));
    d.abort.abort();
  }
  /** `d`'s target from data at most 2 s old (FR-007), or null when `d` ended
   * without one. While the machine the window shows has only older data, it
   * is asked and waited for: another machine that answers meanwhile is not
   * where the user is looking. */
  private async target(d: Delivery): Promise<Target | null> {
    for (;;) {
      // Given up, or the link closed, while it waited.
      if (d.phase === "over") return null;
      // Its time is over too when the process was held up and the timer comes late.
      if (this.now() - d.started >= this.deliverMs) return this.unsent(d, "NotSent"), null;
      const { target } = this.poller.resolve(fresh_ms),
        shown = this.poller.resolve().target;
      if (target && target.machine === shown?.machine) return target;
      if (!shown) return this.unsent(d, "NoViewer"), null;
      await Promise.race([this.poller.answer(shown.machine), d.over]);
    }
  }
  /** `d`'s turn: finds its target and sends it there. */
  private async deliver(d: Delivery): Promise<void> {
    const target = await this.target(d);
    if (!target) return;
    if (target.machine === "local" && this.ownPane !== null && target.pane === this.ownPane)
      return this.unsent(d, "VoicePane", target);
    // An exited or hibernated pane takes no text: "pane gone", as corgi says it (FR-013).
    if (target.gone) return this.unsent(d, "pane gone", target);
    d.phase = "sent";
    await this.send(d, target);
  }
  /** Runs `d`'s `pane send`, until its process is gone. The call has no time
   * bound of its own: `d`'s timer ends it through `abort`. */
  private async send(d: Delivery, target: Target): Promise<void> {
    const sent = (this.joins(target) ? " " : "") + d.text,
      argv = on(this.cmd, target.machine, "pane", "send", String(target.pane), "--stdin");
    try {
      const out = await this.run(argv, { stdin: sent, signal: d.abort.signal }),
        code = `code=${out.code ?? "signal"}`;
      // Failed and abandoned deliveries leave the last successful one in place (FR-011).
      if (d.phase === "over" || out.timedOut) {
        this.report("abandoned", d, target, code);
        // Killed by close() before the bound: no answer either, and the text may have arrived.
        return this.end(d, Error("Timeout"));
      }
      if (out.code !== 0) {
        const said = lines(out.stderr)[0];
        this.report("failed", d, target, code + (said ? ` stderr=${ellipsis(spaced(said), max_said)}` : ""));
        return this.end(d, Error(reasonFor(out.stderr, target.machine, out.code)));
      }
      this.last = { machine: target.machine, viewer: target.viewer, pane: target.pane, active: target.active };
      this.poller.delivered(target.machine);
      this.report("delivered", d, target, code);
      this.end(d, { machine: target.machine, pane: target.pane, viewer: target.viewer });
    } catch (error) {
      // The command could not be started.
      const name = String((error as Error)?.message);
      this.report("failed", d, target, `error=${name}`);
      this.end(d, Error(name === "FileNotFound" || name === "AccessDenied" ? notFound(this.cmd) : name));
    }
  }
  /** The log line of one delivery: how it ended, where it went, the time from
   * its handover until its process was gone (or, when none ran, until it was
   * given up), and `detail` (the exit code and the first line corgi said when
   * it failed, or the error). Never the text. */
  private report(outcome: Outcome, d: Delivery, target: Target | undefined, detail: string): void {
    const where = target ? ` machine=${target.machine} pane=${target.pane}` : "";
    try {
      this.log(`delivery: ${outcome}${where} ms=${Math.round(this.now() - d.started)} ${detail}`);
    } catch {
      // A log that fails must not turn a delivery into a failure.
    }
  }
  /** One leading space when the last delivery went to this pane of this
   * viewer, and the viewer saw no input since (its `active` is unchanged). */
  private joins(t: Target): boolean {
    const l = this.last;
    return !!l && l.machine === t.machine && l.viewer === t.viewer && l.pane === t.pane && l.active === t.active;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const d of this.open)
      if (d.phase === "waiting") this.unsent(d, "NoViewer");
      else d.abort.abort();
    this.poller.stop();
  }
}
