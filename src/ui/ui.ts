//! The voice window: where dictation goes, the microphone level against
//! the threshold, what was heard and what became of it, and the keys.
//! Drawn by corgi-voice's own screen layer (`screen.ts`), with the row order
//! and labels of `corgi voice`.
import { dirname } from "node:path";
import * as palette from "./palette";
import { Style } from "./palette";
import * as level from "../voice/level";
import * as gauge from "../voice/gauge";
import { gaugeScene, gauge_glide_ms, gauge_nose } from "./gauge_scene";
import { keys, KeyFeed, type Key } from "./keys";
import { displayWidth, ellipsis, spaced } from "../util/text";
import { thumb } from "./scroll_thumb";
import { Screen, rows as frameRows } from "./screen";
import { FilePrompt } from "./prompt";
import type { VoiceSession, Utterance, GaugeRow, SessionEvent } from "../voice/session";
import type { Device } from "../voice/capture";
import type { Timing } from "../voice/segmenter";
import type { Recorder } from "../voice/recorder";
import type { Tuning } from "../voice/tuning";
import { Reading, clock, wrap } from "../voice/reading";
import { isMismatch } from "../corgi/errors";
import { shownMuted, target } from "../control/state";

const reset = "\x1b[0m",
  meter_cells = 20,
  meter_row = 4,
  pause_row = 5,
  options_row = 6,
  history_top = 9,
  label_width = 9,
  /** The first column's values: a meter, two spaces and its setting. */
  column_width = 28,
  /** The level row is not clipped: its label, the meter, two spaces and "T:100". */
  min_cols = 1 + label_width + meter_cells + 2 + 5,
  /** A meter cell filled by quarters, bottom up. */
  fills = [" ", "⣀", "⣤", "⣶", "⣿"],
  /** The meter's colors run from the accent through warm to hot, so they follow the theme. */
  meter_stops: palette.Token[] = ["accent", "warm", "hot"];
type Option = keyof Timing | "filter";
/** The options in two lines of aligned columns: what ends an utterance, then
 * what starts one. The filter stays last, as its value can be long. */
const option_lines: Option[][] = [
    ["silence", "burst", "post_roll", "filter"],
    ["pre_roll", "min_speech"],
  ],
  option_columns = Math.max(...option_lines.map(l => l.length)),
  option_names: Record<Option, string> = {
    silence: "silence",
    burst: "burst",
    post_roll: "post-roll",
    filter: "filter",
    pre_roll: "pre-roll",
    min_speech: "min speech",
  },
  /** What each timing's menu offers, in seconds; a value from voice.json joins them. */
  choices: Record<keyof Timing, number[]> = {
    silence: [0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10],
    burst: [0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5],
    post_roll: [0.3, 0.5, 0.75, 1, 1.5, 2, Infinity],
    pre_roll: [0, 0.1, 0.2, 0.3, 0.5, 0.75, 1],
    min_speech: [0.05, 0.1, 0.2, 0.3, 0.5, 1],
  },
  /** The widest timing, "0.75 s". */
  value_width = 6;
/** A timing on the options line; whole pause, `Infinity`, reads "pause". */
const lineText = (v: number) => (v === Infinity ? "pause" : `${v} s`);
/** A timing in its menu. */
const menuText = (v: number) => (v === Infinity ? "whole pause" : `${v} s`);
/** The filter's state on the options line, short enough for 80 columns. */
const filter_labels: Record<FilterState | "switching…", string> = {
  on: "on",
  off: "off",
  "not installed": "missing",
  "switching…": "switching…",
};
/** The help overlay: each setting, and how it changes what becomes text. */
const help_entries: [string, string][] = [
  [
    "threshold",
    "How loud a sound must be to count as speech: the bar on the meter, changed with + and - or the mouse wheel (in the reading view, only above the line under the options; below it, it scrolls). Raise it in a noisy room; lower it when quiet words are missed. Changed during a recording, it lasts until the recording stops; every recording starts from the standard value.",
  ],
  [
    "gauge",
    "Press t and stay quiet for 10 s while the music plays: the threshold moves to just above it, for this session. It never goes below 44, or a lower threshold you had, and warns when the music is about as loud as your speech. Esc cancels. Not during a recording, which has a threshold of its own.",
  ],
  [
    "silence",
    "How long a pause ends an utterance and sends it to Whisper. Shorter types sooner but can split a sentence; longer waits through pauses for thought. The grey line under the meter shows the pause running. A recording has its own, shorter silence: changed during a recording, it is that one, and stopping brings back the dictation silence.",
  ],
  [
    "burst",
    "How long a sound must stay above the threshold to count as speaking again. Shorter peaks, such as music or a click, neither end nor extend the pause.",
  ],
  [
    "post-roll",
    "Audio kept after the last loud stretch, so a quiet sentence ending reaches Whisper; it is also the speech filter's padding. Longer keeps more of a soft ending but sends more background sound, which can become a stray word. Whole pause keeps everything up to the end of the silence window.",
  ],
  [
    "filter",
    "Whisper's speech detection, which skips audio without speech so noise does not become text. Switching it, with f or a click, restarts the Whisper server.",
  ],
  ["pre-roll", "Audio kept from just before the level crossed the threshold, so the first syllable is not cut off."],
  [
    "min speech",
    "How much loud audio an utterance needs; anything shorter, such as a cough or a door, is dropped before Whisper.",
  ],
  [
    "record",
    "r writes what is said to a transcript file, after asking for its file name; r again pauses and resumes, and R stops. A recording mutes dictation while it runs, and stopping puts the mute back as it was; press m to dictate too. v shows it as a conversation, one block per speaker turn.",
  ],
  [
    "",
    "Click an option to change it. Changes last for this session; voice.json holds the defaults. An utterance is cut at 30 s, as Whisper hears 30 s at a time; while recording, at max_chunk (10 s unless voice.json sets it).",
  ],
];
let plain = "",
  strong = "",
  text = "",
  muted = "",
  quiet = "",
  accent = "",
  accentBold = "",
  warm = "",
  hot = "",
  line = "",
  focused = "",
  mark = "",
  /** The note in the title: three close greens while voice works. */
  listening_note = "",
  recording_note = "",
  transcribing_note = "",
  hotBold = "",
  /** Each meter cell's fill color, and the same dimmed while the level is
   * under the threshold; the grey ones, at the same brightness, while muted. */
  gradient: string[] = [],
  dimmed: string[] = [],
  grey_gradient: string[] = [],
  grey_dimmed: string[] = [];
