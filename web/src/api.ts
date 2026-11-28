import { mockRequest } from "./mock";

export const MOCK = typeof location !== "undefined" && new URLSearchParams(location.search).get("mock") === "1";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  if (MOCK) return mockRequest(method, path, body) as Promise<T>;
  const headers: Record<string, string> = {};
  if (method !== "GET") {
    headers["X-Job-Hunter"] = "1";
    headers["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("down", 0);
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {
      /* not json: dev proxy returns 5xx when the server is down */
    }
    throw new ApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

export const get = <T,>(p: string) => api<T>("GET", p);
export const post = <T,>(p: string, b?: unknown) => api<T>("POST", p, b ?? {});
export const put = <T,>(p: string, b?: unknown) => api<T>("PUT", p, b ?? {});

export function screenshotUrl(name: string): string {
  if (MOCK) return "data:image/svg+xml;utf8," + encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='640' height='400'><rect width='100%' height='100%' fill='#dde3ee'/><text x='50%' y='50%' text-anchor='middle' font-family='sans-serif' font-size='20' fill='#456'>${name.replace(/[^\w.-]/g, "")}</text></svg>`,
  );
  return `/api/screenshots/${encodeURIComponent(name)}`;
}
