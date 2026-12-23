//! The voice window, from the terminal check to the quit key: takes over old
//! settings, reads them, checks the tools, holds the lock, and wires the
//! microphone, Whisper, the session, the control channel and the link to
//! Corgi together. `src/main.ts` loads this file only when the window is to
//! open. All the window needs is imported here at the top, so nothing is
//! loaded later, from a checkout that may have changed since.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import * as errors from "./util/errors";
import * as log from "./util/log";
import * as paths from "./util/paths";
import { spaced } from "./util/text";
import { migrate } from "./util/migrate";
import { acquire } from "./util/lock";
import * as settings from "./voice/settings";
import * as models from "./voice/models";
import * as setup from "./voice/setup";
import * as capture from "./voice/capture";
import * as transcript from "./voice/transcript";
import * as ui from "./ui/ui";
import * as palette from "./ui/palette";
import * as theme from "./ui/theme";
import { Segmenter } from "./voice/segmenter";
import { Tuning } from "./voice/tuning";
import { Recorder } from "./voice/recorder";
import { Server } from "./voice/whisper";
import { VoiceSession } from "./voice/session";
import { CorgiLink } from "./corgi/link";
import { startServer } from "./control/server";
import { resolveCorgi, checkCapabilities } from "./corgi/command";

/** The one line corgi-voice prints when it cannot start. */
export function message(error: unknown, s: { model: string; port: number | null }): string {
  const name = errors.name(error);
  switch (name) {
    case "ModelMissing":
      return `voice model ${s.model} is not installed; run: corgi-voice --setup --model ${s.model}`;
    case "WhisperMissing":
      return `whisper-server not found; install: ${setup.hint("whisper-server")}`;
    case "FfmpegMissing":
      return `ffmpeg not found; install: ${setup.hint("ffmpeg")}`;
    case "PortInUse":
      return s.port === null
        ? "whisper-server's port was taken as it started; start corgi-voice again"
        : `port ${s.port} is in use; set another "port" in voice.json, pass --port, or leave it unset`;
    case "Timeout":
      return "whisper-server did not answer within 60 s";
    case "WhisperStartFailed":
      return "whisper-server stopped while starting; run with --verbose and see voice.log";
    default:
      return name ?? String(error);
  }
}
/** The `corgi` command for this run, checked; throws `CorgiMissing` with the reason as `detail`. */
async function corgiCommand(s: settings.VoiceSettings, flag: string | null | undefined): Promise<string> {
  // The flag beats CORGI_APP_EXE; the setting (s.corgi without a flag) does not.
  const found = resolveCorgi({ flag, setting: s.corgi });
  if (!found.ok) throw Object.assign(Error("CorgiMissing"), { detail: found.error });
  const checked = await checkCapabilities(found.cmd);
  if (!checked.ok) throw Object.assign(Error("CorgiMissing"), { detail: checked.error });
  return found.cmd;
}

/** The pane corgi-voice runs in, from `CORGI_PANE`, when it runs inside a
 * Corgi pane (FR-014): a whole number, 0 included; anything else is none. */
export function ownPaneFrom(env: NodeJS.ProcessEnv = process.env): number | null {
  const value = env.CORGI_PANE?.trim();
  if (!value || !/^\d+$/.test(value)) return null;
  const pane = Number(value);
  return Number.isSafeInteger(pane) ? pane : null;
}
/** Opens the window and stays until it is closed; returns the exit status:
 * 0 after a normal end, 1 with the reason on stderr when it failed. */
export async function open(given: settings.VoiceFlags & { verbose?: boolean }): Promise<number> {
  // The in-Corgi voice mode's settings and models, before the settings are read.
  const taken = migrate().notices;
  const read = settings.read(settings.path()),
    s = settings.merge(read.settings, given);
  if (given.verbose) {
    mkdirSync(dirname(paths.logFile()), { recursive: true, mode: 0o700 });
    log.configure({ file: paths.logFile(), verbose: true });
  }
  const logger = log.getLogger("voice"),
    held: Held = {},
    end = ending(held, { log: line => logger.info(line) });
  try {
    const cmd = await corgiCommand(s, given.corgi);
    // One corgi-voice at a time, so the same speech is never typed twice.
    const lock = acquire();
    if (!lock.ok) throw Object.assign(Error("AlreadyRunning"), { detail: lock.message });
    held.lock = lock.release;
    // From the first thing held on, a signal or a crash gives back what there is.
    end.arm();
    await voice(s, cmd, [...taken, ...read.notices], logger, !!given.verbose, held);
    await end.cleanup();
    return 0;
  } catch (error) {
    // Nothing may keep running, whisper-server above all; and the terminal
    // is the user's again before the reason is printed.
    await end.cleanup();
    logger.error("corgi-voice stopped", { error });
    const detail = (error as { detail?: string }).detail;
    process.stderr.write(`corgi-voice: ${detail ?? message(error, s)}\n`);
    return 1;
  } finally {
    end.disarm();
  }
}
/** What a run holds that must not outlive it. Each is set the moment it is
 * acquired, so whatever ends corgi-voice gives back exactly what there is. */
