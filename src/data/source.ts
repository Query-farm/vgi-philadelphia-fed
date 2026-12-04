/** Bounded, retrying downloads with provenance and a process-local artifact cache. */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface Artifact {
  bytes: Uint8Array;
  url: string;
  sha256: string;
  retrievedAt: string;
  lastModified: string | null;
}

type Snapshot = Record<string, { sha256: string; retrievedAt: string; lastModified: string | null }>;
const snapshotContext = new AsyncLocalStorage<{ expected: Snapshot; observed: Snapshot }>();

/** A cursor can resume in another HTTP process; fail instead of mixing changed source versions. */
export async function sourceSnapshot<T>(
  previous: string,
  work: () => Promise<T>,
): Promise<{ value: T; snapshot: string }> {
  const expected: Snapshot = previous ? JSON.parse(previous) : {};
  const observed: Snapshot = {};
  const value = await snapshotContext.run({ expected, observed }, work);
  return { value, snapshot: JSON.stringify({ ...expected, ...observed }) };
}

interface CacheEntry {
  artifact: Artifact;
  expires: number;
}

export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface SourceOptions {
  hosts: readonly string[];
  maxBytes?: number;
  cacheBytes?: number;
  ttlMs?: number;
  timeoutMs?: number;
  attempts?: number;
  fixtureDirectory?: string;
  fetcher?: Fetcher;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Upstream failures are errors, never empty tables or implicit zero observations. */
export class SourceError extends Error {
  override name = "SourceError";
}

export function hash(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export class SourceClient {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly pending = new Map<string, Promise<Artifact>>();
  private cacheSize = 0;
  private readonly now: () => number;
  private readonly fetcher: Fetcher;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: SourceOptions) {
    this.now = options.now ?? Date.now;
    this.fetcher = options.fetcher ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private validate(url: string): URL {
    const parsed = new URL(url);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      !this.options.hosts.includes(parsed.hostname)
    ) {
      throw new SourceError(`Source URL is outside the configured public data hosts: ${parsed.hostname}`);
    }
    return parsed;
  }

  /** Concurrent requests for the same artifact share one download. */
  async get(url: string): Promise<Artifact> {
    const artifact = await this.getCached(url);
    const context = snapshotContext.getStore();
    if (!context) return artifact;
    const expected = context.expected[url];
    if (expected && expected.sha256 !== artifact.sha256)
      throw new SourceError(`Source changed during query: ${url}; retry the query`);
    const pinned = expected ? { ...artifact, ...expected } : artifact;
    context.observed[url] = {
      sha256: pinned.sha256,
      retrievedAt: pinned.retrievedAt,
      lastModified: pinned.lastModified,
    };
    return pinned;
  }

  private async getCached(url: string): Promise<Artifact> {
    this.validate(url);
    const cached = this.cache.get(url);
    if (cached && cached.expires > this.now()) {
      this.cache.delete(url);
      this.cache.set(url, cached);
      return cached.artifact;
    }
    const active = this.pending.get(url);
    if (active) return active;
    const request = this.download(url).then((artifact) => {
      const old = this.cache.get(url);
      if (old) this.cacheSize -= old.artifact.bytes.byteLength;
      this.cache.delete(url);
      const budget = this.options.cacheBytes ?? 128 * 1024 * 1024;
      if (artifact.bytes.byteLength <= budget) {
        while (this.cacheSize + artifact.bytes.byteLength > budget) {
          const first = this.cache.entries().next().value;
          if (!first) break;
          this.cache.delete(first[0]);
          this.cacheSize -= first[1].artifact.bytes.byteLength;
        }
        this.cache.set(url, { artifact, expires: this.now() + (this.options.ttlMs ?? 900_000) });
        this.cacheSize += artifact.bytes.byteLength;
      }
      return artifact;
    });
    this.pending.set(url, request);
    try {
      return await request;
    } finally {
      this.pending.delete(url);
    }
  }

  private async download(url: string): Promise<Artifact> {
    const maxBytes = this.options.maxBytes ?? 64 * 1024 * 1024;
    if (this.options.fixtureDirectory) {
      const key = hash(url);
      const bytes = new Uint8Array(await readFile(join(this.options.fixtureDirectory, `${key}.bin`)));
      if (bytes.byteLength > maxBytes) throw new SourceError(`Fixture exceeds ${maxBytes} bytes`);
      const metadata: unknown = JSON.parse(await readFile(join(this.options.fixtureDirectory, `${key}.json`), "utf8"));
      if (
        !metadata ||
        typeof metadata !== "object" ||
        !("url" in metadata) ||
        metadata.url !== url ||
        !("retrievedAt" in metadata) ||
        typeof metadata.retrievedAt !== "string" ||
        !Number.isFinite(Date.parse(metadata.retrievedAt))
      ) {
        throw new SourceError(`Invalid fixture metadata for ${url}`);
      }
      return { bytes, url, sha256: hash(bytes), retrievedAt: metadata.retrievedAt, lastModified: null };
    }
    const attempts = this.options.attempts ?? 3;
    const deadline = this.now() + (this.options.timeoutMs ?? 60_000);
    for (let attempt = 0; attempt < attempts; attempt++) {
      const remaining = deadline - this.now();
      if (remaining <= 0) throw new SourceError(`Download deadline exceeded for ${url}`);
      const signal = AbortSignal.timeout(Math.min(remaining, 30_000));
      let response: Response;
      try {
        response = await this.request(url, signal);
      } catch (error) {
        if (error instanceof SourceError) throw error;
        if (attempt + 1 === attempts) throw new SourceError(`Download failed for ${url}: ${String(error)}`);
        await this.sleep(Math.min(250 * 2 ** attempt, Math.max(0, deadline - this.now())));
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        const retryable = response.status === 429 || response.status >= 500;
        if (!retryable || attempt + 1 === attempts) throw new SourceError(`GET ${url}: HTTP ${response.status}`);
        const delay = retryDelay(response.headers.get("retry-after"), this.now(), 250 * 2 ** attempt);
        if (this.now() + delay >= deadline)
          throw new SourceError(`GET ${url}: HTTP ${response.status}; Retry-After exceeds deadline`);
        await this.sleep(delay);
        continue;
      }
      if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
        await response.body?.cancel();
        throw new SourceError(`GET ${url}: response exceeds ${maxBytes} bytes`);
      }
      if (!response.body) throw new SourceError(`GET ${url}: empty response body`);
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          length += chunk.value.byteLength;
          if (length > maxBytes) throw new SourceError(`GET ${url}: response exceeds ${maxBytes} bytes`);
          chunks.push(chunk.value);
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw new SourceError(`GET ${url}: ${String(error)}`);
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return {
        bytes,
        url,
        sha256: hash(bytes),
        retrievedAt: new Date(this.now()).toISOString(),
        lastModified: response.headers.get("last-modified"),
      };
    }
    throw new SourceError(`No download attempts configured for ${url}`);
  }

  private async request(url: string, signal: AbortSignal): Promise<Response> {
    let current = url;
    for (let redirects = 0; redirects <= 5; redirects++) {
      this.validate(current);
      const response = await this.fetcher(current, {
        signal,
        redirect: "manual",
        headers: { "User-Agent": "vgi-fed-data/0.1 (+https://query.farm)", Accept: "*/*" },
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new SourceError(`GET ${current}: redirect without Location`);
      current = new URL(location, current).href;
    }
    throw new SourceError(`Too many redirects for ${url}`);
  }
}

export function retryDelay(value: string | null, now: number, fallback: number): number {
  if (value && /^\d+$/.test(value)) return Number(value) * 1000;
  const date = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(date) ? Math.max(0, date - now) : fallback;
}

export function jsonArtifact(artifact: Artifact): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(artifact.bytes));
  } catch {
    throw new SourceError(`Invalid JSON from ${artifact.url}`);
  }
}

export function provenance(artifact: Artifact) {
  return {
    source_url: artifact.url,
    source_sha256: artifact.sha256,
    retrieved_at: Date.parse(artifact.retrievedAt),
    source_last_modified: artifact.lastModified,
  };
}
