import { describe, expect, test } from "bun:test";
import type { Fetcher } from "../src/data/source.ts";
import { retryDelay, SourceClient, SourceError } from "../src/data/source.ts";
import { dateRange, decimal, isoDate, number } from "../src/data/values.ts";

const URL = "https://data.example.test/data.json";
const client = (fetcher: Fetcher, extra: Partial<ConstructorParameters<typeof SourceClient>[0]> = {}) =>
  new SourceClient({ hosts: ["data.example.test"], fetcher, sleep: async () => {}, ...extra });

describe("source downloads", () => {
  test("deduplicates requests and preserves provenance until cache expiry", async () => {
    let calls = 0;
    let now = 1_000;
    const source = client(
      (async () => {
        calls++;
        return new Response('{"ok":true}', { headers: { "last-modified": "Wed, 02 Dec 2026 00:00:00 GMT" } });
      }) as Fetcher,
      { now: () => now, ttlMs: 100 },
    );
    const [a, b] = await Promise.all([source.get(URL), source.get(URL)]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
    expect(a.sha256).toHaveLength(64);
    expect(a.retrievedAt).toBe("1970-01-01T00:00:01.000Z");
    expect(a.lastModified).toBe("Wed, 02 Dec 2026 00:00:00 GMT");
    await source.get(URL);
    expect(calls).toBe(1);
    now += 101;
    await source.get(URL);
    expect(calls).toBe(2);
  });

  test("retries 429 and transient failures, respecting Retry-After", async () => {
    let calls = 0;
    const delays: number[] = [];
    const source = client(
      (async () =>
        ++calls === 1
          ? new Response("busy", { status: 429, headers: { "retry-after": "2" } })
          : new Response("ok")) as Fetcher,
      {
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );
    await source.get(URL);
    expect(calls).toBe(2);
    expect(delays).toEqual([2000]);
  });

  test("never retries permanent HTTP failures or caches failed responses", async () => {
    let calls = 0;
    const source = client((async () => {
      calls++;
      return new Response("missing", { status: 404 });
    }) as Fetcher);
    await expect(source.get(URL)).rejects.toThrow("HTTP 404");
    await expect(source.get(URL)).rejects.toThrow("HTTP 404");
    expect(calls).toBe(2);
  });

  test("fails when a requested wait would exceed the total retry budget", async () => {
    const source = client(
      (async () => new Response("busy", { status: 429, headers: { "retry-after": "100" } })) as Fetcher,
    );
    await expect(source.get(URL)).rejects.toThrow("Retry-After exceeds deadline");
  });

  test("checks advertised and streamed size limits", async () => {
    const advertised = client((async () => new Response("a", { headers: { "content-length": "100" } })) as Fetcher, {
      maxBytes: 4,
    });
    await expect(advertised.get(URL)).rejects.toThrow("exceeds 4 bytes");
    const streamed = client((async () => new Response("abcdef")) as Fetcher, { maxBytes: 4 });
    await expect(streamed.get(URL)).rejects.toThrow("exceeds 4 bytes");
  });

  test("rejects unapproved destinations, including redirects", async () => {
    let calls = 0;
    const source = client((async () => {
      calls++;
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } });
    }) as Fetcher);
    await expect(source.get("https://other.example.test/data")).rejects.toBeInstanceOf(SourceError);
    expect(calls).toBe(0);
    await expect(source.get(URL)).rejects.toThrow("outside the configured public data hosts");
    expect(calls).toBe(1);
  });

  test("evicts least-recently-used artifacts within the byte budget", async () => {
    let calls = 0;
    const source = client(
      (async () => {
        calls++;
        return new Response("1234");
      }) as Fetcher,
      { cacheBytes: 4 },
    );
    await source.get(URL);
    await source.get(`${URL}?b`);
    await source.get(URL);
    expect(calls).toBe(3);
  });
});

test("Retry-After supports seconds, dates and invalid values", () => {
  expect(retryDelay("3", 0, 10)).toBe(3000);
  expect(retryDelay("Thu, 01 Jan 1970 00:00:10 GMT", 1000, 10)).toBe(9000);
  expect(retryDelay("broken", 0, 10)).toBe(10);
});

test("decimal source money remains exact beyond the JavaScript safe integer limit", () => {
  expect(decimal("9007199254740993.21", "amount")).toBe(900719925474099321n);
  expect(decimal("-0.25", "amount")).toBe(-25n);
  expect(decimal("100", "amount")).toBe(10000n);
  expect(decimal("", "amount")).toBeNull();
  expect(() => decimal("0.001", "amount")).toThrow("invalid DECIMAL");
  expect(() => decimal(9007199254740992, "amount")).toThrow("exact numeric string");
});

test("missing numeric values differ from corrupt values", () => {
  expect(number("#N/A", "observation")).toBeNull();
  expect(number("", "observation")).toBeNull();
  expect(number("0", "observation")).toBe(0);
  expect(() => number("not reported", "observation")).toThrow("invalid number");
  expect(() => number("Infinity", "observation")).toThrow();
});

test("calendar dates and ranges are checked at bind", () => {
  expect(isoDate("2024-02-29", "date")).toBe("2024-02-29");
  expect(() => isoDate("2025-02-29", "date")).toThrow("invalid calendar date");
  expect(() => dateRange("2026-01-02", "2026-01-01")).toThrow("on or before");
});

test("resumed cursors pin provenance and reject changed upstream bytes", async () => {
  const { sourceSnapshot } = await import("../src/data/source.ts");
  const url = "https://example.org/a";
  let content = "first";
  let clock = 0;
  const client = new SourceClient({
    hosts: ["example.org"],
    ttlMs: 0,
    now: () => clock,
    fetcher: async () => new Response(content),
  });
  const first = await sourceSnapshot("", () => client.get(url));
  clock = 1000;
  const resumed = await sourceSnapshot(first.snapshot, () => client.get(url));
  expect(resumed.value.retrievedAt).toBe(first.value.retrievedAt);
  content = "changed";
  await expect(sourceSnapshot(first.snapshot, () => client.get(url))).rejects.toThrow("Source changed during query");
});
