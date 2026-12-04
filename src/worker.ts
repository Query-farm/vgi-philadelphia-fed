/**
 * The worker entry point.
 *
 *   bin/vgi-philadelphia-fed-worker                      # stdio: what DuckDB launches by default
 *   bin/vgi-philadelphia-fed-worker --http --port 8000   # HTTP: for Docker / hosted deploys
 *   bin/vgi-philadelphia-fed-worker --help
 *
 * Attach it from DuckDB:
 *
 *   ATTACH 'philadelphia_fed' (TYPE vgi, LOCATION '/abs/path/to/bin/vgi-philadelphia-fed-worker');
 */

import { CATALOG } from "./catalog.ts";
import { serve } from "./cli.ts";
import { CATALOG_DOC_LLM, SOURCE_URL, VERSION } from "./meta.ts";

if (import.meta.main) {
  serve(CATALOG, { version: VERSION, doc: CATALOG_DOC_LLM, repositoryUrl: SOURCE_URL });
}