export type Held = {
  /** Set once the cleanup began: nothing more is to be started. */
  ended?: boolean;
  /** Releases the instance lock. */
  lock?: () => void;
  /** Stops polling Corgi and kills a delivery in flight. */
  link?: () => void;
  /** Stops whisper-server, also one still loading. */
  server?: () => Promise<void>;
  /** Stops the microphone's ffmpeg. */
  capture?: () => void;
  /** Closes every recording at once; returns each with the passages it left out. */
  recordings?: () => { path: string; late: number }[];
  /** Gives the terminal back as it was. */
  terminal?: () => void;
  /** Stops the control channel and removes its socket, at once. */
  control?: () => void;
};
/**
 * The one way corgi-voice ends. `cleanup` gives back what `held` has at that
 * moment, once (later calls wait for the same run), and one step failing
 * does not stop the next: the terminal first, so what is printed can be
 * read; the control channel, so nothing from outside acts on what is
 * ending; the recordings, closed without waiting, with a line for each that
 * left passages out; the microphone; the link; whisper-server; the lock last.
 * `arm` makes SIGINT, SIGTERM, SIGHUP, an uncaught error and an unhandled
 * rejection run it and exit with status 1, through `signal` and `crash`;
 * `disarm` is for the normal end, which calls `cleanup` itself. `io` stands
 * in for the process, for tests.
 */
export function ending(
  held: Held,
  io: { exit?: (code: number) => void; write?: (text: string) => void; log?: (line: string) => void } = {},
) {
  const exit = io.exit ?? ((code: number) => process.exit(code)),
    write = io.write ?? ((text: string) => void process.stderr.write(text)),
    attempt = (step: () => void) => {
      try {
        step();
      } catch {}
    };
  let done: Promise<void> | null = null;
  const cleanup = (): Promise<void> =>
    (done ??= (async () => {
      held.ended = true;
      attempt(() => held.terminal?.());
      attempt(() => held.control?.());
      attempt(() => {
        for (const { path, late } of held.recordings?.() ?? []) if (late) write(lateMessage(path, late));
      });
      attempt(() => held.capture?.());
      attempt(() => held.link?.());
      try {
        await held.server?.();
      } catch {}
      attempt(() => held.lock?.());
      attempt(() => io.log?.("corgi-voice stopped"));
    })());
  const signal = () => void cleanup().finally(() => exit(1)),
    crash = (error: unknown) => {
      // The terminal first, so the error lands on the user's own screen.
      attempt(() => held.terminal?.());
      attempt(() => write(`corgi-voice: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`));
      void cleanup().finally(() => exit(1));
    },
    // An exit that came some other way, or right after something was
    // acquired behind a cleanup: what can be given back at once is.
    exiting = () => {
      attempt(() => held.terminal?.());
      void cleanup();
      // The lock, which a dead process would leave behind (cleanup's
      // synchronous part has closed the control socket already).
      attempt(() => held.lock?.());
    },
    signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  return {
    cleanup,
    signal,
    crash,
    exiting,
    arm(): void {
      for (const name of signals) process.on(name, signal);
      process.on("uncaughtException", crash);
      process.on("unhandledRejection", crash);
      process.on("exit", exiting);
    },
    disarm(): void {
      for (const name of signals) process.off(name, signal);
      process.off("uncaughtException", crash);
      process.off("unhandledRejection", crash);
      process.off("exit", exiting);
    },
  };
}
/** The window, from the model's load to the quit key. What it acquires goes
 * into `held`; the caller cleans up, however this ends. `verbose`: --verbose,
 * whose log also shows where Whisper heard the speech end. */
