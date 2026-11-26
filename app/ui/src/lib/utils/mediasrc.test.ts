import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHUNK, loadBlob, mediaSrc, needsBlob } from "./mediasrc";

const origFetch = globalThis.fetch;
const origCreateObjectURL = URL.createObjectURL;
const origRevokeObjectURL = URL.revokeObjectURL;
const origIO = globalThis.IntersectionObserver;

let uid = 0;
function uniqueUrl(suffix = ""): string {
  uid += 1;
  return `wa-media://localhost/m/test-${uid}${suffix}`;
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => `blob:mock-${++uid}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  globalThis.fetch = origFetch;
  URL.createObjectURL = origCreateObjectURL;
  URL.revokeObjectURL = origRevokeObjectURL;
  globalThis.IntersectionObserver = origIO;
  vi.restoreAllMocks();
});

describe("needsBlob", () => {
  it("matches only wa-media: URLs", () => {
    expect(needsBlob("wa-media://localhost/m/a/b")).toBe(true);
    expect(needsBlob("http://wa-media.localhost/m/a")).toBe(false);
    expect(needsBlob(null)).toBe(false);
    expect(needsBlob(undefined)).toBe(false);
    expect(needsBlob("data:audio/ogg;base64,AAAA")).toBe(false);
  });
});

describe("loadBlob", () => {
  it("loads a 200 response as an untyped Blob in one fetch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3, 4, 5]), {
        status: 200,
        headers: { "Content-Type": "audio/ogg" },
      }),
    );
    globalThis.fetch = fetchMock;

    const blob = await loadBlob(uniqueUrl());
    expect(blob.size).toBe(5);
    expect(blob.type).toBe("");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fetches chunked 206 responses with Range headers and combines them", async () => {
    expect(CHUNK).toBe(32 * 1024 * 1024);
    const url = uniqueUrl();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0, 1, 2, 3]), {
          status: 206,
          headers: { "Content-Range": "bytes 0-3/10" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([4, 5, 6, 7, 8, 9]), {
          status: 206,
          headers: { "Content-Range": "bytes 4-9/10" },
        }),
      );
    globalThis.fetch = fetchMock;

    const blob = await loadBlob(url, 1024, 6);
    expect(blob.size).toBe(10);
    expect(blob.type).toBe("");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(1, url);
    expect(fetchMock).toHaveBeenNthCalledWith(2, url, { headers: { Range: "bytes=4-9" } });
  });

  it("rejects with 'too large' when Content-Range total exceeds max", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: { "Content-Range": "bytes 0-3/200" },
      }),
    );
    globalThis.fetch = fetchMock;

    await expect(loadBlob(uniqueUrl(), 100)).rejects.toThrow("too large");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shares in-flight requests for concurrent calls to the same URL", async () => {
    const url = uniqueUrl();
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    globalThis.fetch = fetchMock;

    const p1 = loadBlob(url);
    const p2 = loadBlob(url);
    resolveFetch(new Response(new Uint8Array([7, 8, 9]), { status: 200 }));

    const [b1, b2] = await Promise.all([p1, p2]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(b1.size).toBe(3);
    expect(b2).toBe(b1);
  });

  it("removes failed promises from the cache so subsequent loads retry", async () => {
    const url = uniqueUrl();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2]), { status: 200 }));
    globalThis.fetch = fetchMock;

    await expect(loadBlob(url)).rejects.toThrow("HTTP 500");
    const blob = await loadBlob(url);
    expect(blob.size).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("mediaSrc", () => {
  it("sets src directly and never fetches for non-wa-media URLs", () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const node = document.createElement("audio");

    const action = mediaSrc(node, { url: "http://wa-media.localhost/m/a", lazy: "now" });
    expect(node.src).toBe("http://wa-media.localhost/m/a");
    expect(fetchMock).not.toHaveBeenCalled();

    action.update({ url: "https://example.com/b.mp3", lazy: "now" });
    expect(node.src).toBe("https://example.com/b.mp3");
    expect(fetchMock).not.toHaveBeenCalled();

    action.destroy();
  });

  it("loads immediately for lazy 'now', sets object URL, and revokes on destroy", async () => {
    const url = uniqueUrl();
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    globalThis.fetch = fetchMock;
    const node = document.createElement("video");

    const action = mediaSrc(node, { url, lazy: "now" });
    expect(node.dataset.loading).toBe("true");
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(node.src).toMatch(/^blob:mock-/);
    expect(node.dataset.loading).toBeUndefined();

    const createdUrl = node.src;
    action.destroy();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(createdUrl);
  });

  it("defers loading for lazy 'play' until pointerdown, then sets src and calls play", async () => {
    const url = uniqueUrl();
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([4, 5, 6]), { status: 200 }));
    globalThis.fetch = fetchMock;
    const node = document.createElement("video");
    node.play = vi.fn().mockResolvedValue(undefined);

    const action = mediaSrc(node, { url, lazy: "play" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(node.getAttribute("src")).toBeNull();

    node.dispatchEvent(new Event("pointerdown"));
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(node.src).toMatch(/^blob:mock-/);
    expect(node.play).toHaveBeenCalledTimes(1);

    action.destroy();
  });

  it("defers loading for lazy 'visible' until IntersectionObserver reports intersecting", async () => {
    const url = uniqueUrl();
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([9, 8]), { status: 200 }));
    globalThis.fetch = fetchMock;

    let ioCallback!: IntersectionObserverCallback;
    let ioOptions: IntersectionObserverInit | undefined;
    const observe = vi.fn();
    const disconnect = vi.fn();
    globalThis.IntersectionObserver = vi.fn(function (
      cb: IntersectionObserverCallback,
      options?: IntersectionObserverInit,
    ) {
      ioCallback = cb;
      ioOptions = options;
      return { observe, disconnect, unobserve: vi.fn(), takeRecords: vi.fn(), root: null, rootMargin: "", thresholds: [] };
    }) as unknown as typeof IntersectionObserver;

    const node = document.createElement("audio");
    const action = mediaSrc(node, { url, lazy: "visible" });

    expect(ioOptions?.rootMargin).toBe("300px");
    expect(observe).toHaveBeenCalledWith(node);
    expect(fetchMock).not.toHaveBeenCalled();

    ioCallback([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
    expect(fetchMock).not.toHaveBeenCalled();

    ioCallback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    await flushMicrotasks();

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(node.src).toMatch(/^blob:mock-/);

    action.destroy();
  });

  it("sets dataset.error and title on failure, and ignores stale loads after destroy", async () => {
    const url1 = uniqueUrl();
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    const node = document.createElement("audio");
    const action = mediaSrc(node, { url: url1, lazy: "now" });
    await flushMicrotasks();

    expect(node.dataset.error).toBe("HTTP 404");
    expect(node.title).toBe("Could not load this media: HTTP 404");
    expect(node.dataset.loading).toBeUndefined();

    // Update clears error and ignores result if destroyed while loading.
    const url2 = uniqueUrl();
    let resolveFetch!: (res: Response) => void;
    globalThis.fetch = vi.fn().mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    action.update({ url: url2, lazy: "now" });
    expect(node.dataset.error).toBeUndefined();
    expect(node.title).toBe("");

    action.destroy();
    resolveFetch(new Response(new Uint8Array([1]), { status: 200 }));
    await flushMicrotasks();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