palette.derived(() => {
  plain = new Style({ bg: "bg" }).sgr();
  const stops = meter_stops.map(t => palette.colors[t]),
    cell = (i: number) => {
      // Where cell i falls between two stops, as a percentage of the way.
      const t = (i * (stops.length - 1) * 100) / (meter_cells - 1),
        from = Math.min(stops.length - 2, Math.floor(t / 100));
      return palette.mix(stops[from], stops[from + 1], t - from * 100);
    },
    grey = ([r, g, b]: palette.Rgb): palette.Rgb => {
      const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      return [y, y, y];
    },
    cells = (color: (i: number) => palette.Rgb) =>
      Array.from({ length: meter_cells }, (_, i) => plain + palette.fgRgb(color(i)));
  gradient = cells(cell);
  dimmed = cells(i => palette.mix(cell(i), palette.colors.bg, 55));
  grey_gradient = cells(i => grey(cell(i)));
  grey_dimmed = cells(i => palette.mix(grey(cell(i)), palette.colors.bg, 55));
  mark = new Style({ fg: "warm", bg: "bg", bold: true }).sgr();
  const green = palette.colors.accent;
  listening_note = plain + "\x1b[1m" + palette.fgRgb(palette.mix(green, palette.colors.bg, palette.note_fade));
  recording_note = plain + "\x1b[1m" + palette.fgRgb(green);
  transcribing_note = plain + "\x1b[1m" + palette.fgRgb(palette.mix(green, palette.colors.strong, 35));
  hotBold = new Style({ fg: "hot", bg: "bg", bold: true }).sgr();
  strong = new Style({ fg: "strong", bg: "bg", bold: true }).sgr();
  text = new Style({ fg: "text", bg: "bg" }).sgr();
  muted = new Style({ fg: "muted", bg: "bg" }).sgr();
  quiet = new Style({ fg: "faint", bg: "bg" }).sgr();
  accent = new Style({ fg: "accent", bg: "bg" }).sgr();
  accentBold = new Style({ fg: "accent", bg: "bg", bold: true }).sgr();
  warm = new Style({ fg: "warm", bg: "bg" }).sgr();
  hot = new Style({ fg: "hot", bg: "bg" }).sgr();
  line = new Style({ fg: "line", bg: "bg" }).sgr();
  focused = new Style({ fg: "strong", bg: "selected", bold: true }).sgr();
});

export type FilterState = "on" | "off" | "not installed";
export type Options = {
  device: string;
  model: string;
  threshold: number;
  /** Whether the speech filter runs, and the times that start and end an utterance. */
  filter: FilterState;
  timing: Timing;
  /** Turns the speech filter on or off, which restarts the Whisper server. */
  toggleFilter: () => Promise<FilterState>;
  /** A live timing went to `seconds`; never saved. */
  setTiming: (name: keyof Timing, seconds: number) => void;
  notices: string[];
  /** The live threshold went to `pct`; never saved. */
  setThreshold: (pct: number) => void;
  listDevices: () => Promise<{ devices: Device[]; notice?: string }>;
  switchDevice: (device: Device) => void;
  /** Ends corgi-voice; with a recording, the first call waits for its transcript. */
  quit: () => void;
  /** Transcript recording, when it is offered. */
  recorder?: Recorder;
  /** The values in effect, read for drawing instead of `threshold` and `timing`. */
  tuning?: Tuning;
  /** The transcript folder relative paths resolve against. */
  folder?: string;
  /** The folder the prompt shows as `~/`; `$HOME` by default. */
  home?: string;
  /** The file a typed transcript path stands for, relative ones in `folder`, or why it is refused. */
  resolveName?: (name: string, folder: string) => { path: string } | { error: string };
  /** The clock a gauged threshold's glide runs on, in ms; `Date.now` by default. */
  now?: () => number;
  /** Starts recording into a resolved file. */
  startRecording?: (path: string) => { path: string } | { error: string };
  stopRecording?: () => void;
};
type Picker = { devices: Device[]; choice: number; loading: boolean; notice?: string };
/** A timing's dropdown, opened by a click on it, below its value at `y`, `x`. */
type Menu = { name: keyof Timing; values: number[]; choice: number; y: number; x: number };

/** What a problem means for the user, and the fix. */
export function problem(
  session: VoiceSession,
  app = process.env.TERM_PROGRAM,
  platform = process.platform,
): string | null {
  switch (session.unavailable) {
    case "mic_denied":
      return platform === "darwin"
        ? `Microphone access denied: allow ${app || "your terminal"} in System Settings › Privacy & Security › Microphone`
        : "Microphone access denied";
    case "mic_busy":
      return "The microphone is in use by another program";
    case "mic_missing":
      return "No microphone found: press d to pick another";
    case "server_down":
      return "The Whisper server stopped: press f for a fresh one, or restart corgi-voice";
    default:
      return null;
  }
}
/** Points a local `corgi` command that cannot talk to the running Corgi
 * (another build) to the setting that fixes it (FR-011). */
const corgi_hint = '; set "corgi" in voice.json to the corgi your Corgi runs';
/** Whether the reason comes from the local machine's `corgi` failing in a way
 * only a mismatched build does: an explicit mismatch pattern, or output
 * without viewers. Remote machines' reasons never get the hint. */
function mismatched(session: VoiceSession): boolean {
  const reason = session.reason;
  return session.source === "local" && !!reason && (session.why === "not_understood" || isMismatch(reason));
}
/** The session's reason, with the hint when it is a mismatched local corgi's. */
function hinted(session: VoiceSession): string | null {
  return mismatched(session) ? session.reason + corgi_hint : session.reason;
}
/** What stands between the window and Corgi, if anything (FR-008). */
function linkStatus(session: VoiceSession): string | null {
  switch (session.link_state) {
    case "connecting":
      return "Asking Corgi for its viewers…";
    case "lost":
      // The poller asks again at its idle pace by itself: nobody speaks to a lost link.
      return `${hinted(session) ?? "Corgi unreachable"}; retrying every 5 s`;
    default:
      return null;
  }
}
/** The mode: MUTED or Listening (a voice that cannot listen counts as
 * muted). The note in the title adds whether Corgi answers and has a viewer,
 * and what speech is doing. */
