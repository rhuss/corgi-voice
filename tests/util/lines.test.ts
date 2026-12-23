import { test, expect } from "bun:test";
import { heapStats } from "bun:jsc";
import { LineSplitter } from "../../src/util/lines";

const bytes = (text: string) => new TextEncoder().encode(text);
/** What a splitter with `max` gives for `chunks`, one list per chunk. */
const split = (max: number, ...chunks: string[]) => {
  const s = new LineSplitter(max);
  return chunks.map(c => s.push(bytes(c)));
};

test("lines come once their newline is in, however the chunks cut them", () => {
  expect(split(100, "one\ntwo\n")).toEqual([["one", "two"]]);
  expect(split(100, "o", "ne", "\n", "tw", "o\nthr", "ee\n")).toEqual([[], [], ["one"], [], ["two"], ["three"]]);
  expect(split(100, "", "\n\na\n\n")).toEqual([[], ["", "", "a", ""]]);
  // Only the newline ends a line.
  expect(split(100, "a\r\nb\u2028c\n")).toEqual([["a\r", "b\u2028c"]]);
});

test("a character split across chunks arrives whole", () => {
  const s = new LineSplitter(100),
    all = bytes("bat · ♫ 🎙\n"),
    out: (string | null)[] = [];
  for (const byte of all) out.push(...s.push(Uint8Array.of(byte)));
  expect(out).toEqual(["bat · ♫ 🎙"]);
});

test("a line of exactly the limit is taken, one byte more is not; bytes count, not characters", () => {
  expect(split(4, "abcd\n")).toEqual([["abcd"]]);
  expect(split(4, "ab", "cd", "\n")).toEqual([[], [], ["abcd"]]);
  expect(split(4, "abcde\n")).toEqual([[null]]);
  // Two characters of two bytes each fit; a fifth byte does not.
  expect(split(4, "éé\n", "ééx\n")).toEqual([["éé"], [null]]);
});

test("an over-long line is reported once, before its newline, and dropped up to it", () => {
  expect(split(4, "abc", "de", "fghijklmn", "op\nok\n")).toEqual([[], [null], [], ["ok"]]);
  // In one chunk with the lines around it.
  expect(split(4, "a\nabcdefgh\nb\nc\n")).toEqual([["a", null, "b", "c"]]);
  // Two in a row are two reports.
  expect(split(4, "abcde\nabcde\nok\n")).toEqual([[null, null, "ok"]]);
});

test("the end gives the last line without a newline, unless it was over the limit", () => {
  const rest = (max: number, ...chunks: string[]) => {
    const s = new LineSplitter(max);
    for (const c of chunks) s.push(bytes(c));
    return s.end();
  };
  expect(rest(4, "a\nbc", "d")).toBe("bcd");
  expect(rest(4, "a\n")).toBeNull();
  expect(rest(4)).toBeNull();
  // Reported when the limit was passed, and not again.
  expect(rest(4, "a\nabcde")).toBeNull();
});

test("an endless line holds no more than the limit (SC-005)", () => {
  const s = new LineSplitter(1000),
    chunk = new Uint8Array(300).fill(120);
  let most = 0,
    reports = 0;
  for (let i = 0; i < 1000; i++) {
    reports += s.push(chunk).length;
    most = Math.max(most, s.held);
  }
  expect(reports).toBe(1);
  expect(most).toBeGreaterThanOrEqual(900);
  expect(most).toBeLessThanOrEqual(1000);
  // Skipping, it holds nothing at all, and the next line works.
  expect(s.held).toBe(0);
  expect(s.push(bytes("\nok\n"))).toEqual(["ok"]);
});

test("tiny chunks cost no more than their bytes (SC-005)", () => {
  const arrays = () => (Bun.gc(true), heapStats().objectTypeCounts.Uint8Array ?? 0),
    s = new LineSplitter(10_000),
    before = arrays(),
    sizes = new Set<number>();
  for (let i = 0; i < 10_000; i++) {
    s.push(Uint8Array.of(120));
    sizes.add(s.held);
  }
  // One buffer that doubles up to the limit, and not an array per chunk.
  expect(arrays() - before).toBeLessThan(100);
  expect([...sizes]).toEqual([256, 512, 1024, 2048, 4096, 8192, 10_000]);
  expect(s.push(bytes("\n"))).toEqual(["x".repeat(10_000)]);
  expect(s.held).toBe(0);
});

test("a chunk whose buffer is used again does not change a line already begun", () => {
  for (const chunk of [bytes("begun"), Buffer.from("begun")]) {
    const s = new LineSplitter(100);
    s.push(chunk);
    chunk.fill(120);
    expect(s.push(bytes("\n"))).toEqual(["begun"]);
  }
});
