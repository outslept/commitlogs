import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { commits, GitLogError, parseLogStream } from "../src/index.js";
import { COMMITTER_EMAIL, DATE, NAME } from "./constants.js";
import { addCommit, collect, gitEnv, runGit, withTempDir } from "./utils.js";

function expectCommitShape(commit: unknown): void {
  expect(commit).toBeInstanceOf(Object);
  const value = commit as Record<string, unknown>;
  expect(Object.keys(value).sort()).toEqual([
    "author",
    "body",
    "commit",
    "committer",
    "subject",
    "tree",
  ]);

  for (const key of ["commit", "tree"]) {
    expect(Object.keys(value[key] as object).sort()).toEqual(["long", "short"]);
  }
  for (const key of ["author", "committer"]) {
    const person = value[key] as Record<string, unknown>;
    expect(Object.keys(person).sort()).toEqual(["date", "email", "name"]);
    expect(person.name).toEqual(expect.any(String));
    expect(person.email).toEqual(expect.any(String));
    expect(person.date).toBeInstanceOf(Date);
  }
  expect(value.subject).toEqual(expect.any(String));
  expect(value.body).toEqual(expect.any(String));
}

test("reads commits from a real repository", async () => {
  await withTempDir(async (dir) => {
    const env = gitEnv(dir);
    runGit(dir, env, ["init", "-q"]);
    addCommit(dir, env, "subject", "line1\x1fline2");

    const [commit, ...rest] = await collect(commits({}, { cwd: dir, env }));

    expect(rest).toHaveLength(0);
    if (commit === undefined) throw new Error("expected a commit");
    expectCommitShape(commit);
    expect(commit.subject).toBe("subject");
    expect(commit.body.trim()).toBe("line1\x1fline2");
    expect(commit.author.name).toBe(NAME);
    expect(commit.committer.email).toBe(COMMITTER_EMAIL);
    expect(commit.author.date.getTime()).toBe(Date.parse(DATE));
  });
});

test("parseLogStream emits the same commits as commits()", async () => {
  await withTempDir(async (dir) => {
    const env = gitEnv(dir);
    runGit(dir, env, ["init", "-q"]);
    addCommit(dir, env, "first");
    addCommit(dir, env, "second");

    const stream = parseLogStream({}, { cwd: dir, env });
    expect(stream.readableObjectMode).toBe(true);
    const fromStream = await collect(stream);
    const fromGenerator = await collect(commits({}, { cwd: dir, env }));

    expect(fromStream).toEqual(fromGenerator);
    expect(fromStream).toHaveLength(2);
    for (const commit of fromStream) expectCommitShape(commit);
  });
});

test("turns camelCase config into git flags and skips falsy values", async () => {
  await withTempDir(async (dir) => {
    const env = gitEnv(dir);
    runGit(dir, env, ["init", "-q"]);
    addCommit(dir, env, "first");
    addCommit(dir, { ...env, GIT_AUTHOR_NAME: "other" }, "second");

    const all = await collect(commits({}, { cwd: dir, env }));
    expect(all.map((commit) => commit.subject)).toEqual(["second", "first"]);

    const limited = await collect(commits({ maxCount: 1 }, { cwd: dir, env }));
    expect(limited.map((commit) => commit.subject)).toEqual(["second"]);

    const byAuthor = await collect(commits({ author: NAME }, { cwd: dir, env }));
    expect(byAuthor.map((commit) => commit.subject)).toEqual(["first"]);

    const reversed = await collect(commits({ reverse: true }, { cwd: dir, env }));
    expect(reversed.map((commit) => commit.subject)).toEqual(["first", "second"]);

    const skipped = await collect(
      commits({ reverse: false, maxCount: null, author: undefined }, { cwd: dir, env }),
    );
    expect(skipped.map((commit) => commit.subject)).toEqual(["second", "first"]);
  });
});

test("stops reading when the loop breaks", async () => {
  await withTempDir(async (dir) => {
    const env = gitEnv(dir);
    runGit(dir, env, ["init", "-q"]);
    addCommit(dir, env, "first");
    addCommit(dir, env, "second");

    let seen = 0;
    for await (const _commit of commits({}, { cwd: dir, env })) {
      seen += 1;
      break;
    }

    expect(seen).toBe(1);
  });
});

test("fails with GitLogError outside a repository", async () => {
  await withTempDir(async (dir) => {
    let caught: unknown;
    try {
      await collect(commits({}, { cwd: dir, env: gitEnv(dir) }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(GitLogError);
    const error = caught as GitLogError;
    expect(error.name).toBe("GitLogError");
    expect(error.exitCode).toBe(128);
    expect(error.stderr).not.toBe("");
    expect(error.message).toContain("exit code 128");
    expect(error.message).toContain(error.stderr);
  });
});

test("passes spawn errors through unchanged", async () => {
  await withTempDir(async (dir) => {
    const emptyDir = join(dir, "empty");
    mkdirSync(emptyDir);
    const env = { ...gitEnv(dir), PATH: emptyDir };

    let caught: unknown;
    try {
      await collect(commits({}, { cwd: dir, env }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(GitLogError);
    expect((caught as NodeJS.ErrnoException).code).toBe("ENOENT");
  });
});

const reserved = [
  "format",
  "pretty",
  "oneline",
  "graph",
  "logSize",
  "showSignature",
  "encoding",
  "output",
  "patch",
  "patchWithStat",
  "patchWithRaw",
  "stat",
  "shortstat",
  "numstat",
  "summary",
  "nameOnly",
  "nameStatus",
  "raw",
  "dirstat",
  "compactSummary",
  "binary",
  "cc",
  "combined",
] as const;

test.each(reserved)("rejects reserved option %s", (key) => {
  expect(() => parseLogStream({ [key]: true })).toThrow(TypeError);
});

test("throws reserved options on the first iteration of commits", async () => {
  await expect(collect(commits({ format: "%H" }))).rejects.toThrow(TypeError);
});