export function mode(s: VoiceSession): {
  note: string;
  style: string;
  /** Whether the mode is MUTED, which the meter greys for. */
  muted: boolean;
  label: string;
  label_style: string;
} {
  const off = { muted: true, label: "MUTED", label_style: hotBold };
  // The one rule for MUTED, shared with the control channel's state.
  if (shownMuted(s)) return s.available ? { note: "♫", style: muted, ...off } : { note: "○", style: warm, ...off };
  const on = { muted: false, label: "Listening", label_style: strong };
  // Nowhere for text to go: grey until Corgi answers with a viewer.
  if (s.link_state !== "connected" || !s.viewer) return { note: "♫", style: muted, ...on };
  if (s.recording) return { note: "♫", style: recording_note, ...on };
  if (s.transcribing) return { note: "♫", style: transcribing_note, ...on };
  return { note: "♫", style: listening_note, ...on };
}
/** How long the text took once speech ended: transcription plus delivery. */
function latency(u: Utterance): string | null {
  const { transcribe_ms, deliver_ms } = u.timings;
  if (transcribe_ms === undefined || deliver_ms === undefined) return null;
  const ms = transcribe_ms + deliver_ms;
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}
type Row = { glyph: string; style: string; label: string; time: string; latency: string | null };
/** A gauge's history row: the threshold it set, with any warning, or why it stayed. */
export function gaugeRow(g: GaugeRow): Row {
  const change = `threshold ${Math.round(g.old)} → ${Math.round(g.threshold)}`,
    stays = `threshold stays ${Math.round(g.old)}`,
    [style, label] = ((): [string, string] => {
      switch (g.outcome) {
        case "applied":
          return [text, `${change} (gauged)`];
        case "applied_quiet_speech":
          return [warm, `${change} (gauged; music ≈ your speech, turn it down)`];
        case "no_speech_to_compare":
          return [text, `${change} (gauged; no speech yet to compare)`];
        case "too_loud":
          return [warm, `${stays} (music too loud to gauge)`];
        case "mic_failed":
          return [hot, `${stays} (gauge stopped: microphone failed)`];
      }
    })();
  return { glyph: "┃", style, label, time: clock(g.at), latency: null };
}
/** The meter cell of the threshold marker for `pct`. */
const markerCell = (pct: number) => Math.min(meter_cells - 1, Math.round((pct / 100) * meter_cells));
/** The history: what was said, the gauges, the recording's notices and the
 * session's own rows (a mute from outside), in time order. */
function historyRows(
  history: Utterance[],
  recorder: Recorder | undefined,
  gauges: GaugeRow[] = [],
  events: SessionEvent[] = [],
): Row[] {
  const said = history.map(u => ({ at: u.captured_at, row: row(u) })).filter(r => r.row !== null),
    notes = [
      ...gauges.map(g => ({ at: g.at, row: gaugeRow(g) })),
      ...events.map(e => ({ at: e.at, row: { glyph: "○", style: quiet, label: e.text, time: clock(e.at), latency: null } })),
      ...(recorder?.notices ?? []).map(n => ({
      at: n.at,
      row: {
        glyph: n.kind === "error" ? "✗" : "○",
        style: n.kind === "error" ? warm : quiet,
        label: n.text,
        time: clock(n.at),
        latency: null,
      },
    })),
    ].sort((a, b) => a.at - b.at);
  if (!notes.length) return said.map(r => r.row!);
  const out: Row[] = [];
  let i = 0,
    j = 0;
  while (i < said.length || j < notes.length)
    out.push(j >= notes.length || (i < said.length && said[i].at <= notes[j].at) ? said[i++].row! : notes[j++].row);
  return out;
}
/** One history row: a status glyph, when it was said, how long it took, what
 * was said, and what became of it. */
export function row(u: Utterance): Row | null {
  const line = describe(u);
  return line && { ...line, time: clock(u.captured_at), latency: latency(u) };
}
function describe(u: Utterance): { glyph: string; style: string; label: string } | null {
  const said = u.text ?? "";
  switch (u.status) {
    // Speech in progress shows in the title, not as rows that come and go.
    case "recording":
    case "transcribing":
      return null;
    case "delivering":
      return { glyph: "→", style: muted, label: said };
    case "delivered":
      return { glyph: "✓", style: text, label: said };
    case "failed":
      return { glyph: "✗", style: warm, label: `${said ? said + " · " : ""}failed: ${u.reason}` };
    case "discarded":
      return { glyph: "○", style: quiet, label: `discarded (${u.reason})` };
    case "recorded":
      // Written; typed or not, unless the typing got no answer and may have
      // been. Muted is what a recording does by itself, so the mark says
      // enough; anything else not typed gets its reason.
      return {
        glyph: "●",
        style: muted,
        label:
          !u.maybe_typed && u.untyped === "muted"
            ? said
            : `${said} · ${u.maybe_typed ? "recorded" : "recorded, not typed"} (${u.reason})`,
      };
    // Muting drops what was said on purpose; it needs no row.
    case "muted":
    case "dropped":
      return null;
  }
}
/** A rounded box, blank inside, with `title` in its top edge. */
function box(
  at: (y: number, x: number) => string,
  top: number,
  left: number,
  width: number,
  height: number,
  title: string,
): string {
  let out =
    at(top, left) +
    line +
    "╭─ " +
    strong +
    title +
    line +
    " " +
    "─".repeat(Math.max(0, width - 5 - title.length)) +
    "╮";
  for (let y = 1; y < height - 1; y++)
    out += at(top + y, left) + line + "│" + plain + " ".repeat(width - 2) + line + "│";
  return out + at(top + height - 1, left) + "╰" + "─".repeat(width - 2) + "╯" + reset;
}

