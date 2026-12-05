import { useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: string[]) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      headers: init.body ? { "Content-Type": "application/json" } : undefined,
      body: init.body ? JSON.stringify(init.body) : undefined,
      credentials: "same-origin",
      signal: init.signal,
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, "Can't reach the server right now. Check your connection and try again.");
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.details);
  return data as T;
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
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Upload failed (${res.status})`, data?.details);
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
