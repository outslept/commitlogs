import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AUTHOR_EMAIL, COMMITTER_EMAIL, DATE, NAME } from "./constants.js";

export async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of source) items.push(item);
  return items;
}

export async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "git-log-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

export function gitEnv(dir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_CEILING_DIRECTORIES: dirname(dir),
    GIT_AUTHOR_NAME: NAME,
    GIT_AUTHOR_EMAIL: AUTHOR_EMAIL,
    GIT_AUTHOR_DATE: DATE,
    GIT_COMMITTER_NAME: NAME,
    GIT_COMMITTER_EMAIL: COMMITTER_EMAIL,
    GIT_COMMITTER_DATE: DATE,
  };
}

export function runGit(dir: string, env: NodeJS.ProcessEnv, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd: dir, env, stdio: "pipe" });
}

export function addCommit(
  dir: string,
  env: NodeJS.ProcessEnv,
  message: string,
  body?: string,
): void {
  const args = ["-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", message];
  if (body !== undefined) args.push("-m", body);
  runGit(dir, env, args);
}
