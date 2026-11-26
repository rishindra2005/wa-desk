export const CHUNK = 32 * 1024 * 1024;
const DEFAULT_MAX = 512 * 1024 * 1024;
const CACHE_LIMIT = 64 * 1024 * 1024;

const cache = new Map<string, Promise<Blob>>();
const cachedSizes = new Map<string, number>();
let cachedBytes = 0;

/** True for URLs the Linux webview cannot hand to its media player directly. */
export function needsBlob(url: string | null | undefined): boolean {
  return !!url?.startsWith("wa-media:");
}

function evictOldest() {
  for (const key of cache.keys()) {
    if (cachedBytes <= CACHE_LIMIT) break;
    const size = cachedSizes.get(key);
    if (size === undefined) continue;
    cache.delete(key);
    cachedSizes.delete(key);
    cachedBytes -= size;
  }
}

function parseContentRange(header: string | null): { start: number; end: number; total: number } | null {
  if (!header) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim());
  if (!m) return null;
  return { start: Number(m[1]), end: Number(m[2]), total: Number(m[3]) };
}

async function fetchBlob(url: string, max: number, chunk: number): Promise<Blob> {
  const first = await fetch(url);
  if (!first.ok) throw new Error(`HTTP ${first.status}`);

  if (first.status === 206) {
    const range = parseContentRange(first.headers.get("content-range"));
    if (range) {
      if (range.total > max) throw new Error("too large");
      const parts: Blob[] = [await first.blob()];
      let pos = range.end + 1;
      while (pos < range.total) {
        const reqEnd = Math.min(pos + chunk - 1, range.total - 1);
        const res = await fetch(url, { headers: { Range: `bytes=${pos}-${reqEnd}` } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const part = await res.blob();
        if (part.size === 0) throw new Error("empty range response");
        parts.push(part);
        pos += part.size;
      }
      // Untyped Blob so the media backend sniffs format from bytes instead of extension/MIME.
      return new Blob(parts);
    }
  }

  const body = await first.blob();
  if (body.size > max) throw new Error("too large");
  return new Blob([body]);
}

/**
 * Fetch the whole file (in 32 MiB Range chunks when the server answers 206 with Content-Range)
 * as an untyped Blob. Throws Error("too large") above `max` bytes (default 512 MiB).
 * Shares in-flight/cached results per URL.
 */
export function loadBlob(url: string, max = DEFAULT_MAX, chunk = CHUNK): Promise<Blob> {
  const existing = cache.get(url);
  if (existing) {
    cache.delete(url);
    cache.set(url, existing);
    return existing;
  }

  const promise = fetchBlob(url, max, chunk).then(
    (blob) => {
      if (cache.get(url) === promise) {
        cachedSizes.set(url, blob.size);
        cachedBytes += blob.size;
        evictOldest();
      }
      return blob;
    },
    (err) => {
      if (cache.get(url) === promise) {
        cache.delete(url);
        const prev = cachedSizes.get(url);
        if (prev !== undefined) {
          cachedSizes.delete(url);
          cachedBytes -= prev;
        }
      }
      throw err;
    },
  );
  cache.set(url, promise);
  return promise;
}

export type MediaLazy = "visible" | "play" | "now";

export interface MediaSrcParams {
  url: string | null | undefined;
  lazy?: MediaLazy;
}

/** Svelte action for <audio>/<video>: `use:mediaSrc={{ url, lazy: "visible" | "play" | "now" }}` */
export function mediaSrc(node: HTMLMediaElement, p: MediaSrcParams) {
  let seq = 0;
  let destroyed = false;
  let objectUrl: string | null = null;
  let observer: IntersectionObserver | null = null;
  let removeListeners: (() => void) | null = null;
  let errorTitleSet = false;
  let currentUrl: string | null | undefined;
  let currentLazy: MediaLazy = "visible";

  function disarm() {
    observer?.disconnect();
    observer = null;
    if (removeListeners) {
      removeListeners();
      removeListeners = null;
    }
  }

  function reset() {
    seq++;
    disarm();
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    delete node.dataset.loading;
    delete node.dataset.error;
    if (errorTitleSet) {
      node.title = "";
      errorTitleSet = false;
    }
  }

  async function startLoad(url: string, playAfter: boolean) {
    const mySeq = ++seq;
    node.dataset.loading = "true";
    delete node.dataset.error;
    try {
      const blob = await loadBlob(url);
      if (destroyed || mySeq !== seq) return;
      delete node.dataset.loading;
      objectUrl = URL.createObjectURL(blob);
      node.src = objectUrl;
      if (playAfter) {
        try {
          await node.play();
        } catch {
          // Ignore playback policy or aborted play errors.
        }
      }
    } catch (err) {
      if (destroyed || mySeq !== seq) return;
      delete node.dataset.loading;
      const msg = err instanceof Error ? err.message : String(err);
      node.dataset.error = msg;
      node.title = `Could not load this media: ${msg}`;
      errorTitleSet = true;
    }
  }

  function apply(next: MediaSrcParams) {
    const url = next.url;
    const lazy: MediaLazy = next.lazy ?? "visible";
    currentUrl = url;
    currentLazy = lazy;

    if (!needsBlob(url)) {
      node.src = url ?? "";
      return;
    }

    node.removeAttribute("src");
    const targetUrl = url!;

    if (lazy === "now" || (lazy === "visible" && typeof IntersectionObserver === "undefined")) {
      void startLoad(targetUrl, false);
      return;
    }

    if (lazy === "visible") {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            disarm();
            void startLoad(targetUrl, false);
          }
        },
        { rootMargin: "300px" },
      );
      observer.observe(node);
      return;
    }

    const triggerPlay = () => {
      disarm();
      void startLoad(targetUrl, true);
    };
    const onPointerDown = () => triggerPlay();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") triggerPlay();
    };
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("keydown", onKeyDown);
    removeListeners = () => {
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("keydown", onKeyDown);
    };
  }

  apply(p);

  return {
    update(next: MediaSrcParams) {
      const nextLazy: MediaLazy = next.lazy ?? "visible";
      if (next.url === currentUrl && nextLazy === currentLazy) return;
      reset();
      apply(next);
    },
    destroy() {
      destroyed = true;
      reset();
    },
  };
}