export class VoiceUi {
  threshold: number;
  timing: Timing;
  filter: FilterState | "switching…";
  /** History rows scrolled back from the newest. */
  scroll = 0;
  picker: Picker | null = null;
  menu: Menu | null = null;
  /** The help overlay, and how far it is scrolled when it does not fit. */
  help: { scroll: number } | null = null;
  /** The recording's file prompt, while open. */
  prompt: FilePrompt | null = null;
  /** The folder of the last recording this run started; the next prompt opens there (FR-007a). */
  private last_folder: string | null = null;
  /** Quitting waits for the transcript to be finished. */
  finishing = false;
  /** The reading view, while open: the first line it shows, or null while it
   * follows the newest, and how many blocks there were when it stopped following. */
  reading: { top: number | null; seen: number } | null = null;
  /** The answer to the last key, until the next one. */
  private flash: string | null = null;
  private reader = new Reading();
  /** The reading view's last frame, which its scroll keys and its scroll bar
   * move through: its lines, the rows it had from row `top`, and the bar's column. */
  private reading_area = { lines: 0, height: 1, top: 0, bar_x: 0 };
  /** While the scroll bar is dragged, the row of its thumb the pointer holds. */
  private grab: number | null = null;
  device: string;
  /** What a click does, and where, from the last frame: the note and the mode
   * mute or unmute, an option opens its menu or switches. */
  private hits: { y: number; x: number; width: number; act: () => void; mute?: boolean }[] = [];
  /** The marker's glide to a gauged threshold, and the gauge rows already taken. */
  private glide: { from: number; to: number; started: number } | null = null;
  private gauges_seen: number;
  /** The reasons whose voice.json hint went to the history already. */
  private hinted = new Set<string>();
  private now: () => number;
  constructor(
    readonly session: VoiceSession,
    private opts: Options,
  ) {
    this.threshold = opts.threshold;
    this.timing = { ...opts.timing };
    this.filter = opts.filter;
    this.device = opts.device;
    this.gauges_seen = session.gauges.length;
    this.now = opts.now ?? Date.now;
  }
  /** A gauged threshold applies at once; the marker glides there. A
   * mismatched local corgi's hint is noted in the history. */
  private sync(): void {
    const gauges = this.session.gauges;
    for (const g of gauges.slice(this.gauges_seen))
      if (g.outcome !== "too_loud" && g.outcome !== "mic_failed") {
        this.threshold = g.threshold;
        this.glide = { from: g.old, to: g.threshold, started: this.now() };
      }
    this.gauges_seen = gauges.length;
    // The hint goes to the history once per reason, not with every poll.
    const s = this.session;
    if (mismatched(s) && !this.hinted.has(s.reason!)) {
      this.hinted.add(s.reason!);
      this.opts.recorder?.notice("error", s.reason + corgi_hint);
    }
  }
  /** The glide's marker cell and the number `T:` counts through, a cell
   * every 50 ms; null once it is over. */
  private glided(): { cell: number; value: number } | null {
    const g = this.glide;
    if (!g) return null;
    const from = markerCell(g.from),
      to = markerCell(g.to),
      steps = Math.abs(to - from),
      done = Math.floor((this.now() - g.started) / gauge_glide_ms);
    if (done >= steps) {
      this.glide = null;
      return null;
    }
    return { cell: from + Math.sign(to - from) * done, value: Math.round(g.from + ((g.to - g.from) * done) / steps) };
  }
  /** The frame for a `cols` × `rows` screen, from a clear one. */
  draw(cols: number, rows: number): string {
    const at = (y: number, x: number) => `\x1b[${y + 1};${x + 1}H`,
      s = this.session,
      tuning = this.opts.tuning,
      recording = this.opts.recorder?.current?.state ?? null;
    if (tuning) {
      this.threshold = tuning.threshold;
      this.timing = { ...tuning.timing };
    }
    this.sync();
    let frame = "";
    for (let y = 0; y < rows; y++) frame += at(y, 0) + plain + " ".repeat(cols);
    const put = (y: number, x: number, style: string, value: string, room = cols - x) => {
      if (y < 0 || y >= rows || room <= 0) return 0;
      const shown = ellipsis(spaced(value), room);
      frame += at(y, x) + style + shown + reset;
      return displayWidth(shown);
    };
    if (cols < min_cols || rows < 14) {
      put(0, 0, text, "Make this window bigger for voice mode.");
      return frame;
    }
    // Title: a note for the mode that a click mutes or unmutes, then the name.
    const state = mode(s),
      mute = () => this.session.setMuted(!this.session.muted);
    this.hits = [{ y: 0, x: 0, width: 3, act: mute, mute: true }];
    put(0, 1, state.style, state.note);
    put(0, 3, strong, "Corgi Voice");
    frame += at(1, 0) + line + "─".repeat(cols) + reset;
    // A table of two columns: the first holds the meters, the second starts after them.
    const second = 1 + label_width + column_width + 2,
      cell = (y: number, label: string, value: string, style: string, x = 1, room = column_width) => {
        put(y, x, muted, label);
        return put(y, x + label_width, style, value, Math.min(room, cols - 1 - x - label_width));
      };
    // Where the next text goes: the focused pane's name, much as its tab shows it.
    cell(2, "Target:", target(s), s.viewer ? accent : muted);
    cell(3, "Device:", this.device, accent);
    if (cols > second + label_width) {
      const right = cols - 1 - second - label_width;
      cell(2, "Model:", this.opts.model, strong, second, right);
      const shown = cell(3, "Mode:", state.label, state.label_style, second, right);
      this.hits.push({ y: 3, x: second + label_width, width: shown, act: mute, mute: true });
      const after = second + label_width + shown;
      if (recording === "running") put(3, after, hotBold, "  ● REC");
      else if (recording === "paused") put(3, after, warm, "  ⏸ paused");
    }
    // The level in braille dots, a quarter cell at a time, dimmed while it is
    // under the threshold, which is a solid warm bar. Grey while muted. While
    // a gauge listens, a tick marks the loudest it heard and `T:` the seconds
    // left; then the marker glides to the new threshold, `T:` counting along.
    const g = s.gauge,
      glide = this.glided(),
      filled = (s.level / 100) * meter_cells,
      threshold = glide ? glide.cell : markerCell(this.threshold),
      tick = g ? Math.min(meter_cells - 1, Math.floor((g.loudest / 100) * meter_cells)) : -1,
      loud = s.level >= this.threshold,
      colors = state.muted ? (loud ? grey_gradient : grey_dimmed) : loud ? gradient : dimmed,
      shown_t = g
        ? `${Math.ceil((gauge.listen_frames - g.frames.length) / (gauge.listen_frames / gauge.listen_seconds))}s`
        : String(Math.round(glide?.value ?? this.threshold)).padStart(2, "0");
    put(meter_row, 1, muted, "Level:");
    frame += at(meter_row, 1 + label_width);
    for (let i = 0; i < meter_cells; i++) {
      const quarters = Math.min(4, Math.floor(Math.max(0, filled - i) * 4));
      frame +=
        i === threshold ? mark + "┃" : i === tick ? strong + "│" : (quarters ? colors[i] : plain) + fills[quarters];
    }
    frame += plain + "  " + mark + `T:${shown_t}` + reset;
    // Under the meter, a thin line in the separators' grey grows while a pause
    // runs toward the end of the utterance; during a gauge the corgi sniffs
    // along there, its nose under the cell it has reached.
    const paused = Math.round(s.pause * meter_cells);
    if (g) {
      const corgi = gaugeScene(meter_cells, g.progress, g.frames.length * 20);
      put(pause_row, 1 + label_width + corgi.x - gauge_nose, muted, corgi.sprite);
    } else if (paused) frame += at(pause_row, 1 + label_width) + line + "─".repeat(paused) + reset;
    // The options, a click away: each opens a menu of values, and the filter switches.
    put(options_row, 1, muted, "Options:");
    let x = 1 + label_width;
    for (let c = 0; c < option_columns; c++) {
      const column = option_lines.map(l => l[c]).filter(o => o !== undefined),
        name_width = Math.max(...column.map(o => option_names[o].length)) + 1;
      option_lines.forEach((l, i) => {
        const o = l[c];
        if (!o) return;
        const y = options_row + i;
        put(y, x, muted, option_names[o]);
        const at = x + name_width,
          shown =
            o === "filter"
              ? put(
                  y,
                  at,
                  this.filter === "not installed" ? warm : this.filter === "on" ? strong : muted,
                  filter_labels[this.filter],
                )
              : put(y, at, strong, lineText(this.timing[o]));
        this.hits.push({
          y,
          x,
          width: at - x + shown,
          act: () => (o === "filter" ? void this.switchFilter() : this.openMenu(o, y + 1, at - 2)),
        });
      });
      // Columns only the first line has sit a cell closer, so the filter's state fits 80 columns.
      x += name_width + value_width + (c < option_lines[1].length ? 3 : 2);
    }
    frame += at(history_top - 1, 0) + line + "─".repeat(cols) + reset;
    // What stands in the way, if anything, and the notices; then the history, newest at the bottom.
    const status = this.status(),
      notices: [string, string][] = [
        ...(status ? [status] : []),
        ...this.opts.notices.slice(0, 3).map(n => [warm, n] as [string, string]),
      ];
    notices.forEach(([style, n], i) => put(history_top + i, 1, style, n, cols - 3));
    const top = history_top + notices.length,
      height = Math.max(0, rows - 2 - top),
      contributions = this.opts.recorder?.current?.turns.contributions;
    // The reading view goes with the recording.
    if (!contributions) this.reading = null;
    if (this.reading && contributions) {
      // Each block behind its gutter bar, newest at the bottom.
      const r = this.reading,
        lines = this.reader.lines(contributions, cols - 2),
        max = Math.max(0, lines.length - height);
      if (r.top !== null && r.top >= max) r.top = null;
      const first = r.top ?? max;
      this.reading_area = { lines: lines.length, height, top, bar_x: cols - 1 };
      if (!lines.length) put(top, 1, quiet, "Nothing is written yet; what is recorded shows here.");
      lines.slice(first, first + height).forEach((l, i) => {
        if (!l.bar) return;
        put(top + i, 1, l.bar === "warm" ? warm : accent, "▌");
        put(top + i, 3, l.kind === "time" ? muted : text, l.text, cols - 4);
      });
      const bar = thumb(height, lines.length, first);
      if (bar) for (let i = 0; i < bar.len; i++) frame += at(top + bar.start + i, cols - 1) + muted + "┃" + reset;
    } else {
      const shown = historyRows(s.history, this.opts.recorder, s.gauges, s.events);
      this.scroll = Math.max(0, Math.min(this.scroll, shown.length - height));
      const last = shown.length - this.scroll,
        first = Math.max(0, last - height);
      if (!shown.length) put(top, 1, quiet, "Say something; what is heard shows here.");
      shown.slice(first, last).forEach((r, i) => {
        put(top + i, 1, r.style, r.glyph);
        let x = 3 + put(top + i, 3, quiet, r.time + " ");
        if (r.latency) x += put(top + i, x, quiet, `(${r.latency}) `);
        put(top + i, x, r.style, r.label, cols - 2 - x);
      });
      // No scroll bar: the history is a log, scrolled with the keys.
    }
    // The keys, most needed first; those that do not fit are left out whole.
    frame += at(rows - 1, 1);
    let room = cols - 2;
    // Scrolled up in the reading view: the blocks that came meanwhile.
    const below =
      this.reading?.top != null && contributions ? `${contributions.length - this.reading.seen} new below · G` : null;
    // Padded to "unmute", so the keys after it never shift.
    const mute_key: [string, string] = ["m", (s.muted ? "unmute" : "mute").padEnd(6)];
    for (const [key, what] of g
      ? [mute_key, ["esc", "cancel"], ["?", "help"]]
      : [
      mute_key,
      ["q", "quit"],
      ...(this.opts.recorder && (recording || this.canStart)
        ? [["r", recording === "running" ? "pause " : recording === "paused" ? "resume" : "record"]]
        : []),
      ...(recording ? [["R", "stop"]] : []),
      ...(recording ? [["v", this.reading ? "back" : "read"]] : []),
      ...(below ? [["", below]] : []),
      ["?", "help"],
      ["+ -", "threshold"],
      ["t", "gauge"],
      ["f", "filter"],
      ["d", "device"],
      ["j k", this.reading ? "scroll" : "history"],
    ]) {
      const width = key ? key.length + what.length + 5 : displayWidth(what) + 2;
      if (width > room) break;
      room -= width;
      frame += key ? `${palette.keycap} ${key} ${reset}${quiet} ${what}  ${reset}` : `${accent}${what}  ${reset}`;
    }
    if (this.picker) frame += this.drawPicker(cols, rows, at);
    if (this.menu) frame += this.drawMenu(cols, rows, at);
    if (this.help) frame += this.drawHelp(cols, rows, at);
    if (this.prompt) frame += this.prompt.draw(cols, rows, at);
    return frame;
  }
  /** The status line: what stands in the way, if anything, and its style. */
  private status(): [string, string] | null {
    const s = this.session,
      error = this.opts.recorder?.current ? null : this.opts.recorder?.error;
    if (this.finishing) return [warm, "Finishing transcript…"];
    if (this.flash) return [muted, this.flash];
    const blocked = problem(s) ?? linkStatus(s);
    if (blocked) return [s.available && s.link_state !== "lost" ? muted : warm, blocked];
    if (error) return [warm, `Cannot write the transcript: ${error}`];
    if (!s.viewer)
      return s.reason && s.why !== null && s.why !== "no_viewer"
        ? [warm, `${hinted(s)}; nothing is typed until Corgi answers`]
        : [muted, "No Corgi window is attached; nothing is typed until one is"];
    return null;
  }
  /** r: the transcript prompt without a recording, else pause or resume. */
  private record(): void {
    const recorder = this.opts.recorder;
    // Quitting is finishing the transcript; nothing new starts.
    if (!recorder || this.finishing) return;
    switch (recorder.current?.state) {
      case "running":
        return recorder.pause();
      case "paused":
        return recorder.resume();
      default: {
        if (!this.canStart) return;
        // The prompt opens where the last recording of this run went (FR-007a);
        // relative paths resolve against the transcript folder.
        const folder = this.opts.folder ?? process.cwd();
        this.prompt = new FilePrompt({
          folder,
          start: this.last_folder ?? undefined,
          home: this.opts.home,
          resolve: this.opts.resolveName!,
        });
      }
    }
  }
  /** A key for the file prompt: Enter records into the file it names, unless
   * that is refused (its note says why); Esc cancels; Ctrl+C quits, making no
   * file. Only a recording that started moves the next prompt's folder. */
  private promptKey(key: Key): void {
    const p = this.prompt!;
    switch (p.key(key)) {
      case "cancel":
        this.prompt = null;
        return;
      case "quit":
        this.prompt = null;
        return this.opts.quit();
      case "accept": {
        const where = p.resolve();
        if ("error" in where) return;
        this.prompt = null;
        // An open error shows in the status line and the history.
        const started = this.opts.startRecording?.(where.path);
        if (started && "path" in started) this.last_folder = dirname(started.path);
        return;
      }
    }
  }
  /** A new recording needs a name resolved and a way to start it. */
  private get canStart(): boolean {
    return !!(this.opts.resolveName && this.opts.startRecording);
  }
  private drawHelp(cols: number, rows: number, at: (y: number, x: number) => string): string {
    const width = Math.min(cols - 4, 78),
      name_width = 12,
      lines = help_entries.flatMap(([name, what], i) => [
        ...(i ? [{ name: "", text: "" }] : []),
        ...wrap(what, width - 4 - name_width).map((text, j) => ({ name: j ? "" : name, text })),
      ]),
      height = Math.min(rows - 2, lines.length + 4),
      room = height - 4,
      h = this.help!;
    h.scroll = Math.max(0, Math.min(h.scroll, lines.length - room));
    const left = Math.floor((cols - width) / 2),
      top = Math.floor((rows - height) / 2);
    let out = box(at, top, left, width, height, "Options");
    lines.slice(h.scroll, h.scroll + room).forEach((l, i) => {
      out += at(top + 1 + i, left + 2) + accent + l.name.padEnd(name_width) + text + l.text + reset;
    });
    const more = lines.length > room ? "↑↓ scroll  " : "";
    out += at(top + height - 2, left + 2) + quiet + ellipsis(`${more}? or esc close`, width - 4) + reset;
    return out;
  }
  private helpKey(key: Key): void {
    const h = this.help!;
    if (key.kind === "up" || (key.kind === "text" && key.text === "k")) h.scroll = Math.max(0, h.scroll - 1);
    else if (key.kind === "down" || (key.kind === "text" && key.text === "j")) h.scroll++;
    else if (
      key.kind === "esc" ||
      key.kind === "cancel" ||
      key.kind === "enter" ||
      key.kind === "click" ||
      (key.kind === "text" && (key.text === "?" || key.text === "q"))
    )
      this.help = null;
  }
  /** The menu's box, kept on screen: its top-left corner and size. */
  private menuBox(cols: number, rows: number) {
    const m = this.menu!,
      width = Math.max(...m.values.map(v => menuText(v).length)) + 6,
      height = Math.min(rows, m.values.length + 2);
    return {
      top: Math.max(0, Math.min(m.y, rows - height)),
      left: Math.max(0, Math.min(m.x, cols - width)),
      width,
      height,
    };
  }
  private drawMenu(cols: number, rows: number, at: (y: number, x: number) => string): string {
    const m = this.menu!,
      { top, left, width, height } = this.menuBox(cols, rows);
    let out = at(top, left) + line + "╭" + "─".repeat(width - 2) + "╮";
    m.values.slice(0, height - 2).forEach((v, i) => {
      const label = (i === m.choice ? "❯ " : "  ") + menuText(v);
      out +=
        at(top + 1 + i, left) +
        line +
        "│" +
        (i === m.choice ? focused : text) +
        " " +
        label.padEnd(width - 3) +
        line +
        "│";
    });
    out += at(top + height - 1, left) + "╰" + "─".repeat(width - 2) + "╯" + reset;
    this.menuArea = { top, left, width, height };
    return out;
  }
  private menuArea = { top: 0, left: 0, width: 0, height: 0 };
  private openMenu(name: keyof Timing, y: number, x: number): void {
    const now = this.timing[name],
      values = [...new Set([...choices[name], now])].sort((a, b) => a - b);
    this.menu = { name, values, choice: values.indexOf(now), y, x };
  }
  private choose(i: number): void {
    const m = this.menu!;
    this.menu = null;
    this.timing[m.name] = m.values[i];
    this.opts.setTiming(m.name, m.values[i]);
  }
  private menuKey(key: Key): void {
    const m = this.menu!,
      n = m.values.length;
    if (key.kind === "esc" || key.kind === "cancel" || (key.kind === "text" && key.text === "q")) this.menu = null;
    else if (key.kind === "up") m.choice = (m.choice + n - 1) % n;
    else if (key.kind === "down") m.choice = (m.choice + 1) % n;
    else if (key.kind === "enter") this.choose(m.choice);
    else if (key.kind === "click") {
      // A click on a value picks it; anywhere else closes the menu.
      const { top, left, width, height } = this.menuArea,
        i = key.y - top - 1;
      if (key.x > left && key.x < left + width - 1 && i >= 0 && i < Math.min(n, height - 2)) this.choose(i);
      else this.menu = null;
    }
  }
  private drawPicker(cols: number, rows: number, at: (y: number, x: number) => string): string {
    const p = this.picker!,
      lines = p.loading
        ? ["Listing microphones…"]
        : p.devices.map((d, i) => `${i === p.choice ? "❯" : " "} ${spaced(d.label)}`),
      width = Math.min(cols - 4, Math.max(36, ...lines.map(l => displayWidth(l) + 4))),
      height = Math.min(rows - 4, lines.length + (p.notice ? 5 : 4)),
      left = Math.floor((cols - width) / 2),
      top = Math.floor((rows - height) / 2);
    let out = box(at, top, left, width, height, "Microphone");
    // The list scrolls so the chosen device stays in view.
    const visible = height - 3,
      first = p.loading ? 0 : Math.max(0, p.choice - visible + 1);
    lines.slice(first, first + visible).forEach((l, i) => {
      const chosen = !p.loading && first + i === p.choice;
      out += at(top + 1 + i, left + 2) + (chosen ? focused : text) + ellipsis(l, width - 4) + reset;
    });
    if (p.notice) out += at(top + height - 3, left + 2) + warm + ellipsis(p.notice, width - 4) + reset;
    out += at(top + height - 2, left + 2) + quiet + ellipsis("↑↓ choose  enter switch  esc close", width - 4) + reset;
    return out;
  }
  input(data: string, rows = process.stdout.rows || 24): void {
    for (const key of keys(data)) this.key(key, rows);
  }
  key(key: Key, rows = 24): void {
    this.flash = null;
    this.sync();
    if (this.prompt) return this.promptKey(key);
    if (this.picker) return this.pickerKey(key);
    if (this.menu) return this.menuKey(key);
    if (this.help) return this.helpKey(key);
    if (this.session.gauge) return this.gaugeKey(key);
    // Letting go ends a drag of the reading view's scroll bar, wherever it happens.
    if (key.kind === "release") return void (this.grab = null);
    if (this.reading && this.readingKey(key)) return;
    const page = Math.max(1, rows - history_top - 3),
      back = (n: number) => void (this.scroll = Math.max(0, this.scroll + n));
    switch (key.kind) {
      case "cancel":
        return this.opts.quit();
      case "pageup":
        return back(page);
      case "pagedown":
        return back(-page);
      case "up":
        return back(1);
      case "down":
        return back(-1);
      case "ctrl":
        // As in vi: half pages with u/d, whole ones with b/f.
        if (key.key === "u") return back(Math.ceil(page / 2));
        if (key.key === "d") return back(-Math.ceil(page / 2));
        if (key.key === "b") return back(page);
        if (key.key === "f") return back(-page);
        return;
      case "click":
        return this.hits.find(h => key.y === h.y && key.x >= h.x && key.x < h.x + h.width)?.act();
      // Outside the reading view the wheel moves the threshold anywhere in the window.
      case "wheel":
        return this.nudge(key.dir);
      case "text":
        switch (key.text) {
          case "q":
            return this.opts.quit();
          case "m":
            return this.session.setMuted(!this.session.muted);
          case "+":
          case "=":
            return this.nudge(1);
          case "-":
          case "_":
            return this.nudge(-1);
          case "d":
            return this.openPicker();
          case "t":
            // Without a microphone the status line already says why.
            if (this.opts.recorder?.current || this.session.startGauge() === "recording")
              this.flash = "The gauge needs the recording stopped: press R; a recording has its own threshold";
            return;
          case "k":
            return back(1);
          case "j":
            return back(-1);
          case "g":
            // The oldest; drawing clamps it.
            return back(Number.MAX_SAFE_INTEGER);
          case "G":
            return void (this.scroll = 0);
          case "f":
            return void this.switchFilter();
          case "?":
            return void (this.help = { scroll: 0 });
          case "r":
            return this.record();
          case "R":
            return this.opts.stopRecording?.();
          case "v":
            if (this.opts.recorder?.current) this.reading = { top: null, seen: 0 };
            else if (this.opts.recorder) this.flash = "The reading view needs a recording: press r";
            return;
        }
    }
  }
  /** The reading view's own keys: closing it and scrolling, as in the
   * history. False for the keys it shares with the voice window. */
  private readingKey(key: Key): boolean {
    const r = this.reading!,
      { lines, height } = this.reading_area,
      page = Math.max(1, height),
      half = Math.ceil(page / 2),
      move = (n: number) => {
        const max = Math.max(0, lines - height);
        if (r.top === null) r.seen = this.opts.recorder?.current?.turns.contributions.length ?? 0;
        const to = Math.max(0, (r.top ?? max) + n);
        r.top = to >= max ? null : to;
        return true;
      };
    switch (key.kind) {
      case "esc":
        this.reading = null;
        return true;
      case "up":
        return move(-1);
      case "down":
        return move(1);
      case "pageup":
        return move(-page);
      case "pagedown":
        return move(page);
      case "home":
        return move(-lines);
      case "end":
        r.top = null;
        return true;
      // Below the line under the options the wheel scrolls the conversation,
      // three lines a notch; above it, it moves the threshold, as + and - do.
      case "wheel":
        return key.y >= history_top - 1 && move(key.dir > 0 ? -3 : 3);
      case "click":
        return this.pressBar(key.x, key.y);
      case "drag":
        if (this.grab === null) return false;
        this.dragBar(key.y);
        return true;
      case "ctrl": {
        const n = { u: -half, d: half, b: -page, f: page }[key.key];
        if (n === undefined) return false;
        return move(n);
      }
      case "text":
        switch (key.text) {
          case "v":
            this.reading = null;
            return true;
          case "k":
            return move(-1);
          case "j":
            return move(1);
          case "g":
            return move(-lines);
          case "G":
            r.top = null;
            return true;
        }
    }
    return false;
  }
  /** A press on the reading view's scroll bar: on the thumb it takes hold of
   * it; elsewhere on the bar the thumb jumps there, held by its middle.
   * False for a press anywhere else. */
  private pressBar(x: number, y: number): boolean {
    const { lines, height, top, bar_x } = this.reading_area,
      max = Math.max(0, lines - height),
      bar = thumb(height, lines, this.reading!.top ?? max);
    // The column beside the bar counts too: it is one cell wide.
    if (!bar || x < bar_x - 1 || y < top || y >= top + height) return false;
    const on = y - top - bar.start;
    if (on >= 0 && on < bar.len) this.grab = on;
    else {
      this.grab = Math.floor(bar.len / 2);
      this.dragBar(y);
    }
    return true;
  }
  /** Moves the held thumb so its grabbed row is at `y`, and the view with it. */
  private dragBar(y: number): void {
    const r = this.reading!,
      { lines, height, top } = this.reading_area,
      max = Math.max(0, lines - height),
      bar = thumb(height, lines, r.top ?? max);
    if (!bar || this.grab === null) return;
    const room = height - bar.len,
      start = Math.max(0, Math.min(room, y - top - this.grab)),
      first = room > 0 ? Math.round((start * max) / room) : 0;
    // Leaving the bottom stops following, as scrolling up does.
    if (r.top === null) r.seen = this.opts.recorder?.current?.turns.contributions.length ?? 0;
    r.top = first >= max ? null : first;
  }
  /** While a gauge listens: Esc, q and Ctrl+C cancel it, ? opens the help,
   * m and a click on the note or the mode mute; nothing else acts. */
  private gaugeKey(key: Key): void {
    if (key.kind === "esc" || key.kind === "cancel" || (key.kind === "text" && key.text === "q"))
      this.session.cancelGauge();
    else if (key.kind === "text" && key.text === "m") this.session.setMuted(!this.session.muted);
    else if (key.kind === "text" && key.text === "?") this.help = { scroll: 0 };
    else if (key.kind === "click")
      this.hits.find(h => h.mute && key.y === h.y && key.x >= h.x && key.x < h.x + h.width)?.act();
  }
  private async switchFilter(): Promise<void> {
    if (this.filter === "switching…" || this.filter === "not installed") return;
    this.filter = "switching…";
    this.filter = await this.opts.toggleFilter();
  }
  private nudge(dir: 1 | -1): void {
    this.glide = null;
    // The value in effect now: a recording may have started or stopped since the last frame.
    this.threshold = level.step(this.opts.tuning?.threshold ?? this.threshold, dir);
    this.opts.setThreshold(this.threshold);
  }
  private openPicker(): void {
    const picker: Picker = { devices: [], choice: 0, loading: true };
    this.picker = picker;
    void this.opts.listDevices().then(
      ({ devices, notice }) => {
        Object.assign(picker, { devices, notice, loading: false });
        picker.choice = Math.max(
          0,
          devices.findIndex(d => (this.device === "(default)" ? d.default : d.label === this.device)),
        );
      },
      () => Object.assign(picker, { loading: false, notice: "Could not list microphones" }),
    );
  }
  private pickerKey(key: Key): void {
    const p = this.picker!;
    if (key.kind === "esc" || key.kind === "cancel" || (key.kind === "text" && key.text === "q")) this.picker = null;
    else if (p.loading || !p.devices.length) return;
    else if (key.kind === "up") p.choice = (p.choice + p.devices.length - 1) % p.devices.length;
    else if (key.kind === "down") p.choice = (p.choice + 1) % p.devices.length;
    else if (key.kind === "enter") {
      const device = p.devices[p.choice];
      this.picker = null;
      this.device = device.default ? "(default)" : device.label;
      this.opts.switchDevice(device);
    }
  }
}

