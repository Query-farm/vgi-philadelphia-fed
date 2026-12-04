/**
 * Discovery metadata: the one file to edit when you rename or extend the worker.
 *
 * DuckDB, coding agents and the `vgi-lint` metadata checker all read these
 * tags. Keep every object documented and `make lint-explain` stays at 100.
 *
 * - Catalog-level tags (title, license, author, links, long description) live in
 *   `CATALOG_TAGS` below.
 * - Every function carries `objectTags(...)`: a title, a category from
 *   `SCHEMA_CATEGORIES`, search keywords, and LLM- and human-facing docs.
 */

import { field, type VgiDataType, type VgiField } from "@query-farm/vgi";

export const CATALOG_NAME = "philadelphia_fed";
export const VERSION = "0.1.0";

export const SOURCE_URL = "https://github.com/Query-farm/vgi-philadelphia-fed";

/**
 * Categories group functions in docs and agent tools. Every object's
 * `vgi.category` must name one of these.
 */
export const SCHEMA_CATEGORIES = [
  {
    name: "markets",
    title: "Market operations",
    description: "Securities holdings, primary dealers and monetary policy operations.",
  },
  {
    name: "research",
    title: "Economic research",
    description: "Published Federal Reserve survey and research datasets.",
  },
  { name: "discovery", title: "Dataset discovery", description: "Sources, access conditions and FRED coverage." },
  { name: "text", title: "Text", description: "Functions that build or transform strings." },
  { name: "generators", title: "Generators", description: "Table functions that generate rows." },
  { name: "api", title: "REST APIs", description: "Table functions that read from HTTP APIs." },
] as const;

export type Category = (typeof SCHEMA_CATEGORIES)[number]["name"];

/** Turn `"a, b, c"` into the JSON array string `vgi.keywords` requires. */
export function keywordsArray(keywords: string): string {
  return JSON.stringify(
    keywords
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean),
  );
}

/** Build the standard per-object discovery tags. */
export function objectTags(opts: {
  title: string;
  category: Category;
  keywords: string;
  docLlm: string;
  docMd: string;
}): Record<string, string> {
  return {
    "vgi.title": opts.title,
    "vgi.category": opts.category,
    "vgi.keywords": keywordsArray(opts.keywords),
    "vgi.doc_llm": opts.docLlm,
    "vgi.doc_md": opts.docMd,
  };
}

/** Build an Arrow field whose `comment` shows up in DuckDB's `DESCRIBE` and agent tools. */
export function column(name: string, type: VgiDataType, comment: string, nullable = true): VgiField {
  return field(name, type, nullable, new Map([["comment", comment]]));
}

export const CATALOG_DOC_LLM =
  "Professional forecasts, real-time vintages, Livingston surveys and Tealbook research files from the Philadelphia Fed. Use this catalog when research requires original publication layouts, cross-sections, respondent records or native vintage labels. Source cells retain original identifiers and missing codes. File provenance distinguishes retrieval time from publication dates. No upstream API key is required. Source terms apply separately from the software license.";
export const CATALOG_DOC_MD =
  CATALOG_DOC_LLM +
  "\n\nThe process-local source cache is bounded and expires after 15 minutes. Failed downloads raise errors. Source cells are returned as strings; no formulas, weights or economic transformations are applied automatically. Inspect source notes and codebooks before analysis.\n\n[Publisher documentation](https://www.philadelphiafed.org/surveys-and-data/ngdp).";
export const CATALOG_COMMENT =
  "Professional forecasts, real-time vintages, Livingston surveys and Tealbook research files from the Philadelphia Fed.";
export const SCHEMA_COMMENT = CATALOG_COMMENT;
export const AGENT_TEST_TASKS = [
  {
    name: "individual_forecasts",
    prompt:
      "Read individual nominal-GDP forecasts with source measure NGDP2 for surveys conducted in 2025, retaining respondent IDs.",
  },

  {
    name: "datasets",
    prompt: "List available datasets and their revision policies.",
  },
  {
    name: "files",
    prompt: "Find published files for spf_ngdp.",
  },
  {
    name: "sheets",
    prompt: "Inspect the worksheets in the example data file.",
  },
  {
    name: "columns",
    prompt: "Inspect the source column labels in the example sheet.",
  },
  {
    name: "records",
    prompt: "Preview five unmodified records from the example sheet.",
  },
  {
    name: "cells",
    prompt: "Inspect the first five source rows including title and header cells.",
  },
  {
    name: "archives",
    prompt: "List the members of the example public historical archive.",
  },
];
export const CATALOG_TAGS: Record<string, string> = {
  "vgi.title": "Philadelphia Forecasts",
  "vgi.subtitle": "Forecast surveys and real-time macroeconomic vintages.",
  "vgi.doc_llm": CATALOG_DOC_LLM,
  "vgi.doc_md": CATALOG_DOC_MD,
  "vgi.source_url": SOURCE_URL,
  "vgi.icon_url": "https://query.farm/media-kit/products/vgi/vgi-logo.png",
  "vgi.license": "0BSD",
  "vgi.author": "Query.Farm",
  "vgi.copyright": "Copyright 2026 Query.Farm LLC",
  "vgi.keywords": keywordsArray("Federal Reserve, economics, research, public data, vintages, DuckDB"),
  "vgi.support_contact": `${SOURCE_URL}/issues`,
  "vgi.support_policy_url": `${SOURCE_URL}#support`,
  "vgi.agent_test_tasks": JSON.stringify(AGENT_TEST_TASKS),
};
export const SCHEMA_TAGS: Record<string, string> = {
  "vgi.title": "Published Data",
  domain: "economics",
  "vgi.keywords": CATALOG_TAGS["vgi.keywords"] ?? "[]",
  "vgi.doc_llm": CATALOG_DOC_LLM,
  "vgi.doc_md": CATALOG_DOC_MD,
  "vgi.categories": JSON.stringify(SCHEMA_CATEGORIES),
};
