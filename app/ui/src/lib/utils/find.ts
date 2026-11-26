export interface Hit {
  start: number;
  end: number;
}

/**
 * Case-insensitive, non-overlapping matches of `query` in `text`.
 * Empty/whitespace-only query returns `[]`. At most `limit` hits.
 */
export function findAll(text: string, query: string, limit = 5000): Hit[] {
  if (!text || !query.trim() || limit <= 0) return [];

  const loText = text.toLocaleLowerCase();
  const loQuery = query.toLocaleLowerCase();
  if (loText.length === text.length && loQuery.length === query.length) {
    return scanIndexOf(loText, loQuery, limit);
  }

  // Fallback when locale lowercasing alters string length: compare via toLowerCase().
  const simpleText = text.toLowerCase();
  const simpleQuery = query.toLowerCase();
  if (simpleText.length === text.length && simpleQuery.length === query.length) {
    return scanIndexOf(simpleText, simpleQuery, limit);
  }

  return scanMappedLower(text, simpleQuery, limit);
}

function scanIndexOf(haystack: string, needle: string, limit: number): Hit[] {
  const out: Hit[] = [];
  const step = needle.length;
  let pos = 0;
  while (out.length < limit) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    out.push({ start: idx, end: idx + step });
    pos = idx + step;
  }
  return out;
}

function scanMappedLower(text: string, lowerQuery: string, limit: number): Hit[] {
  // Map each UTF-16 code unit in the lowercased text back to its original offset.
  let lowered = "";
  const origStarts: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const low = ch.toLowerCase();
    for (let k = 0; k < low.length; k++) {
      origStarts.push(i);
    }
    lowered += low;
    i += ch.length;
  }
  origStarts.push(text.length);

  const isBoundary = (idx: number) => idx === 0 || origStarts[idx] !== origStarts[idx - 1];
  const out: Hit[] = [];
  const qLen = lowerQuery.length;
  let pos = 0;
  while (out.length < limit) {
    const idx = lowered.indexOf(lowerQuery, pos);
    if (idx === -1) break;
    const endIdx = idx + qLen;
    if (isBoundary(idx) && isBoundary(endIdx)) {
      out.push({ start: origStarts[idx]!, end: origStarts[endIdx]! });
      pos = endIdx;
    } else {
      pos = idx + 1;
    }
  }
  return out;
}

/** True when `e` is Ctrl+F / Cmd+F without Shift/Alt. */
export function isFindKey(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f";
}

/** Split `text` into segments for rendering: hits become `{ text, hit: index }`, the rest `{ text, hit: -1 }`. */
export function segments(text: string, hits: Hit[]): { text: string; hit: number }[] {
  if (!text) return [];
  const out: { text: string; hit: number }[] = [];
  let pos = 0;
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i]!;
    const start = Math.max(pos, Math.min(h.start, text.length));
    const end = Math.max(start, Math.min(h.end, text.length));
    if (end <= start) continue;
    if (start > pos) {
      out.push({ text: text.slice(pos, start), hit: -1 });
    }
    out.push({ text: text.slice(start, end), hit: i });
    pos = end;
  }
  if (pos < text.length) {
    out.push({ text: text.slice(pos), hit: -1 });
  }
  return out;
}