/** Runs `ui` in this process's terminal until `stop` resolves, then restores
 * the terminal. Before it takes the terminal, `taken` is handed the way to
 * give it back, for an end that does not come through here: a signal, an
 * uncaught error or an exit, which the caller's cleanup handles. Ctrl+C
 * itself is a key in raw mode, so SIGINT only comes from elsewhere. */
export async function run(ui: VoiceUi, stop: Promise<void>, taken: (restore: () => void) => void): Promise<void> {
  const size = () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
    screen = new Screen(process.stdout);
  let { cols, rows } = size();
  const paint = () => screen.render(frameRows(ui.draw(cols, rows), cols, rows));
  // A read can end inside a key's bytes: the rest waits for the next read,
  // or a moment, since a lone Escape is a key too. A terminal's answer to the
  // background query is held whole and never read as keys.
  const keyFeed = new KeyFeed();
  let flush: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    flush = setTimeout(() => {
      const held = keyFeed.flush();
      if (held) ui.input(held, rows);
      if (keyFeed.waiting) wait();
      paint();
    }, keyFeed.delay());
  };
  const feed = (data: string) => {
    clearTimeout(flush);
    ui.input(keyFeed.push(data), rows);
    if (keyFeed.waiting) wait();
    paint();
  };
  const onData = (data: Buffer) => feed(data.toString("latin1"));
  const onResize = () => {
    ({ cols, rows } = size());
    screen.resize();
    paint();
  };
  // Whatever restores first, the others must not do it again.
  let restored = false,
    timer: ReturnType<typeof setInterval> | undefined;
  const restore = () => {
    if (restored) return;
    restored = true;
    clearInterval(timer);
    clearTimeout(flush);
    process.stdin.off("data", onData);
    process.stdout.off("resize", onResize);
    try {
      screen.restore();
      process.stdin.setRawMode(false);
    } catch {}
    process.stdin.pause();
  };
  taken(restore);
  try {
    // Inside the try: a failure while taking the terminal or in the first
    // frame gives it back as it was.
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", onData);
    process.stdout.on("resize", onResize);
    screen.enter();
    // 20 Hz, the meter's rate; unchanged rows are not written. A timer, and
    // not the session's `change` events: the microphone's level moves with
    // every frame, so nearly every tick has something to draw, and a gauge's
    // progress, the clocks, the microphone list and the filter switch change
    // without an event. Those events are for the control channel, which
    // passes them on to `--watch` and the sidebar icon.
    timer = setInterval(paint, 50);
    paint();
    await stop;
  } finally {
    restore();
  }
}
