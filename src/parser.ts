/**
 * Field schema and streaming parser for `git log` output.
 * Wire format: `%x1f`-separated fields, `%x1e\n`-terminated records.
 * @see https://git-scm.com/docs/git-log#_pretty_formats
 */
import { Transform, type TransformCallback } from "node:stream";
import { StringDecoder } from "node:string_decoder";

/** Converts the raw text of one placeholder into its final value. */
export type FieldParser = (raw: string) => unknown;

/** A leaf with a custom parser: `[placeholder, parse]`. */
export type FieldTuple = readonly [key: string, parse: FieldParser];

/** A nested group of fields. */
export interface FieldTree {
  readonly [name: string]: FieldNode;
}

/**
 * A node is a `git log` placeholder (`"s"` for `%s`), a placeholder with a
 * parser (`["aI", parseDate]`), or a nested group.
 */
export type FieldNode = string | FieldTuple | FieldTree;

/** Maps a field schema to the type of the parsed object. */
export type Resolve<N> = N extends string
  ? string
  : N extends readonly [string, (raw: string) => infer R]
    ? R
    : { -readonly [K in keyof N]: Resolve<N[K]> };

const parseDate = (raw: string): Date => new Date(raw);

/**
 * The fields extracted from every commit. Key order is placeholder order in
 * `LOG_FORMAT` and in parsed objects.
 */
export const fields = {
  commit: { long: "H", short: "h" },
  tree: { long: "T", short: "t" },
  author: { name: "an", email: "ae", date: ["aI", parseDate] },
  committer: { name: "cn", email: "ce", date: ["cI", parseDate] },
  subject: "s",
  body: "b",
} as const satisfies FieldTree;

/** The parsed commit object. */
export type Commit = Resolve<typeof fields>;

function isTuple(node: FieldNode): node is FieldTuple {
  return Array.isArray(node);
}

/** Lists the placeholders in depth-first definition order. */
function formatKeys(tree: FieldTree): string[] {
  return Object.values(tree).flatMap((node) =>
    typeof node === "string" ? [node] : isTuple(node) ? [node[0]] : formatKeys(node),
  );
}

/**
 * Builds the nested object from raw values listed in the same order as
 * `formatKeys`. Missing values become empty strings.
 */
function buildRecord(tree: FieldTree, values: readonly string[]): Record<string, unknown> {
  let cursor = 0;

  const walk = (node: FieldTree): Record<string, unknown> => {
    const result: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(node)) {
      if (typeof child === "string" || isTuple(child)) {
        const value = values[cursor] ?? "";
        cursor += 1;
        result[name] = typeof child === "string" ? value : child[1](value);
      } else {
        result[name] = walk(child);
      }
    }
    return result;
  };

  return walk(tree);
}

/** Matches `%x1f` in `LOG_FORMAT`. */
const FIELD_SEPARATOR = "\x1f";

/** `%x1e` plus the newline git adds after each record. */
const RECORD_TERMINATOR = "\x1e\n";

const KEYS = formatKeys(fields);

/** The `--format` value that matches `fields`. */
export const LOG_FORMAT = `${KEYS.map((key) => `%${key}`).join("%x1f")}%x1e`;

/**
 * Splits a record into `count` values. The last value keeps any remaining
 * separators.
 */
function splitFields(raw: string, count: number): string[] {
  const values: string[] = [];
  let start = 0;
  while (values.length < count - 1) {
    const end = raw.indexOf(FIELD_SEPARATOR, start);
    if (end === -1) break;
    values.push(raw.slice(start, end));
    start = end + 1;
  }
  values.push(raw.slice(start));
  return values;
}

function parseRecord(raw: string): Record<string, unknown> {
  return buildRecord(fields, splitFields(raw, KEYS.length));
}

/** Transform callbacks require an `Error`. */
function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Turns raw `git log` bytes into commit objects. Records may span chunks. */
export function createParser(): Transform {
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  // Everything before this index was already searched. The overlap keeps a
  // terminator that straddles chunks in view.
  let searchFrom = 0;

  return new Transform({
    readableObjectMode: true,
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
      try {
        buffer += decoder.write(chunk);
        let start = 0;
        for (
          let end = buffer.indexOf(RECORD_TERMINATOR, Math.max(start, searchFrom));
          end !== -1;
          end = buffer.indexOf(RECORD_TERMINATOR, start)
        ) {
          this.push(parseRecord(buffer.slice(start, end)));
          start = end + RECORD_TERMINATOR.length;
        }
        buffer = buffer.slice(start);
        searchFrom = Math.max(0, buffer.length - (RECORD_TERMINATOR.length - 1));
        callback();
      } catch (error) {
        callback(toError(error));
      }
    },
    flush(callback: TransformCallback) {
      try {
        buffer += decoder.end();
        // A final record without a terminator still counts.
        if (buffer.trim() !== "") this.push(parseRecord(buffer));
        callback();
      } catch (error) {
        callback(toError(error));
      }
    },
  });
}
