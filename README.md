# Philadelphia Fed

Professional forecasts, real-time vintages, Livingston surveys and Tealbook research files from the Philadelphia Fed. A TypeScript VGI worker for DuckDB, version 0.1.0. It reads public publisher APIs and files directly; no upstream API key is required.

## Run locally

Requires Bun 1.3 and, for checks, uv. From this checkout:

```sh
bun install --frozen-lockfile
make check
```

With stock DuckDB 2.0.0, install the signed VGI extension and attach the absolute worker path:

```sql
SET allow_extension_repositories = 'allowed';
CREATE EXTENSION REPOSITORY IF NOT EXISTS query_farm
WITH PREFIX 'https://duckdb-extensions.query.farm';
INSTALL vgi FROM query_farm;
LOAD vgi FROM query_farm;
ATTACH 'philadelphia_fed' (TYPE vgi, LOCATION '/absolute/path/vgi-philadelphia-fed/bin/vgi-philadelphia-fed-worker');
SELECT dataset_id, title, fred_coverage FROM philadelphia_fed.data.datasets ORDER BY dataset_id;
```

Replace the absolute path with your checkout. `bin/vgi-philadelphia-fed-worker` finds its own source directory. A standalone executable can instead be built with `bun build src/worker.ts --compile --outfile dist/vgi-philadelphia-fed-worker`; use its absolute path in `LOCATION` without Bun installed on the consumer machine. Release archives and hosted endpoints have not been published as part of this local delivery.

## Coverage and typed interfaces

The registry contains 162 variable/family entries across the Survey of Professional Forecasters (SPF), Real-Time Data Set for Macroeconomists (RTDSM), Livingston Survey and released Greenbook/Tealbook files. Discovery is per variable, including individual forecasts, summaries, dispersion and probabilities where the publisher links them.

`research.spf_responses(dataset_id, file_id, sheet_name, source_measure := '')` normalizes YEAR/QUARTER workbooks to long observations. `survey_year` and `survey_quarter` describe the forecast origin. `source_measure` retains the publisher's horizon or probability-bin label; it is not an inferred target date. Respondent IDs remain text, and aggregate files may have no respondent ID. `value_text` preserves the source representation; missing values become NULL only in the typed numeric column. RTDSM vintage columns and released Tealbook forecast dates remain available through the original-cell interface.

```sql
SELECT survey_year, count(value) AS available_forecasts, avg(value) AS mean_forecast
FROM philadelphia_fed.research.spf_responses(
  'spf_ngdp', '0ada8dc15e2bad95e15b', 'NGDP', source_measure := 'NGDP2')
WHERE survey_year >= 2020
GROUP BY survey_year ORDER BY survey_year;
```

Official sources: [SPF](https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/survey-of-professional-forecasters), [RTDSM](https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/real-time-data-set-for-macroeconomists), [Livingston](https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/livingston-survey), and [Greenbook data](https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/greenbook-data). Cite the dataset and release; inspect its documentation before combining variables, probability bins, horizons or vintages. The current published archive does not prove historical real-time availability of every file.

## Discover and read publications

```sql
SELECT file_id, title, format, file_url FROM philadelphia_fed.data.files('spf_ngdp') ORDER BY title;
SELECT * FROM philadelphia_fed.data.sheets('spf_ngdp', '0ada8dc15e2bad95e15b');
SELECT * FROM philadelphia_fed.data.columns('spf_ngdp', '0ada8dc15e2bad95e15b', 'NGDP');
SELECT source_row, record_json, source_sha256
FROM philadelphia_fed.data.records('spf_ngdp', '0ada8dc15e2bad95e15b', 'NGDP', row_limit := 5)
ORDER BY source_row;
```

File IDs identify canonical source URLs, not content versions. Discover files again when a link disappears. IDs shown above were verified on 2026-12-04. `source_sha256` identifies the bytes actually read. PDF/codebook links are discoverable documentation; PDF extraction is not provided. For ZIP files, call `data.archive_members(dataset_id, file_id)` and pass an exact supported CSV/XLS/XLSX `member` to the reading functions. The New York catalog omits archive inspection because its curated publication examples are direct workbooks.

Use `data.cells(..., header_row := 0, row_limit := 5)` to inspect title/header/units rows. Then select the correct one-based `header_row` (default 1; 0 means no header). `records` emits positional JSON keys `c0001`, `c0002`, etc.; `columns` maps them to labels without losing duplicate or empty headers. Nonblank cell values remain strings, blank cells are NULL, and source missing codes stay unchanged. Excel serial dates remain serials; `cells` also exposes source formatting. Cached formula values are read without executing formulas. Leading zeros and CSV decimal precision are preserved; numeric Excel cells retain the precision in the source workbook.

