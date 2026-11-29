//! Short-lived helper processes on `Bun.spawn`, each bounded by a time, an
//! abort signal or both: a call that runs past its bound (or is aborted)
//! gets SIGTERM, then SIGKILL 200 ms later, and `run` settles only after the
//! process has exited. The signals go to the helper's whole process group, so
//! an `ssh` that `corgi` started dies with it. Each helper runs in a session
//! of its own, without the terminal: ssh asks for a password on `/dev/tty`,
//! not on the pipes it is given, and would take the window's keys.

export type Result = {
  /** Exit code, or null when a signal ended the process. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** The bound ran out (or `signal` aborted) and the process was killed. */
  timedOut: boolean;
};
export type Options = {
  /** Written to the process's stdin, which is then closed. Without it stdin is closed at once. */
  stdin?: string;
  /** The bound, in ms. Left out, only `signal` ends the call: its owner keeps the time. */
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  cwd?: string;
  /** Aborting kills the process as a timeout does. */
  signal?: AbortSignal;
};

const kill_grace_ms = 200;

/** Signals `child`'s process group, which it leads as a detached process; `child` alone if that fails. */
function signal(child: { pid: number; kill(sig: NodeJS.Signals): void }, sig: NodeJS.Signals): void {
  try {
    process.kill(-child.pid, sig);
  } catch {
    child.kill(sig);
  }
}

/** A spawn failure by name, such as `FileNotFound` for a missing program. */
export function spawnError(error: any): Error {
  const name = (
    {
      ENOENT: "FileNotFound",
      ENOTDIR: "NotDir",
      EACCES: "AccessDenied",
      EPERM: "AccessDenied",
      ENOEXEC: "InvalidExe",
      E2BIG: "SystemResources",
      EMFILE: "ProcessFdQuotaExceeded",
      ENFILE: "SystemFdQuotaExceeded",
    } as Record<string, string>
  )[error?.code];
  return name ? Error(name) : error;
}

/** Reads `stream` as it comes, so what arrived is there even when the read is cut short. */
function collect(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder(),
    reader = stream.getReader();
  let text = "";
  const done = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } catch {}
  })();
  return {
    done,
    text: () => text,
    cancel: () => void reader.cancel().catch(() => {}),
  };
}

/** Runs `argv` to completion within `timeoutMs`, or until `signal` aborts.
 * Throws `spawnError(...)` when the program cannot start (`FileNotFound` for
 * a missing one). */
export async function run(argv: string[], opts: Options): Promise<Result> {
  if (opts.signal?.aborted) return { code: null, stdout: "", stderr: "", timedOut: true };
  let child: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">>;
  try {
    child = Bun.spawn(argv, {
      env: (opts.env ?? process.env) as Record<string, string>,
      cwd: opts.cwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      // A new session without a controlling terminal (see the header).
      detached: true,
    });
  } catch (error) {
    throw spawnError(error);
  }
  let timedOut = false,
    exited = false,
    grace: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    // A process that already exited finished in time, whatever its pipes do.
    if (timedOut || exited) return;
    timedOut = true;
    try {
      signal(child, "SIGTERM");
    } catch {}
    grace = setTimeout(() => {
      try {
        signal(child, "SIGKILL");
      } catch {}
    }, kill_grace_ms);
  };
  // The bound and the abort hold from the spawn on, so a child that never
  // reads its input (or an abort while it is written) cannot outlive them.
  const timer = opts.timeoutMs === undefined ? undefined : setTimeout(stop, opts.timeoutMs);
  opts.signal?.addEventListener("abort", stop, { once: true });
  if (opts.signal?.aborted) stop();
  const stdout = collect(child.stdout),
    stderr = collect(child.stderr);
  try {
    if (opts.stdin !== undefined) child.stdin.write(opts.stdin);
    await Promise.race([child.stdin.end(), child.exited]);
  } catch {
    // The process may have exited before reading its input.
  }
  try {
    const code = await child.exited;
    exited = true;
    clearTimeout(timer);
    // A grandchild can keep the pipes open after the process itself is
    // gone; its output is not waited for past a short drain.
    const drain = timedOut ? 50 : 300;
    await Promise.race([Promise.all([stdout.done, stderr.done]), Bun.sleep(drain)]);
    stdout.cancel();
    stderr.cancel();
    return { code: child.signalCode ? null : code, stdout: stdout.text(), stderr: stderr.text(), timedOut };
  } finally {
    clearTimeout(timer);
    // After a timeout the SIGKILL still goes out: the helper may be gone
    // while a child that ignored SIGTERM lives on in its group. A group with
    // a live member keeps its id, and an empty one only throws ESRCH.
    if (!timedOut) clearTimeout(grace);
    opts.signal?.removeEventListener("abort", stop);
  }
}
