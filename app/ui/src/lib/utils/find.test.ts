import { describe, expect, it } from "vitest";
import { findAll, isFindKey, segments } from "./find";

const keyEvent = (opts: KeyboardEventInit) => new KeyboardEvent("keydown", opts);

describe("findAll", () => {
  it("finds basic matches", () => {
    expect(findAll("hello world", "world")).toEqual([{ start: 6, end: 11 }]);
  });

  it("matches case-insensitively", () => {
    const text = "bonjour et BONJOUR";
    const hits = findAll(text, "Bonjour");
    expect(hits).toEqual([
      { start: 0, end: 7 },
      { start: 11, end: 18 },
    ]);
    expect(hits.map((h) => text.slice(h.start, h.end))).toEqual(["bonjour", "BONJOUR"]);
  });

  it("finds multiple non-overlapping matches", () => {
    expect(findAll("aaaa", "aa")).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  it("returns [] for empty or whitespace-only queries", () => {
    expect(findAll("hello world", "")).toEqual([]);
    expect(findAll("hello world", "   \t\n")).toEqual([]);
  });

  it("respects the limit parameter", () => {
    expect(findAll("a a a a a", "a", 3)).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 3 },
      { start: 4, end: 5 },
    ]);
  });

  it("keeps original text offsets when lowercasing changes length", () => {
    const text = "İkinci milk İ";
    const hits = findAll(text, "milk");
    expect(hits).toEqual([{ start: 7, end: 11 }]);
    expect(text.slice(hits[0]!.start, hits[0]!.end)).toBe("milk");
  });
});

describe("segments", () => {
  it("round-trips the original text and marks hits", () => {
    const text = "Shopping list\n- milk\n- eggs\n- coffee";
    const hits = findAll(text, "e");
    const segs = segments(text, hits);
    expect(segs.map((s) => s.text).join("")).toBe(text);
    expect(segs.filter((s) => s.hit >= 0).map((s) => s.hit)).toEqual([0, 1, 2]);
    expect(segs.filter((s) => s.hit >= 0).map((s) => s.text)).toEqual(["e", "e", "e"]);
  });

  it("handles empty hits and empty text", () => {
    expect(segments("abc", [])).toEqual([{ text: "abc", hit: -1 }]);
    expect(segments("", [])).toEqual([]);
  });
});

describe("isFindKey", () => {
  it("recognises Ctrl+F and Cmd+F without Shift or Alt", () => {
    expect(isFindKey(keyEvent({ key: "f", ctrlKey: true }))).toBe(true);
    expect(isFindKey(keyEvent({ key: "F", ctrlKey: true }))).toBe(true);
    expect(isFindKey(keyEvent({ key: "f", metaKey: true }))).toBe(true);
    expect(isFindKey(keyEvent({ key: "f", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isFindKey(keyEvent({ key: "f", ctrlKey: true, altKey: true }))).toBe(false);
    expect(isFindKey(keyEvent({ key: "f" }))).toBe(false);
  });
});
