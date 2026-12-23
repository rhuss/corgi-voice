#!/usr/bin/env bun
//! The command line of corgi-voice: its flags, the control commands, the
//! sidebar trick and its install, and the start of the window
//! (`src/window.ts`) and of `--setup`. Only what a control command or the
//! trick needs is imported here: they run on a hotkey and all day, so they
//! stay small whatever the window grows to.
import pkg from "../package.json" with { type: "json" };
import * as errors from "./util/errors";
import * as paths from "./util/paths";
import type { VoiceFlags } from "./voice/settings";
import * as models from "./voice/models";
import * as client from "./control/client";
import { shortLine, cannot_listen, type VoiceState } from "./control/state";
import { runTrick, lines } from "./trick/trick";
import * as trickInstall from "./trick/install";

export const version: string = pkg.version;
/** What a control command asks the running corgi-voice. */
type Control = "mute" | "unmute" | "toggle" | "status" | "watch";
type Flags = VoiceFlags & {
  verbose?: boolean;
  setup?: boolean;
  help?: boolean;
  control?: Control;
  json?: boolean;
  /** Run as Corgi's sidebar voice icon (a raw JSONL trick). */
  trick?: boolean;
  /** Install that trick into Corgi's tricks folder. */
  install_trick?: boolean;
};
const control_flags: Record<string, Control> = {
  "--mute": "mute",
  "--unmute": "unmute",
  "--toggle-mute": "toggle",
  "--status": "status",
  "--watch": "watch",
};

export const usage = `corgi-voice ${version}: voice dictation and transcripts for Corgi

Usage:
  corgi-voice [--model NAME] [--threshold N] [--silence S] [--port N] [--device NAME]
              [--transcripts DIR] [--no-filter] [--verbose] [--corgi CMD]
  corgi-voice --setup [--model NAME] [--corgi CMD]
  corgi-voice --mute | --unmute | --toggle-mute
  corgi-voice --status [--json] | --watch [--json]
  corgi-voice --trick | --install-trick
  corgi-voice --help

Flags:
  --model NAME       Whisper model: ${models.names.join(", ")} (default ${models.default_model})
  --threshold N      speech threshold, 0..100
  --silence S        seconds of silence that end an utterance, 0.5..10
  --port N           whisper-server port, 1024..65535 (default: a free one)
  --device NAME      microphone (default: the system's)
  --transcripts DIR  transcript folder for this run
  --no-filter        run Whisper without the speech filter
  --verbose          log to ${paths.logFile()}
  --corgi CMD        the corgi command: a name on PATH or a path (default: corgi)
  --setup            check tools and download the model and the speech filter
  --help             show this help

Control the running corgi-voice (no terminal needed):
  --mute, --unmute   mute or unmute dictation, as m does
  --toggle-mute      unmute when MUTED shows, else mute
  --status           print the state as one line
  --watch            print the state, then a line on every change
  --json             with --status or --watch: the state as JSON
  Exit: 0 done, 1 refused, 2 usage, 3 not running or no answer within 1 s

Corgi's sidebar voice icon:
  --trick            run as Corgi's sidebar voice icon (started by Corgi)
  --install-trick    install that trick into Corgi's tricks folder
`;

