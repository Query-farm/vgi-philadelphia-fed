/** Curated publisher boundaries with live file discovery; no arbitrary URL fetching. */
import { load } from "cheerio";
import { type Artifact, hash, jsonArtifact, SourceClient, SourceError } from "./source.ts";
import { object } from "./values.ts";

export interface Dataset {
  id: string;
  title: string;
  bank: string;
  description: string;
  landingUrl: string;
  termsUrl: string;
  attribution: string;
  fredCoverage: "partial" | "not_applicable" | "unverified";
  fredNotes: string;
  revisionPolicy: string;
  notes: string;
  /** Include only links belonging to this dataset, never navigation or unrelated research. */
  filePattern: RegExp;
  pages?: string[];
  /** One bounded level of publisher detail pages, e.g. SPF variable pages. */
  childPagePattern?: RegExp;
  fixedFiles?: { url: string; title: string }[];
  /** Public publisher JSON maps used by client-rendered download centers. */
  jsonIndexUrls?: string[];
}
export interface Publication {
  id: string;
  url: string;
  title: string;
  format: string;
  page: Artifact;
}

export function links(artifact: Artifact): { url: string; title: string }[] {
  const document = load(new TextDecoder().decode(artifact.bytes));
  const result = new Map<string, { url: string; title: string }>();
  document("a[href], mnt-link[href]").each((_, element) => {
    const raw = document(element).attr("href");
    if (!raw) return;
    let url: URL;
    try {
      url = new URL(raw, artifact.url);
    } catch {
      return;
    }
    if (url.protocol !== "https:" || url.username || url.password) return;
    url.hash = "";
    for (const [key, value] of [...url.searchParams])
      if (!value && /^\d{4}(?:-?\d{2}){2}$/.test(key)) url.searchParams.delete(key);
    // Sitecore cache hashes and language selectors are not dataset identities.
    for (const key of ["sc_lang", "hash", "la"]) url.searchParams.delete(key);
    const title = document(element).text().replace(/\s+/g, " ").trim();
    const old = result.get(url.href);
    if (!old || title.length > old.title.length) result.set(url.href, { url: url.href, title });
  });
  return [...result.values()];
}

export class Registry {
  readonly sources: SourceClient;
  constructor(
    readonly datasets: readonly Dataset[],
    hosts: string[],
  ) {
    if (new Set(datasets.map((d) => d.id)).size !== datasets.length) throw new Error("Duplicate dataset IDs");
    this.sources = new SourceClient({ hosts, fixtureDirectory: process.env.FED_FIXTURE_DIR });
  }
  dataset(id: string): Dataset {
    const dataset = this.datasets.find((d) => d.id === id);
    if (!dataset) throw new SourceError(`Unknown dataset_id: ${id}; query the datasets table`);
    return dataset;
  }
  async files(id: string): Promise<Publication[]> {
    const dataset = this.dataset(id);
    const pages = new Set([dataset.landingUrl, ...(dataset.pages ?? [])]);
    const root = await this.sources.get(dataset.landingUrl);
    if (dataset.childPagePattern) {
      for (const link of links(root)) if (dataset.childPagePattern.test(link.url)) pages.add(link.url);
    }
    if (pages.size > 100) throw new SourceError("Publisher page discovery exceeds 100 pages; update the adapter");
    const result = new Map<string, Publication>();
    const add = (url: string, title: string, page: Artifact) => {
      if (!dataset.filePattern.test(url)) return;
      const format = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? "unknown";
      if (!["xlsx", "xls", "csv", "zip", "pdf", "json", "txt"].includes(format)) return;
      result.set(url, { id: hash(url).slice(0, 20), url, title, format, page });
    };
    // Bounded concurrency avoids placing a burst of requests on small research sites.
    const urls = [...pages];
    for (let offset = 0; offset < urls.length; offset += 4) {
      const batch = await Promise.all(urls.slice(offset, offset + 4).map((url) => this.sources.get(url)));
      for (const page of batch) for (const link of links(page)) add(link.url, link.title, page);
    }
    for (const file of dataset.fixedFiles ?? []) add(file.url, file.title, root);
    for (const url of dataset.jsonIndexUrls ?? []) {
      const page = await this.sources.get(url);
      const payload = object(jsonArtifact(page), "Publisher download index");
      for (const [title, value] of Object.entries(object(payload.data, "Publisher download index.data"))) {
        const link = typeof value === "string" ? value : object(value, title).file_path;
        if (typeof link !== "string") throw new SourceError(`Publisher download index has no URL for ${title}`);
        add(link, title, page);
      }
    }
    if (!result.size) throw new SourceError(`No published files found for ${id}; the publisher page may have changed`);
    return [...result.values()].sort((a, b) => a.url.localeCompare(b.url));
  }
  async artifact(datasetId: string, fileId: string): Promise<{ artifact: Artifact; file: Publication }> {
    const file = (await this.files(datasetId)).find((f) => f.id === fileId);
    if (!file) throw new SourceError(`Unknown file_id for ${datasetId}: ${fileId}; refresh files(dataset_id)`);
    return { file, artifact: await this.sources.get(file.url) };
  }
}
