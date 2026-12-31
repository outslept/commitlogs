import { expect, test } from "vite-plus/test";
import { createParser } from "../src/parser.js";
import { AUTHOR_EMAIL, COMMITTER_EMAIL, DATE, NAME } from "./constants.js";
import { collect } from "./utils.js";

const COMMIT_LONG = "a".repeat(40);
const COMMIT_SHORT = "aaaaaaa";
const TREE_LONG = "b".repeat(40);
const TREE_SHORT = "bbbbbbb";
const SUBJECT = "foo";
const BODY = "body";

const record = (values: readonly string[]): string => `${values.join("\x1f")}\x1e\n`;

// One record in `fields` order.
const first = [
  COMMIT_LONG,
  COMMIT_SHORT,
  TREE_LONG,
  TREE_SHORT,
  NAME,
  AUTHOR_EMAIL,
  DATE,
  NAME,
  COMMITTER_EMAIL,
  DATE,
  SUBJECT,
  BODY,
];
const second = [...first.slice(0, 10), "plain", "a\x1fb\x1fc"];

async function run(chunks: readonly Buffer[]): Promise<unknown[]> {
  const parser = createParser();
  const result = collect(parser);
  for (const chunk of chunks) parser.write(chunk);
  parser.end();
  return result;
}

const input = Buffer.from(record(first) + record(second), "utf8");

test("parses records into nested objects with dates", async () => {
  const [one, two] = await run([input]);
  expect(one).toEqual({
    commit: { long: COMMIT_LONG, short: COMMIT_SHORT },
    tree: { long: TREE_LONG, short: TREE_SHORT },
    author: { name: NAME, email: AUTHOR_EMAIL, date: new Date(DATE) },
    committer: { name: NAME, email: COMMITTER_EMAIL, date: new Date(DATE) },
    subject: SUBJECT,
    body: BODY,
  });
  expect(two).toMatchObject({ subject: "plain" });
});

test("keeps separators inside the last field", async () => {
  const [, two] = await run([input]);
  expect(two).toMatchObject({ body: "a\x1fb\x1fc" });
});

test("gives the same result for every split of the input", async () => {
  const expected = await run([input]);
  expect(expected).toHaveLength(2);
  for (let index = 1; index < input.length; index++) {
    expect(await run([input.subarray(0, index), input.subarray(index)])).toEqual(expected);
  }
});

test("emits nothing for empty input", async () => {
  expect(await run([])).toEqual([]);
});

test("parses a final record without a terminator", async () => {
  const expected = await run([Buffer.from(record(first), "utf8")]);
  const [actual] = await run([Buffer.from(first.join("\x1f"), "utf8")]);
  expect(actual).toEqual(expected[0]);
});

test("fills missing fields with empty strings", async () => {
  const [commit] = await run([Buffer.from(record(first.slice(0, 10)), "utf8")]);
  expect(commit).toMatchObject({ subject: "", body: "" });
});

test("ignores whitespace left after the last record", async () => {
  const expected = await run([input]);
  expect(await run([Buffer.from(`${record(first)}${record(second)}\n  \n`, "utf8")])).toEqual(
    expected,
  );
});

test("gives the same result when chunks are one byte each", async () => {
  const expected = await run([input]);
  const chunks = Array.from({ length: input.length }, (_, index) =>
    input.subarray(index, index + 1),
  );
  expect(await run(chunks)).toEqual(expected);
});
