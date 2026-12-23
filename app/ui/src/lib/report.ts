// Report frontend-only problems to the backend Issues list (fire-and-forget).

import { reportUiIssue } from "./api";
import type { ErrorKind } from "./bindings/ErrorKind";

const DEDUPE_MS = 60_000;
const recent = new Map<string, number>();

/** Lowercase id usable as an issue source, e.g. "Couldn't open" -> "couldnt-open". */
export function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "error";
}

/** Record an issue in the backend; skips identical reports seen in the last minute. Never throws. */
export function reportIssue(kind: ErrorKind, source: string, title: string, detail: string): void {
  const now = Date.now();
  const key = `${kind}|${source}|${title}|${detail}`;
  const last = recent.get(key);
  if (last !== undefined && now - last < DEDUPE_MS) return;
  recent.set(key, now);
  if (recent.size > 200) {
    for (const [k, t] of recent) if (now - t >= DEDUPE_MS) recent.delete(k);
  }
  try {
    reportUiIssue(kind, title.slice(0, 200), detail.slice(0, 2000), source).catch(() => {});
  } catch {
    /* ignore */
  }
}

/** Test hook: forget the dedupe window. */
export function resetReportDedupe(): void {
  recent.clear();
}

// Browser notices that reach window "error" but are not failures. WebKit raises
// the ResizeObserver one whenever a layout settles over two frames; it never
// affects the app, and recording it buried real problems in System → Issues.
const BENIGN = [/^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/];

/** True for browser noise that must not be recorded as an issue. */
export function isBenignError(message: string): boolean {
  return BENIGN.some((re) => re.test(message));
}

/** Install global handlers for errors nothing else caught. Records only; no toast. */
export function installGlobalErrorReporting(): void {
  const first = (stack: unknown): string => {
    if (typeof stack !== "string") return "";
    return stack.split("\n").map((l) => l.trim()).find((l, i) => i > 0 && l.length > 0) ?? "";
  };
  const send = (message: string, stack: unknown) => {
    if (isBenignError(message)) return;
    const line = first(stack);
    reportIssue("internal", "ui.unhandled", "Unexpected error in the app", line ? `${message}\n${line}` : message);
  };
  window.addEventListener("error", (ev) => {
    const err = ev.error as { stack?: unknown } | null;
    send(ev.message || "Unknown error", err?.stack);
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const r = ev.reason as unknown;
    if (r instanceof Error) send(r.message || "Unhandled rejection", r.stack);
    else if (r && typeof r === "object" && typeof (r as { message?: unknown }).message === "string") send((r as { message: string }).message, undefined);
    else send(typeof r === "string" ? r : "Unhandled rejection", undefined);
  });
}
