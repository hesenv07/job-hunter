import { createServer, type IncomingMessage, type Server } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

const FORMS = join(dirname(fileURLToPath(import.meta.url)), "../../fixtures/forms");

export interface Submission {
  path: string;
  fields: Record<string, string[]>;
  files: { field: string; filename: string; size: number; content: string }[];
}

export interface FixtureServer {
  base: string;
  submissions: Submission[];
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipart(body: Buffer, boundary: string): Pick<Submission, "fields" | "files"> {
  const fields: Record<string, string[]> = {};
  const files: Submission["files"] = [];
  const delim = Buffer.from(`--${boundary}`);
  let pos = body.indexOf(delim);
  while (pos >= 0) {
    const next = body.indexOf(delim, pos + delim.length);
    if (next < 0) break;
    const part = body.subarray(pos + delim.length + 2, next - 2); // strip CRLF around
    const headEnd = part.indexOf("\r\n\r\n");
    if (headEnd > 0) {
      const head = part.subarray(0, headEnd).toString("utf8");
      const data = part.subarray(headEnd + 4);
      const name = /name="([^"]*)"/.exec(head)?.[1] ?? "";
      const filename = /filename="([^"]*)"/.exec(head)?.[1];
      if (filename !== undefined) {
        if (filename) files.push({ field: name, filename, size: data.length, content: data.toString("utf8").slice(0, 2000) });
      } else (fields[name] ??= []).push(data.toString("utf8"));
    }
    pos = next;
  }
  return { fields, files };
}

/** Serves fixtures/forms/<ats>/<name>.html on 127.0.0.1 and records POSTs to /submit/<ats>. */
export async function startFixtureServer(): Promise<FixtureServer> {
  const submissions: Submission[] = [];
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname.startsWith("/submit/")) {
      const ats = url.pathname.slice("/submit/".length).replace(/[^a-z]/g, "");
      const body = await readBody(req);
      const ct = req.headers["content-type"] ?? "";
      let parsed: Pick<Submission, "fields" | "files">;
      const m = /boundary=(.+)$/.exec(ct);
      if (m) parsed = parseMultipart(body, m[1]);
      else {
        const f: Record<string, string[]> = {};
        for (const [k, v] of new URLSearchParams(body.toString("utf8"))) (f[k] ??= []).push(v);
        parsed = { fields: f, files: [] };
      }
      submissions.push({ path: url.pathname, ...parsed });
      const form = '<form id="application-form"><p role="alert">Something went wrong. Please review your application.</p></form>';
      if (url.pathname.endsWith("-noconfirm")) { res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><body>${form}</body>`); return; }
      if (url.pathname.endsWith("-captchaafter")) { res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><body>${form}<div class="g-recaptcha" data-sitekey="x" style="height:80px">verify</div></body>`); return; }
      res.writeHead(303, { location: `/${ats}/confirmation.html` });
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/greenhouse/redirect.html") {
      res.writeHead(302, { location: "http://evil.example.test/steal" }).end();
      return;
    }
    if (req.method === "GET") {
      const rel = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
      const file = join(FORMS, rel);
      if (file.startsWith(FORMS) && existsSync(file) && file.endsWith(".html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(readFileSync(file));
        return;
      }
    }
    res.writeHead(404).end("not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    submissions,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}
