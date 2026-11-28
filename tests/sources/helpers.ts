import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Http } from "../../src/sources/http.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../../fixtures/sources");
export const fixtureText = (name: string) => readFileSync(join(dir, name), "utf8");
export const fixtureJson = (name: string): unknown => JSON.parse(fixtureText(name));

/** Fake Http routing by URL prefix; unknown URLs throw. */
export function fakeHttp(routes: Record<string, unknown | (() => unknown)>): Http & { calls: string[] } {
  const calls: string[] = [];
  const find = (url: string) => {
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) throw new Error(`no route for ${url}`);
    const v = routes[key];
    return typeof v === "function" ? (v as () => unknown)() : v;
  };
  return {
    calls,
    async text(url) {
      return find(url) as string;
    },
    async json<T>(url: string) {
      return find(url) as T;
    },
    async postJson<T>(url: string) {
      return find(url) as T;
    },
    async robotsAllowed() {
      return true;
    },
  };
}