async function voice(
  s: settings.VoiceSettings,
  cmd: string,
  notices: string[],
  logger: log.Logger,
  verbose: boolean,
  held: Held,
): Promise<void> {
  const model = models.catalog[s.model];
  if (!models.installed(model)) throw Error("ModelMissing");
  const binary = setup.onPath("whisper-server");
  if (!binary) throw Error("WhisperMissing");
  if (!setup.onPath("ffmpeg")) throw Error("FfmpegMissing");
  let vadModel: string | undefined;
  if (s.speech_filter && models.installed(models.filter)) vadModel = models.fileOf(models.filter);
  else if (s.speech_filter)
    notices = [...notices, "The speech filter is not installed, so noise may become text: run corgi-voice --setup"];
  // The pane corgi-voice runs in, when it runs inside Corgi: never typed into (FR-014).
  const ownPane = ownPaneFrom(process.env);
  const link = new CorgiLink({ cmd, ownPane, log: line => logger.info(line) });
  const timing = {
      silence: s.silence,
      pre_roll: s.pre_roll,
      post_roll: s.post_roll,
      min_speech: s.min_speech,
      burst: s.burst,
    },
    segmenter = new Segmenter({ threshold: s.threshold, timing, now: Date.now });
  // Transcripts stay on this machine, whatever machine the text goes to.
  const tuning = new Tuning(segmenter, {
      dictation: { threshold: s.threshold, silence: s.silence },
      recording: s.recording,
      shared: { burst: s.burst, pre_roll: s.pre_roll, post_roll: s.post_roll, min_speech: s.min_speech },
      warn: text => recorder.notice("error", text),
    }),
    recorder = new Recorder({
      tuning,
      now: Date.now,
      log: line => logger.info(line),
      // The session exists by the time a recording starts.
      active: on => muting(on),
    }),
    folder = settings.transcriptsFolder(s, process.env, process.cwd()),
    home = settings.home(process.env),
    // The one place a typed transcript name becomes a file.
    resolveName = (name: string, dir: string) => transcript.resolve(name, dir, home);
  let server: Server | null = null,
    restarting = false;
  const crashed: ((code: number | null) => void)[] = [];
  const session = new VoiceSession({
    link,
    transcriber: {
      // What the filter switch cuts off, sent before it or during it, says so.
      // Only the --verbose log shows segment times, so only it asks for them.
      transcribe: (wav, opts) =>
        server
          ? server.transcribe(wav, { pad: opts.pad, segments: verbose }).catch(error => {
              throw restarting ? Error("ServerRestarting") : error;
            })
          : Promise.reject(Error(restarting ? "ServerRestarting" : "ServerDown")),
      on: (_event, fn) => void crashed.push(fn),
    },
    segmenter,
    now: Date.now,
    log: line => logger.info(line),
    recorder,
    // A gauged threshold goes through the tuning, as + and - do.
    setThreshold: pct => tuning.setThreshold(pct),
  });
  held.link = () => session.close();
  const muting = muteWhileRecording(session);
  // The control channel, for a hotkey and status bars (FR-001): the lock is
  // held, so a socket file already there is a dead corgi-voice's. Without
  // it the window still works; it says so.
  try {
    const path = paths.socketPath();
    if (paths.socketMoved(path)) logger.info("control: the usual socket path is too long", { path });
    const channel = await startServer({
      path,
      session,
      recorder,
      pid: process.pid,
      log: line => logger.info(line),
    });
    held.control = channel.close;
    // Ended while it started: nothing gives it back later.
    if (held.ended) channel.close();
  } catch (error) {
    logger.warn("control channel", { error });
    const detail = (error as { detail?: string }).detail ?? (error instanceof Error ? error.message : String(error));
    notices = [...notices, `No control channel (${detail}): corgi-voice --toggle-mute and --status cannot reach this window`];
  }
  // After each wait: a signal may have ended corgi-voice meanwhile, and
  // what is started behind its cleanup would be left running.
  const going = () => {
    if (held.ended) throw Error("Aborted");
  };
  // An unreachable Corgi is no failure: it shows in the window, and the link
  // keeps asking. Only a link that cannot start at all ends the run here.
  await session.start();
  going();
  let starting: Promise<Server> | null = null;
  // A whisper-server still loading when corgi-voice ends is stopped too.
  const stopping = new AbortController();
  held.server = async () => {
    stopping.abort();
    await server?.stop();
    // A start in progress notices the abort and stops its child; one that
    // just finished is stopped here. Either way, nothing keeps the port.
    await starting?.then(
      started => started.stop(),
      () => {},
    );
  };
  const start = async (vad: string | undefined) => {
    const pending = Server.start({
      binary,
      model: models.fileOf(model),
      port: s.port ?? undefined,
      vadModel: vad,
      language: models.multilingual(s.model) ? "auto" : undefined,
      signal: stopping.signal,
    });
    starting = pending;
    let started: Server;
    try {
      started = await pending;
    } finally {
      if (starting === pending) starting = null;
    }
    logger.info("whisper-server ready", { port: started.port, model: s.model, filter: vad !== undefined });
    started.on("crashed", code => {
      logger.error("whisper-server crashed", { code, output: started.output });
      for (const fn of crashed) fn(code);
    });
    return started;
  };
  // The filter is a server option: switching it restarts the server, and
  // what is said meanwhile fails rather than waits. A fresh server also
  // brings voice back after a crash.
  const toggleFilter = async (): Promise<ui.FilterState> => {
    if (!models.installed(models.filter)) return "not installed";
    vadModel = vadModel ? undefined : models.fileOf(models.filter);
    const old = server;
    server = null;
    restarting = true;
    await old?.stop();
    try {
      const fresh = await start(vadModel);
      // Started while corgi-voice was ending.
      if (held.ended) await fresh.stop();
      else {
        server = fresh;
        session.serverReady();
      }
    } catch (error) {
      logger.error("whisper-server restart failed", { error });
      for (const fn of crashed) fn(null);
    } finally {
      restarting = false;
    }
    return vadModel ? "on" : "off";
  };
  // Ctrl+C, a signal or a crash while the model loads stops the server,
  // which would otherwise keep the port: `held.server` is set already.
  server = await start(vadModel);
  going();
  const mic = capture.Capture.start(
    s.device,
    f => session.frame(f),
    problem => {
      logger.warn("microphone", { problem });
      session.setAvailable(false, problem);
    },
  );
  held.capture = () => mic.stop();
  // Light or dark, before the window reads the keyboard.
  palette.use(await theme.detect(s.theme));
  going();
  let quit!: () => void;
  const stopped = new Promise<void>(resolve => (quit = resolve)),
    quitting = quitter(recorder, () => view, quit);
  const view = new ui.VoiceUi(session, {
    device: s.device ?? "(default)",
    model: s.model,
    threshold: s.threshold,
    filter: vadModel ? "on" : s.speech_filter ? "not installed" : "off",
    timing,
    setTiming: (name, seconds) => tuning.setTiming(name, seconds),
    toggleFilter,
    notices,
    setThreshold: pct => tuning.setThreshold(pct),
    listDevices: () => capture.listDevices(),
    switchDevice: device => {
      logger.info("microphone switched", { device: device.default ? "(default)" : device.id });
      // The system default follows the system's choice; any other entry pins its device.
      mic.switch(device.default ? null : device.id);
    },
    quit: quitting.press,
    recorder,
    tuning,
    folder,
    home,
    resolveName,
    startRecording: path => recorder.start(path),
    stopRecording: () => void recorder.stop(),
  });
  // However corgi-voice ends, by the quit key, a signal or a crash, the
  // recordings are closed without waiting any longer, and each that left
  // passages out gets its line.
  held.recordings = quitting.finish;
  await ui.run(view, stopped, restore => (held.terminal = restore));
}
/** Muting while a recording runs: it records the conversation, not
 * dictation. A recording mutes dictation when it starts; when it ends, the
 * mute goes back to what it was before, so a mute that was on stays on. */
