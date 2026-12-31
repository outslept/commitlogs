/**
 * Runs `git log` and exposes parsed commits as streams.
 * Flags follow https://git-scm.com/docs/git-log.
 */
import { spawn, type SpawnOptions } from "node:child_process";
import { PassThrough, pipeline, type Readable } from "node:stream";
import { createParser, LOG_FORMAT, type Commit } from "./parser.js";

export { fields } from "./parser.js";
export type { Commit } from "./parser.js";

interface GitLogErrorInit {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
}

/**
 * Git exited non-zero or was killed by a signal. Spawn failures such as `ENOENT`
 * surface as the original system error instead.
 */
export class GitLogError extends Error {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  /** Trimmed and capped at 10 KiB. */
  readonly stderr: string;

  constructor(message: string, init: GitLogErrorInit) {
    super(message);
    this.name = "GitLogError";
    this.exitCode = init.exitCode;
    this.signal = init.signal;
    this.stderr = init.stderr;
  }
}

const MAX_STDERR_BYTES = 10 * 1024;

/**
 * Options that add lines, change fields, redirect output, or alter encoding.
 * Checked after camelToKebab, so names are kebab-case.
 * @see https://git-scm.com/docs/git-log
 */
const RESERVED_OPTIONS: ReadonlySet<string> = new Set([
  "format",
  "pretty",
  "oneline",
  "graph",
  "log-size",
  "show-signature",
  "encoding",
  "output",
  "patch",
  "patch-with-stat",
  "patch-with-raw",
  "stat",
  "shortstat",
  "numstat",
  "summary",
  "name-only",
  "name-status",
  "raw",
  "dirstat",
  "compact-summary",
  "binary",
  "cc",
  "combined",
]);

type CliArgValue = string | number | boolean | null | undefined;

/** `spawn` options that this library does not control itself. */
type GitSpawnOptions = Omit<SpawnOptions, "stdio" | "shell">;

function camelToKebab(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

/**
 * `{ maxCount: 5, noMerges: true }` becomes `["--max-count=5", "--no-merges"]`.
 *
 * @throws {TypeError} For options in `RESERVED_OPTIONS`.
 */
function formatArgs(options: Readonly<Record<string, CliArgValue>>): string[] {
  const args: string[] = [];
  for (const [key, value] of Object.entries(options)) {
    if (value === false || value === null || value === undefined) continue;
    const name = camelToKebab(key);
    if (RESERVED_OPTIONS.has(name)) {
      throw new TypeError(`Option "${key}" changes the log output format and is not supported`);
    }
    args.push(value === true ? `--${name}` : `--${name}=${value}`);
  }
  return args;
}

/**
 * Exposes git's stdout. Non-zero exits fail with `GitLogError`; destroying the
 * stream kills git.
 */
function spawnGit(args: readonly string[], options: GitSpawnOptions = {}): Readable {
  const child = spawn("git", [...args], options);

  const output = new PassThrough({
    destroy(error, callback) {
      // Without this, git blocks on a full pipe forever once nobody reads it.
      if (child.exitCode === null && child.signalCode === null) child.kill();
      callback(error);
    },
  });

  const stderrChunks: Buffer[] = [];
  let stderrBytes = 0;
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderrBytes >= MAX_STDERR_BYTES) return;
    stderrChunks.push(chunk);
    stderrBytes += chunk.length;
  });

  // End in `close`, after stderr is drained and the exit status is known.
  child.stdout.pipe(output, { end: false });

  child.on("error", (error) => output.destroy(error));
  child.on("close", (code, signal) => {
    if (output.destroyed) return;
    if (code === 0) {
      output.end();
      return;
    }
    const stderr = Buffer.concat(stderrChunks)
      .subarray(0, MAX_STDERR_BYTES)
      .toString("utf8")
      .trim();
    const reason = signal === null ? `exit code ${code}` : `signal ${signal}`;
    output.destroy(
      new GitLogError(`git log failed (${reason})${stderr === "" ? "" : `: ${stderr}`}`, {
        exitCode: code,
        signal,
        stderr,
      }),
    );
  });

  return output;
}

/** `git log` options as an object: `{ maxCount: 10, noMerges: true }`. */
export type LogConfig = Readonly<Record<string, CliArgValue>>;

/** Options passed to `child_process.spawn`, for example `cwd` or `env`. */
export type LogOptions = GitSpawnOptions;

/**
 * Object-mode stream of parsed commits. Destroying it stops git; failures
 * arrive as `GitLogError`.
 *
 * @throws {TypeError} Synchronously, for options in `RESERVED_OPTIONS`.
 */
export function parseLogStream(config: LogConfig = {}, options: LogOptions = {}): Readable {
  const args = ["log", ...formatArgs(config), "--no-show-signature", `--format=${LOG_FORMAT}`];
  const parser = createParser();
  // pipeline destroys every stream on failure or early close.
  // The consumer sees the error on `parser`.
  pipeline(spawnGit(args, options), parser, () => undefined);
  return parser;
}

/**
 * Typed async generator over `parseLogStream`. Leaving the loop stops git.
 */
export async function* commits(
  config: LogConfig = {},
  options: LogOptions = {},
): AsyncGenerator<Commit, void, undefined> {
  for await (const commit of parseLogStream(config, options)) {
    yield commit;
  }
}
