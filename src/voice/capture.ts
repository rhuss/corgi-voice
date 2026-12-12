//! The microphone, through an ffmpeg process that writes 16 kHz mono s16le
//! to stdout: avfoundation on macOS, PulseAudio (or pipewire-pulse) on Linux.
import * as subprocess from "../util/subprocess";
import { Failure } from "../util/failure";

export type MicProblem = "mic_missing" | "mic_denied" | "mic_busy";
/** A microphone to pick; `default` marks the entry that follows the system's default. */
export type Device = { id: string; label: string; default: boolean };
export type Options = {
  /** The system default input's name, asked every `pollMs` while no device
   * is chosen: when it changes, ffmpeg starts again on the new default. Null
   * is a default it cannot tell, which changes nothing. */
  defaultInput?: () => Promise<string | null>;
  /** How long after a failure ffmpeg starts again. */
  retryMs?: number;
  /** How long ffmpeg may go without a sound once it sent one, and before its first. */
  stallMs?: number;
  startMs?: number;
  /** How often a stall is checked, and how often the default is asked. */
  tickMs?: number;
  pollMs?: number;
};

const frame_bytes = 640,
  defaults = { retryMs: 5000, stallMs: 3000, startMs: 10000, tickMs: 1000, pollMs: 3000 };

/** ffmpeg's arguments for `device`, or the system default. */
export function args(device: string | null, platform = process.platform): string[] {
  const input =
    platform === "darwin"
      ? ["-f", "avfoundation", "-i", `:${device ?? "default"}`]
      : ["-f", "pulse", "-i", device ?? "default"];
  return ["ffmpeg", "-hide_banner", "-loglevel", "error", ...input, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"];
}
/** Why ffmpeg could not capture, from what it printed. */
export function classify(stderr: string): MicProblem {
  if (/not authori[sz]ed|permission denied|access denied|operation not permitted/i.test(stderr)) return "mic_denied";
  if (/busy/i.test(stderr)) return "mic_busy";
  return "mic_missing";
}
/** Ends ffmpeg with SIGKILL: an avfoundation capture whose device went away
 * ignores SIGTERM, and a capture has nothing to flush. */
function kill(child: ReturnType<typeof Bun.spawn>): void {
  try {
    child.kill("SIGKILL");
  } catch {}
}
export class Capture {
  private child: ReturnType<typeof Bun.spawn> | null = null;
  private retry?: ReturnType<typeof setTimeout>;
  private ticker?: ReturnType<typeof setInterval>;
  private stopped = false;
  /** When the running ffmpeg last sent a sound (or started), and whether it sent any. */
  private heard = 0;
  private flowing = false;
  /** The system default's name as last asked (undefined: not yet since
   * following it), when it was asked, and whether an answer is still due. */
  private input: string | undefined;
  private asked = 0;
  private asking = false;
  /** The problem last reported: retries report it once, and again after frames came. */
  private failure = new Failure();
  private constructor(
    private device: string | null,
    private onFrame: (f: Int16Array) => void,
    private onProblem: (p: MicProblem) => void,
    private opts: typeof defaults & Pick<Options, "defaultInput">,
  ) {}
  /** Starts capturing; throws `FileNotFound` when there is no ffmpeg. A
   * microphone that fails later, or goes quiet, is reported and retried every
   * 5 s; on the system default, a new default restarts ffmpeg on it within 3 s. */
  static start(
    device: string | null,
    onFrame: (f: Int16Array) => void,
    onProblem: (p: MicProblem) => void,
    options: Options = {},
  ): Capture {
    const capture = new Capture(device, onFrame, onProblem, {
      ...defaults,
      defaultInput: () => defaultName(),
      ...options,
    });
    capture.spawn();
    capture.ticker = setInterval(() => capture.tick(), capture.opts.tickMs);
    return capture;
  }
  private spawn(): void {
    let child: ReturnType<typeof Bun.spawn>;
    try {
      child = Bun.spawn(args(this.device), { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    } catch (error) {
      throw subprocess.spawnError(error);
    }
    this.child = child;
    this.heard = Date.now();
    this.flowing = false;
    const stderr = new Response(child.stderr as ReadableStream).text();
    void this.read(child, child.stdout as ReadableStream<Uint8Array>);
    void child.exited.then(async () => {
      if (this.stopped || this.child !== child) return;
      this.child = null;
      this.report(classify(await stderr.catch(() => "")));
      this.retry = setTimeout(() => this.recover(), this.opts.retryMs);
    });
  }
  /** Starts ffmpeg again; when it cannot start, says so and tries later. */
  private recover(): void {
    if (this.stopped || this.child) return;
    try {
      this.spawn();
    } catch {
      this.report("mic_missing");
      this.retry = setTimeout(() => this.recover(), this.opts.retryMs);
    }
  }
  /** Ends an ffmpeg that went quiet: avfoundation neither exits nor recovers
   * when its device goes away (a KVM switch), and its exit then reports the
   * microphone missing and retries. On the system default, follows a new one. */
  private tick(): void {
    if (this.stopped) return;
    const now = Date.now(),
      limit = this.flowing ? this.opts.stallMs : this.opts.startMs;
    if (this.child && now - this.heard > limit) {
      kill(this.child);
      this.heard = now;
    }
    if (this.device === null && this.opts.defaultInput && !this.asking && now - this.asked >= this.opts.pollMs) {
      this.asking = true;
      this.asked = now;
      void this.opts
        .defaultInput()
        .catch(() => null)
        .then(name => {
          this.asking = false;
          if (this.stopped || this.device !== null || name === null) return;
          const before = this.input;
          this.input = name;
          // The first answer is the default ffmpeg started on.
          if (before !== undefined && name !== before) this.restart();
        });
    }
  }
  /** Ends the running ffmpeg, if any, without reporting it, and starts another. */
  private restart(): void {
    clearTimeout(this.retry);
    const old = this.child;
    this.child = null;
    if (old) kill(old);
    this.recover();
  }
  private report(problem: MicProblem): void {
    if (this.failure.changed(problem)) this.onProblem(problem);
  }
  private async read(child: ReturnType<typeof Bun.spawn>, stream: ReadableStream<Uint8Array>): Promise<void> {
    let pending = new Uint8Array(0);
    try {
      for await (const chunk of stream) {
        if (child === this.child) {
          this.heard = Date.now();
          this.flowing = true;
        }
        this.failure.clear();
        const bytes = new Uint8Array(pending.length + chunk.length);
        bytes.set(pending);
        bytes.set(chunk, pending.length);
        let at = 0;
        for (; at + frame_bytes <= bytes.length; at += frame_bytes)
          this.onFrame(new Int16Array(bytes.slice(at, at + frame_bytes).buffer));
        pending = bytes.slice(at);
      }
    } catch {}
  }
  /** Captures from `device`, or the system default for null; only the ffmpeg process restarts. */
  switch(device: string | null): void {
    this.device = device;
    this.input = undefined;
    this.restart();
  }
  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.ticker);
    if (this.child) kill(this.child);
    this.child = null;
  }
}

/** The microphones to pick from: first the system default, which follows
 * the system's choice and names the device it is now, then each device. */
export async function listDevices(platform = process.platform): Promise<{ devices: Device[]; notice?: string }> {
  try {
    const { devices, current } = platform === "darwin" ? await macDevices() : await pulseDevices();
    if (devices.length) return { devices: [systemDefault(current), ...devices.map(d => ({ ...d, default: false }))] };
  } catch {}
  return { devices: [systemDefault(null)], notice: "Could not list microphones; using the system default" };
}
/** The system default input's name, as the picker shows it; null when it cannot be told. */
export async function defaultName(platform = process.platform): Promise<string | null> {
  try {
    return platform === "darwin"
      ? parseProfilerDefault(await output(["system_profiler", "SPAudioDataType", "-json"]))
      : (await output(["pactl", "get-default-source"])).trim() || null;
  } catch {
    return null;
  }
}
function systemDefault(current: string | null): Device {
  return { id: "default", label: current ? `System default (${current})` : "System default", default: true };
}
type Listing = { devices: { id: string; label: string }[]; current: string | null };
async function output(argv: string[], stderr = false): Promise<string> {
  const out = await subprocess.run(argv, { timeoutMs: 5000, env: process.env });
  if (out.timedOut) throw Error("TimedOut");
  return stderr ? out.stderr : out.stdout;
}
/** The audio devices in ffmpeg's avfoundation listing, picked by name: a
 * name stays when a device goes away and comes back, its index may not.
 * ffmpeg 9 adds `[uid:…]`, which it does not take as input. */
export function parseAvfoundation(stderr: string): { id: string; label: string }[] {
  const devices: { id: string; label: string }[] = [];
  let audio = false;
  for (const line of stderr.split("\n")) {
    if (/AVFoundation audio devices:/.test(line)) audio = true;
    else if (/AVFoundation video devices:/.test(line)) audio = false;
    else if (audio) {
      const match = /\[\d+\] (.+?)(?:\s+\[uid:[^\]]*\])?\s*$/.exec(line);
      if (match) devices.push({ id: match[1], label: match[1] });
    }
  }
  return devices;
}
/** The default input's name from `system_profiler SPAudioDataType -json`. */
export function parseProfilerDefault(json: string): string | null {
  try {
    for (const group of JSON.parse(json).SPAudioDataType ?? [])
      for (const item of group._items ?? [])
        if (item.coreaudio_default_audio_input_device === "spaudio_yes") return item._name ?? null;
  } catch {}
  return null;
}
async function macDevices(): Promise<Listing> {
  const [listing, current] = await Promise.all([
    output(["ffmpeg", "-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], true),
    defaultName("darwin"),
  ]);
  return { devices: parseAvfoundation(listing), current };
}
export function parsePulse(sources: string): { id: string; label: string }[] {
  return sources
    .split("\n")
    .map(line => line.split("\t")[1]?.trim() ?? "")
    .filter(name => name && !name.endsWith(".monitor"))
    .map(name => ({ id: name, label: name }));
}
async function pulseDevices(): Promise<Listing> {
  const [sources, current] = await Promise.all([output(["pactl", "list", "short", "sources"]), defaultName("linux")]);
  return { devices: parsePulse(sources), current };
}
