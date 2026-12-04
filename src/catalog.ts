import type { CatalogDescriptor } from "@query-farm/vgi";
import { publicationSchema } from "./data/publications.ts";
import { registry } from "./datasets.ts";
import { spfResponses } from "./forecasts.ts";
import { CATALOG_COMMENT, CATALOG_NAME, CATALOG_TAGS, SCHEMA_TAGS, SOURCE_URL } from "./meta.ts";
export const CATALOG: CatalogDescriptor = {
  name: CATALOG_NAME,
  comment: CATALOG_COMMENT,
  tags: CATALOG_TAGS,
  sourceUrl: SOURCE_URL,
  schemas: [
    {
      path: ["research"],
      comment: "Typed Philadelphia Fed forecast responses.",
      functions: [spfResponses],
      tags: {
        ...SCHEMA_TAGS,
        "vgi.title": "Forecast Responses",
        "vgi.categories": JSON.stringify([
          { name: "research", title: "Forecasts", description: "Individual and aggregate forecast responses." },
        ]),
        "vgi.example_queries": JSON.stringify(spfResponses.meta.examples ?? []),
      },
    },
    publicationSchema(registry, {
      dataset: "spf_ngdp",
      sheet: "NGDP",
      archiveDataset: "tealbook",
      file: "0ada8dc15e2bad95e15b",
      archive: "ea82f2413a6b00f243d2",
      member: "",
    }),
  ],
};