export function muteWhileRecording(session: {
  muted: boolean;
  /** `restore` puts the earlier state back even while voice cannot listen. */
  setMuted: (muted: boolean, restore?: boolean) => void;
}): (recording: boolean) => void {
  let before: boolean | null = null;
  return recording => {
    if (recording) {
      before = session.muted;
      if (!before) session.setMuted(true);
    } else if (before !== null) {
      if (session.muted !== before) session.setMuted(before, true);
      before = null;
    }
  };
}
/** Quitting: with a recording, the first `press` stops it and waits for its
 * transcript, with the window saying so, and a second press ends the wait.
 * Once the window is gone, `finish` closes what is left and returns each
 * recording closed on the way, with how many passages it left out. */
export function quitter(
  recorder: Recorder,
  view: () => { finishing: boolean },
  quit: () => void,
): { press: () => void; finish: () => { path: string; late: number }[] } {
  const finished: { path: string; late: number }[] = [];
  let given_up = false;
  return {
    press: () => {
      const v = view();
      if (v.finishing || (!recorder.current && !recorder.stopping.size)) return quit();
      v.finishing = true;
      void recorder.stop();
      void Promise.all([...recorder.stopping].map(r => r.done)).then(
        results => {
          // After a second press, `finish` reports them.
          if (!given_up) for (const r of results) if (r) finished.push(r);
          quit();
        },
        () => quit(),
      );
    },
    finish: () => {
      given_up = true;
      finished.push(...recorder.finish());
      return finished;
    },
  };
}
/** The line on the terminal for passages a recording left out on quit. */
export function lateMessage(path: string, late: number): string {
  return `corgi-voice: ${late} passage${late === 1 ? "" : "s"} of ${spaced(path)} did not finish in time and ${late === 1 ? "is" : "are"} not in the transcript\n`;
}