/** Reads the arguments; anything else is a usage error. */
export function flags(args: string[]): Flags {
  const out: Flags = {},
    number = (value: string | undefined, min: number, max: number, integer: boolean) => {
      const n = Number(value);
      if (value === undefined || !value.trim() || !Number.isFinite(n) || n < min || n > max) throw Error("Usage");
      if (integer && !Number.isInteger(n)) throw Error("Usage");
      return n;
    };
  for (let i = 0; i < args.length; i++) {
    const value = args[i + 1];
    switch (args[i]) {
      case "--model":
        out.model = models.parseName(value ?? "") ?? throwUsage();
        i++;
        break;
      case "--threshold":
        out.threshold = number(value, 0, 100, true);
        i++;
        break;
      case "--silence":
        out.silence = number(value, 0.5, 10, false);
        i++;
        break;
      case "--port":
        out.port = number(value, 1024, 65535, true);
        i++;
        break;
      case "--device":
        if (!value) throw Error("Usage");
        out.device = value;
        i++;
        break;
      case "--transcripts":
        if (!value) throw Error("Usage");
        out.transcripts = value;
        i++;
        break;
      case "--corgi":
        if (!value || !value.trim() || value.startsWith("-")) throw Error("Usage");
        out.corgi = value;
        i++;
        break;
      case "--no-filter":
        out.speech_filter = false;
        break;
      case "--verbose":
        out.verbose = true;
        break;
      case "--setup":
        out.setup = true;
        break;
      case "--help":
      case "-h":
        out.help = true;
        break;
      case "--mute":
      case "--unmute":
      case "--toggle-mute":
      case "--status":
      case "--watch":
        // One control flag at a time.
        if (out.control) throw Error("Usage");
        out.control = control_flags[args[i]];
        break;
      case "--json":
        if (out.json) throw Error("Usage");
        out.json = true;
        break;
      case "--trick":
        if (out.trick) throw Error("Usage");
        out.trick = true;
        break;
      case "--install-trick":
        if (out.install_trick) throw Error("Usage");
        out.install_trick = true;
        break;
      default:
        throw Error("Usage");
    }
  }
  // The trick modes stand alone: no other flag, not even each other.
  if ((out.trick || out.install_trick) && Object.keys(out).length > 1) throw Error("Usage");
  // Setup takes only the model and the corgi command.
  if (out.setup && Object.keys(out).some(k => !["setup", "model", "corgi"].includes(k))) throw Error("Usage");
  // A control command takes only --json, and --json only goes with the state.
  if (out.control && Object.keys(out).some(k => !["control", "json"].includes(k))) throw Error("Usage");
  if (out.json && out.control !== "status" && out.control !== "watch") throw Error("Usage");
  return out;
}
function throwUsage(): never {
  throw Error("Usage");
}
/** The one line corgi-voice prints when it does not get as far as the window
 * or setup; what stops the window is worded in `src/window.ts`. */
export const start_messages = {
  Usage: "usage: corgi-voice [flags]; see corgi-voice --help",
  NoWorkingFolder:
    "the current folder no longer exists (it was removed); cd to another folder and start corgi-voice again",
  TerminalRequired: "corgi-voice needs a terminal",
};
/** A control command (FR-007, FR-008): asks the running corgi-voice and
 * prints the state it answers, a short line or the JSON state. Returns 0
 * when done, 1 when refused (the reason on stderr), 3 when no corgi-voice
 * runs or answers in time. */
async function control(op: Control, json: boolean): Promise<number> {
  const print = (state: VoiceState) => void process.stdout.write(`${json ? JSON.stringify(state) : shortLine(state)}\n`),
    gone = (why: "not_running" | "no_answer") => {
      process.stderr.write(why === "not_running" ? "corgi-voice is not running\n" : "corgi-voice did not answer\n");
      return 3;
    };
  let path: string;
  try {
    path = paths.socketPath();
  } catch (error) {
    // A folder for the socket that is not safe to use: no corgi-voice can listen there.
    process.stderr.write(`corgi-voice: ${(error as { detail?: string }).detail ?? errors.name(error)}\n`);
    return 3;
  }
  if (op === "watch") {
    const end = await client.watch(path, answer => print(answer.state));
    return end === "closed" ? 0 : gone(end);
  }
  const got = await client.request(path, op);
  if (!got.ok) return gone(got.why);
  const answer = got.answer;
  print(answer.state);
  if (answer.ok) return 0;
  const why =
    answer.err === "cannot_listen" && answer.state.unavailable
      ? `cannot unmute: ${cannot_listen[answer.state.unavailable]}`
      : `request refused: ${answer.err}`;
  process.stderr.write(`corgi-voice: ${why}\n`);
  return 1;
}
/** `--install-trick` (FR-011, FR-012): writes the manifest, says where and
 * what next; 0 when written, 1 with the reason when not. */
