import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", async (orig) => {
  const real = await orig<typeof import("./api")>();
  return { ...real, reportUiIssue: vi.fn(() => Promise.resolve()) };
});

import * as api from "./api";
import { installGlobalErrorReporting, isBenignError, resetReportDedupe, slugify } from "./report";
import { toasts } from "./state/toasts.svelte";

const spy = vi.mocked(api.reportUiIssue);

beforeEach(() => {
  spy.mockClear();
  resetReportDedupe();
});

describe("toasts.error reporting", () => {
  it("reports internal errors with a slugged source", () => {
    toasts.error({ kind: "internal", message: "Not allowed to open url" }, "Couldn't open the link");
    expect(spy).toHaveBeenCalledWith("internal", "Couldn't open the link", "Not allowed to open url", "ui.couldnt-open-the-link");
  });

  it("reports external errors", () => {
    toasts.error({ kind: "external", message: "ffmpeg failed" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe("external");
  });

  it("does not report other kinds", () => {
    for (const kind of ["cancelled", "invalid", "not_found", "bridge_down", "auth", "forbidden", "busy", "timeout"]) {
      toasts.error({ kind, message: "x" });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("dedupes identical reports within a minute and ignores failures", () => {
    spy.mockRejectedValueOnce(new Error("down"));
    toasts.error({ kind: "internal", message: "same" }, "Ctx");
    toasts.error({ kind: "internal", message: "same" }, "Ctx");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("slugify", () => {
  it("makes safe ids", () => {
    expect(slugify("Couldn't open")).toBe("couldnt-open");
    expect(slugify("!!!")).toBe("error");
  });
});

describe("global error reporting", () => {
  it("ignores ResizeObserver loop notices but records real errors", () => {
    expect(isBenignError("ResizeObserver loop completed with undelivered notifications.")).toBe(true);
    expect(isBenignError("ResizeObserver loop limit exceeded")).toBe(true);
    expect(isBenignError("TypeError: x is undefined")).toBe(false);
    installGlobalErrorReporting();
    window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
    expect(spy).not.toHaveBeenCalled();
    window.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
    expect(spy).toHaveBeenCalledWith("internal", "Unexpected error in the app", "boom", "ui.unhandled");
  });
});
