import { useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: string[]) {
    super(message);
  }
}

/** Parse a response body; a non-JSON body (e.g. a proxy error page) becomes null instead of throwing. */
function parseBody(text: string): { error?: string; details?: string[] } | null {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function failure(res: Response, data: { error?: string; details?: string[] } | null, what: string): ApiError {
  if (data?.error) return new ApiError(res.status, data.error, data.details);
  if (res.status >= 500) return new ApiError(res.status, "Can't reach the server right now. Please try again in a moment.");
  return new ApiError(res.status, `${what} failed (${res.status})`);
}

// Right after Amicable changes something, reads ask the server to check for the newest saved copy
// (on serverless hosting another server copy may answer, and it only looks every few seconds).
let freshUntil = 0;
/** Amicable just changed something: the next reads for a few seconds get the newest data. */
export function markFresh(ms = 15_000): void {
  freshUntil = Date.now() + ms;
}
export function freshHeaders(): Record<string, string> {
  return Date.now() < freshUntil ? { "X-Amicable-Fresh": "1" } : {};
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...freshHeaders() },
      body: init.body ? JSON.stringify(init.body) : undefined,
      credentials: "same-origin",
      signal: init.signal,
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, "Can't reach the server right now. Check your connection and try again.");
  }
  const data = parseBody(await res.text());
  if (!res.ok) throw failure(res, data, "Request");
  return data as T;
}

/**
 * POST and read the answer as it's written: one JSON object per line (NDJSON), each handed to
 * `onEvent` the moment its line arrives.
 */
export async function streamLines<T>(path: string, body: unknown, onEvent: (ev: T) => void, signal?: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin", signal });
  } catch (err) {
    if (signal?.aborted) throw err; // cancelled on purpose (a newer turn replaced it)
    throw new ApiError(0, "Can't reach the server right now. Check your connection and try again.");
  }
  if (!res.ok || !res.body) throw failure(res, parseBody(await res.text()), "Request");
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const emit = (line: string) => {
    const t = line.trim();
    if (!t) return;
    const ev = parseBody(t);
    if (ev) onEvent(ev as T);
  };
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ApiError(0, "The connection dropped. Please try again.");
    }
    if (chunk.done) break;
    buf += dec.decode(chunk.value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      emit(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  emit(buf + dec.decode());
}

/** Upload one file as multipart/form-data. */
export async function upload<T>(path: string, file: File, fields: Record<string, string> = {}): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("file", file);
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", body: form, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "Can't reach the server right now. Check your connection and try again.");
  }
  const data = parseBody(await res.text());
  if (!res.ok) throw failure(res, data, "Upload");
  return data as T;
}

export type StreamStatus = "connecting" | "live" | "reconnecting";

/** Subscribe to a Server-Sent Events stream; EventSource reconnects on its own. */
export function useStream<T>(url: string | null, event: string, onData: (data: T) => void): StreamStatus {
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const cb = useRef(onData);
  cb.current = onData;
  useEffect(() => {
    if (!url) return;
    setStatus("connecting");
    const es = new EventSource(url, { withCredentials: true });
    es.addEventListener(event, (e) => {
      setStatus("live");
      cb.current(JSON.parse((e as MessageEvent).data) as T);
    });
    es.onopen = () => setStatus("live");
    es.onerror = () => setStatus("reconnecting");
    return () => es.close();
  }, [url, event]);
  return status;
}

/** Re-render every `ms` so relative times ("in 4 min") stay current. */
export function useNow(ms = 15_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