`row_offset` counts source rows after the header; `row_limit` defaults to 10,000 and is capped at 250,000. Page explicitly to retrieve more. Generic publication readers do not infer weights, economic units, seasonal adjustment or target dates. Read the dataset notes and source codebooks before joining or aggregating.

## Provenance and operational behavior

Each source read carries its URL, SHA-256, UTC retrieval timestamp and publisher Last-Modified header when supplied. Directory rows describe the index page; observation rows describe the downloaded artifact. Retrieval time is not a vintage, release date or historical availability timestamp. The process-local cache is not an archive; retain source bytes alongside hashes for reproducible analysis. FRED coverage is recorded conservatively: `unverified` means no field-by-field audit, and `not_applicable` applies to observation structures such as respondent microdata.

Only curated HTTPS publisher hosts and discovered files are fetched. Redirects are checked at each hop. Fetches retry network/429/5xx failures, honor Retry-After and have per-attempt and overall deadlines. Downloads are limited to 64 MiB; a 128 MiB cache expires after 15 minutes. ZIP preflight caps expanded bytes at 256 MiB and member count at 10,000. Worksheets/CSVs are bounded by row, column and cell counts. Oversized, malformed, changed or unavailable sources fail explicitly. There is no empty-result or stale-cache fallback.

Arrow output uses resumable 2,048-row batches. The cursor carries content hashes and original provenance so resumed HTTP calls fail if the source changes mid-query instead of mixing versions. This also means long queries may fail when a publisher replaces a live file; retry against a retained version where available. Large sheets can be reparsed between batches; materialize a DuckDB table for repeated analysis.

## Validation and maintenance

```sh
make check             # Biome, strict TypeScript, unit, all transports, stock DuckDB, metadata
make test-artifact     # compile and test the copied binary outside this checkout
make smoke-live        # opt-in live stock-DuckDB assertions; writes validation/live-duckdb.json
make export-catalog    # lint/verify plus measured protocol for Orchard
bun scripts/smoke-sources.ts spf_ngdp  # dimensions/hashes only; pass more dataset IDs as needed
```

Deterministic checks use synthetic files under `test/fixtures` through `FED_FIXTURE_DIR`; leave that variable unset for real data. Missing fixtures never fall through to the internet. Live checks are separate and may fail after publisher changes; investigate the source before changing expected behavior. The verification manifest is `vgi-worker.json`. Exported catalog metadata is in `validation/catalog.json`. `make lint-ai` is an optional L3 documentation/agent review requiring the Claude CLI; it has not been run for this delivery.

CI covers Linux/Windows SQL transports, static checks, metadata, Docker health and a compiled artifact. Local validation covers macOS arm64; it does not claim that hosted CI, cross-platform binaries or a Docker image have already run. Original starter recipes and their tests remain under `examples/`; sample functions are not in the production catalog.

Generated from [Query-farm/vgi-starter-typescript](https://github.com/Query-farm/vgi-starter-typescript) commit `0df9d374915bde9ed9608b9cce1952443a203676` (template 1.4.1). Resolved SDKs: `@query-farm/vgi` 0.52.1 and `@query-farm/vgi-rpc` 0.30.1. Preserve the tested minor constraints and use `make template-diff` for upstream updates. Validation uses Haybarn 2.0.1rc3 (engine 2.0.1, Orchard protocol 3.4) and stock DuckDB 2.0.0 with signed Query Farm VGI. Source metadata and dependencies are independent of publication status.

## HTTP and Orchard handoff

`make run-http` starts the worker on 127.0.0.1:8000. The starter's HTTP authentication, Orchard hosted-mode support and Docker/release workflows are retained. Do not expose an unauthenticated listener publicly. The release workflow gates on CI before building signed archives. No deployment is needed to use the local binary.

Run `make export-catalog` to generate verified metadata for Orchard. Public catalog ingestion requires a published versioned release and a normal harvest of its distributable artifacts. Local verification reports are generated under the Git-ignored `validation/` directory; they can be reproduced with the commands above.

## License

The worker code is [0BSD](LICENSE). Publisher terms, third-party input licenses and dataset attribution apply separately; consult each row's `terms_url`, `attribution` and notes. This is a Query.Farm integration, not a Federal Reserve endorsement.

## Support

Report reproducible parsing or schema issues to the project maintainer with the dataset ID, file ID, source hash and query. Avoid attaching respondent records unnecessarily. Support is best-effort; source layouts, availability and published definitions can change.