function installTrick(): number {
  try {
    const { path } = trickInstall.install(process.env);
    process.stdout.write(`Installed the corgi-voice trick: ${path}\nNext: corgi tricks reload, then corgi tricks list\n`);
    return 0;
  } catch (error) {
    const why = (error as { detail?: string }).detail ?? (error instanceof Error ? error.message : String(error));
    process.stderr.write(`corgi-voice: cannot install the trick: ${why}\n`);
    return 1;
  }
}
/** Whether the process's working folder still exists: `process.cwd()`
 * throws once it was removed under a running shell. */
export function workingFolder(cwd: () => string = process.cwd): boolean {
  try {
    cwd();
    return true;
  } catch {
    return false;
  }
}
/** Loads the module of a mode, whole and before the mode starts; null, with
 * the reason on stderr, when that fails. Nothing is loaded later: a window or
 * a trick runs for days, and would mix its code with that of a checkout that
 * changed meanwhile (an update, say). */
async function load<T>(what: string, module: () => Promise<T>): Promise<T | null> {
  try {
    return await module();
  } catch (error) {
    process.stderr.write(`corgi-voice: cannot load ${what}: ${loadError(error)}\n`);
    return null;
  }
}
/** Why a module did not load, in one line. For a file that does not parse,
 * which need not be the module itself, Bun keeps the place aside, and
 * gathers several errors in one that only counts them. */
function loadError(error: unknown): string {
  const first = error instanceof AggregateError ? (error.errors[0] ?? error) : error,
    { message, position: at } = (first ?? {}) as { message?: unknown; position?: { file: string; line: number } | null },
    said = String(message ?? first).split("\n").find(line => line.trim()) ?? "unknown error";
  return at?.file ? `${said} (${at.file}:${at.line})` : said;
}
/** `corgi-voice …`; returns the exit status. `terminal` stands in for the
 * check that stdin and stdout are a terminal, for tests. */
export async function main(args: string[], opts: { terminal?: boolean } = {}): Promise<number> {
  let given: Flags;
  try {
    given = flags(args);
  } catch {
    process.stderr.write(`corgi-voice: ${start_messages.Usage}\n`);
    return 2;
  }
  if (given.help) {
    process.stdout.write(usage);
    return 0;
  }
  // Corgi starts the trick without a terminal: its standard streams are Corgi's
  // JSONL, and it takes nothing over (FR-009).
  if (given.trick) {
    const log = (line: string) => void process.stderr.write(`${line}\n`);
    return runTrick({
      input: lines(Bun.stdin.stream(), log),
      write: line => void process.stdout.write(`${line}\n`),
      log,
      env: process.env,
    });
  }
  if (given.install_trick) return installTrick();
  // Before setup and the terminal check: a hotkey tool has no terminal, and
  // a control command reads no settings and takes over nothing (FR-010).
  if (given.control) return control(given.control, !!given.json);
  // A removed working folder breaks Bun's terminal streams (and relative
  // --transcripts paths): say so instead of crashing inside Bun.
  if (!workingFolder()) {
    process.stderr.write(`corgi-voice: ${start_messages.NoWorkingFolder}\n`);
    return 1;
  }
  // Setup takes over the old settings itself, then reads what it lacks from them.
  if (given.setup) {
    const setup = await load("setup", () => import("./voice/setup"));
    return setup ? setup.run({ model: given.model, corgi: given.corgi }) : 1;
  }
  if (!(opts.terminal ?? (process.stdin.isTTY && process.stdout.isTTY))) {
    process.stderr.write(`corgi-voice: ${start_messages.TerminalRequired}\n`);
    return 1;
  }
  const window = await load("the window", () => import("./window"));
  return window ? window.open(given) : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
