# commitlogs

Read `git log` output as typed commit objects in Node.js. `commitlogs` starts git, reads its output as a stream, and gives you one parsed object at a time. It has no dependencies, uses ESM, and includes TypeScript types.

You can stop after a few commits without waiting for the full history. If you leave the loop early, `commitlogs` stops the git process for you.

## Quick start

```ts
import { commits } from "commitlogs";

for await (const commit of commits({ maxCount: 5, noMerges: true })) {
  console.log(commit.commit.short, commit.subject);
  console.log("Author:", commit.author.name, commit.author.date);
}
```

If you `break`, `return`, or throw inside the loop, `commitlogs` stops the git process.

To read another repository, pass `spawn` options as the second argument:

```ts
commits({ since: "2 weeks ago" }, { cwd: "/path/to/repo" });
```

## API

### `commits(config?, options?)`

An async generator that yields `Commit` objects. Use this when you want typed results. Leaving the loop early stops git.

### `parseLogStream(config?, options?)`

Returns a Node.js `Readable` stream in object mode. Use this when you need to pipe commits into other streams. Each item is a plain object with the same shape as `Commit`, but the stream itself is not typed.

Destroying the stream kills git. Failures show up as `error` events on the stream, so `for await` throws them.

> [!NOTE]
> Both functions take the same arguments: `config` for `git log` flags and `options` for `child_process.spawn`.

### Config

`config` holds `git log` options in camelCase. Each key becomes a long flag:

| Config                | Git argument     |
| --------------------- | ---------------- |
| `{ maxCount: 10 }`    | `--max-count=10` |
| `{ noMerges: true }`  | `--no-merges`    |
| `{ author: "alice" }` | `--author=alice` |
| `{ merges: false }`   | _(omitted)_      |

`false`, `null`, and `undefined` are skipped. Numbers and strings become `--name=value`. `true` becomes `--name`.

### Spawn options

`options` is passed to `child_process.spawn`, for example `cwd` or `env`. You cannot set `stdio` or `shell`.

### Blocked options

Some git options change the output layout or send output somewhere else. They would break parsing, so they throw a `TypeError`.

- Format: `format`, `pretty`, `oneline`, `graph`
- Extra output: `logSize`, `showSignature`, `encoding`, `output`
- Diff and stats: `patch`, `patchWithStat`, `patchWithRaw`, `stat`, `shortstat`, `numstat`, `summary`, `raw`, `dirstat`, `compactSummary`, `binary`, `cc`, `combined`
- File names: `nameOnly`, `nameStatus`

`parseLogStream` throws right away. `commits` is a generator, so it throws when you start iterating.

### Errors

If git exits with a non-zero code or is killed by a signal, the stream fails with `GitLogError`:

```ts
import { commits, GitLogError } from "commitlogs";

try {
  for await (const commit of commits({}, { cwd: "/not/a/repo" })) {
    // ...
  }
} catch (error) {
  if (error instanceof GitLogError) {
    console.error(error.exitCode, error.signal, error.stderr);
  }
}
```

`stderr` is capped at 10 KiB. If git cannot start at all, such as when it is not installed, you get the original `spawn` error instead.

## Output

Each commit has this shape:

```ts
interface Commit {
  commit: { long: string; short: string };
  tree: { long: string; short: string };
  author: { name: string; email: string; date: Date };
  committer: { name: string; email: string; date: Date };
  subject: string;
  body: string;
}
```

Dates come from the strict ISO 8601 placeholders (`%aI` and `%cI`).

`body` is the raw `%b` text, so it usually ends with a newline. Call `trim()` if you need to remove it. Control characters in a message, including `\x1f`, stay as they are.

The package exports the `Commit` type and the `fields` schema. `fields` is read-only, and the field set is fixed.

## Limitations

- **No revisions or paths.** You cannot pass `HEAD~10..HEAD` or `-- src/`.
- **No repeated flags.** Each option can appear once, so you cannot pass `--author` twice.
- **No short flags.** Only long options are built from `config`.
- **Fixed fields.** Custom `--format` placeholders are not supported.
- **Empty repositories.** `git log` fails when a repository has no commits, so you get a `GitLogError`.

## Contributing

Open an issue or a pull request at [outslept/commitlogs](https://github.com/outslept/commitlogs). Run `pnpm check` and `pnpm test` before you send a change.

## License

MIT
