/** A consistent SQL interface to published tabular files and their documentation. */
import { bool, int32, type SchemaDescriptor, utf8 } from "@query-farm/vgi";
import { CATALOG_NAME, SCHEMA_TAGS } from "../meta.ts";
import type { Registry } from "./registry.ts";
import { provenance, SourceError } from "./source.ts";
import { asTable, type Column, PROVENANCE, rowsFunction } from "./table.ts";
import { archiveMembers, headers, readSheets, rowRecord, selectSheet } from "./workbook.ts";

export const str = (name: string, description: string, nullable = false): Column => ({
  name,
  description,
  nullable,
  type: utf8(),
  sql: "VARCHAR",
});
export const integer = (name: string, description: string): Column => ({
  name,
  description,
  nullable: false,
  type: int32,
  sql: "INTEGER",
});
const flag = (name: string, description: string): Column => ({
  name,
  description,
  nullable: false,
  type: bool,
  sql: "BOOLEAN",
});
export interface FileArgs {
  dataset_id: string;
  file_id: string;
}
export interface SheetArgs extends FileArgs {
  sheet_name: string;
  member: string;
}
export interface RowArgs extends SheetArgs {
  header_row: number;
  row_offset: number;
  row_limit: number;
}

export function publicationSchema(
  registry: Registry,
  example: { dataset: string; file: string; sheet: string; archive: string; member: string; archiveDataset?: string },
): SchemaDescriptor {
  const q = `${CATALOG_NAME}.data`;
  const exampleFile = `'${example.dataset}', '${example.file}'`;
  const exampleSheet = `${exampleFile}, '${example.sheet}'`;
  const datasetColumns = [
    str("dataset_id", "Stable worker dataset identifier."),
    str("title", "Publisher dataset title."),
    str("bank", "Publishing Federal Reserve Bank."),
    str("description", "Dataset content and granularity."),
    str("landing_url", "Publisher landing page and documentation."),
    str("terms_url", "Publisher terms; the worker software license does not license source data."),
    str("attribution", "Required or recommended publisher citation."),
    str("fred_coverage", "partial, not_applicable or unverified; never evidence of blanket absence from FRED."),
    str("fred_notes", "Coverage assessment and reasons to use the original publication."),
    str("revision_policy", "Publication, vintage and revision semantics."),
    str("notes", "Weights, units, breaks, access boundaries and limitations."),
  ];
  const datasets = rowsFunction({
    name: "datasets_source",
    title: "Dataset Directory",
    category: "discovery",
    offline: true,
    description: "Discover curated public datasets, attribution, revision semantics and FRED coverage.",
    docs: "Offline registry of supported publisher datasets. Source microdata and aggregate tables may have different availability lags. FRED coverage is explicitly partial or unverified; no negative search is treated as proof that a dataset is absent. Terms apply to source data separately from this worker's software license.",
    keywords: "Federal Reserve, datasets, discovery, FRED, licensing, revisions",
    columns: datasetColumns,
    load: () =>
      registry.datasets.map((d) => ({
        dataset_id: d.id,
        title: d.title,
        bank: d.bank,
        description: d.description,
        landing_url: d.landingUrl,
        terms_url: d.termsUrl,
        attribution: d.attribution,
        fred_coverage: d.fredCoverage,
        fred_notes: d.fredNotes,
        revision_policy: d.revisionPolicy,
        notes: d.notes,
      })),
    examples: [
      {
        sql: `SELECT dataset_id, title, fred_coverage FROM ${q}.datasets ORDER BY dataset_id`,
        description: "Browse supported public datasets",
      },
    ],
    executable: [
      {
        sql: `SELECT count(*) > 0 AS has_datasets FROM ${q}.datasets`,
        description: "Verify the offline dataset registry is populated",
        expected_result: [[true]],
      },
    ],
  });
  const fileArgs = { dataset_id: utf8(), file_id: utf8() };
  const fileDocs = {
    dataset_id: "Identifier from the datasets table.",
    file_id: "Exact stable file identifier returned by files(dataset_id).",
  };
  const validateFile = (a: FileArgs) => {
    registry.dataset(a.dataset_id);
    if (!/^[0-9a-f]{20}$/.test(a.file_id))
      throw new SourceError("file_id must be a 20-character identifier returned by files(dataset_id)");
  };
  const files = rowsFunction<{ dataset_id: string }>({
    name: "files",
    title: "Published Files",
    category: "discovery",
    description: "Discover current and historical file links from a dataset's publisher pages.",
    docs: "dataset_id is required. Returns data and documentation links; the title and filename retain publisher vintage labels. The provenance columns describe the index page, not the linked file. A changing URL does not imply immutable history. Refresh this directory when file identifiers stop resolving. Source-page changes raise an error if no matching files remain.",
    keywords: "releases, files, vintages, codebooks, source links",
    args: { dataset_id: utf8() },
    argDocs: { dataset_id: fileDocs.dataset_id },
    validate: (a) => {
      registry.dataset(a.dataset_id);
    },
    columns: [
      str("dataset_id", "Dataset identifier."),
      str("file_id", "Stable hash of the canonical publisher URL, not a content hash."),
      str("file_url", "Download URL on an allowed publisher host."),
      str("title", "Publisher link text; may contain a release or vintage label."),
      str("format", "Filename extension; content is validated when read."),
      flag("tabular", "CSV/XLS/XLSX files can be read directly; ZIP requires member selection."),
      ...PROVENANCE,
    ],
    load: async (a) =>
      (await registry.files(a.dataset_id)).map((f) => ({
        dataset_id: a.dataset_id,
        file_id: f.id,
        file_url: f.url,
        title: f.title,
        format: f.format,
        tabular: ["csv", "xls", "xlsx"].includes(f.format),
        ...provenance(f.page),
      })),
    examples: [
      {
        sql: `SELECT file_id, title, file_url FROM ${q}.files('${example.dataset}') ORDER BY file_url`,
        description: "Find publisher data and documentation files",
      },
    ],
  });
  const members = rowsFunction<FileArgs>({
    name: "archive_members",
    title: "Archive Members",
    category: "research",
    description: "Inspect the members of a public ZIP archive without extracting files to disk.",
    docs: "dataset_id and file_id are required. Only ZIP archives are accepted. Lists exact member names and expanded byte counts with outer-archive provenance; pass a supported CSV, XLS or XLSX member to sheets, columns or records. Archive size and member count are bounded. Nested ZIP archives are not read.",
    keywords: "ZIP, archive, historical data, public microdata",
    args: fileArgs,
    argDocs: fileDocs,
    validate: validateFile,
    columns: [
      str("member", "Exact archive member path, used only as an in-memory lookup key."),
      integer("expanded_bytes", "Declared uncompressed member size in bytes."),
      flag("tabular", "Whether this member has a supported tabular format."),
      ...PROVENANCE,
    ],
    load: async (a) => {
      const { artifact, file } = await registry.artifact(a.dataset_id, a.file_id);
      if (file.format !== "zip") throw new SourceError("archive_members requires a ZIP file");
      return archiveMembers(artifact.bytes).map((m) => ({
        member: m.name,
        expanded_bytes: m.size,
        tabular: /\.(csv|xlsx?)$/i.test(m.name),
        ...provenance(artifact),
      }));
    },
    examples: [
      {
        sql: `SELECT member, expanded_bytes FROM ${q}.archive_members('${example.archiveDataset ?? example.dataset}', '${example.archive}') ORDER BY member`,
        description: "Inspect a published archive before selecting a member",
      },
    ],
  });
  const sheets = rowsFunction<FileArgs & { member: string }>({
    name: "sheets",
    title: "Worksheets",
    category: "research",
    description: "List worksheet names and source dimensions in a workbook or CSV file.",
    docs: "dataset_id and file_id are required. Optional member selects an exact ZIP member; leave it empty for a direct workbook or CSV. CSV has one sheet named data. row_count includes headers, notes and interior blank rows. Counts are source dimensions before header selection. Excel date cells remain serial values; cell formatting is available through cells. No formulas are evaluated.",
    keywords: "worksheets, CSV, Excel, dimensions, metadata",
    args: { ...fileArgs, member: utf8() },
    argDefaults: { member: "" },
    argDocs: { ...fileDocs, member: "Exact archive member, or empty for a direct file." },
    validate: validateFile,
    columns: [
      str("sheet_name", "Exact source worksheet name; data for CSV."),
      integer("row_count", "Source rows including headers and notes."),
      integer("column_count", "Source column count including blank columns within the used range."),
      ...PROVENANCE,
    ],
    load: async (a) => {
      const { artifact } = await registry.artifact(a.dataset_id, a.file_id);
      return readSheets(artifact, a.member).map((s) => ({
        sheet_name: s.name,
        row_count: s.rowCount,
        column_count: s.columnCount,
        ...provenance(artifact),
      }));
    },
    examples: [
      {
        sql: `SELECT sheet_name, row_count FROM ${q}.sheets(${exampleFile}) ORDER BY sheet_name`,
        description: "Inspect data and dictionary sheets",
      },
    ],
  });
  const sheetArgs = { ...fileArgs, sheet_name: utf8(), member: utf8(), header_row: int32 };
  const sheetDocs = {
    ...fileDocs,
    sheet_name: "Exact worksheet name from sheets; CSV uses data.",
    member: "Exact ZIP member, or empty for a direct file.",
    header_row: "One-based header row, or 0 for no header; defaults to 1. Inspect cells before choosing.",
  };
  const columns = rowsFunction<SheetArgs & { header_row: number }>({
    name: "columns",
    title: "Source Columns",
    category: "discovery",
    description: "Map stable column-position keys to the publisher's original header labels.",
    docs: "dataset_id, file_id and sheet_name are required. member defaults to empty and header_row to 1. Set header_row to 0 for a sheet without headers. Column keys c0001, c0002 and so on are positional, preserving duplicate and empty labels without overwriting values. Source labels are not harmonized across editions; compare these mappings and source codebooks before combining files.",
    keywords: "columns, labels, schema, dictionary, headers",
    args: sheetArgs,
    argDefaults: { member: "", header_row: 1 },
    argDocs: sheetDocs,
    validate: validateFile,
    argConstraints: { header_row: { ge: 0, le: 250000 } },
    columns: [
      integer("column_number", "One-based source column position."),
      str("column_key", "Stable positional JSON key used by records."),
      str("source_label", "Original header value, including duplicates or null for a blank label.", true),
      ...PROVENANCE,
    ],
    load: async (a) => {
      const { artifact } = await registry.artifact(a.dataset_id, a.file_id);
      return headers(selectSheet(readSheets(artifact, a.member), a.sheet_name), a.header_row).map((h, i) => ({
        column_number: i + 1,
        column_key: h.key,
        source_label: h.label,
        ...provenance(artifact),
      }));
    },
    examples: [
      {
        sql: `SELECT column_key, source_label FROM ${q}.columns(${exampleSheet}) ORDER BY column_number`,
        description: "Map positional keys to source labels",
      },
    ],
  });
  const rowArgs = { ...sheetArgs, row_offset: int32, row_limit: int32 };
  const rowDocs = {
    ...sheetDocs,
    row_offset: "Zero-based offset after the selected header row; defaults to 0.",
    row_limit: "Maximum source rows to return; default 10000, maximum 250000. Page with row_offset.",
  };
  const rowDefaults = { member: "", header_row: 1, row_offset: 0, row_limit: 10000 };
  const rowConstraints = {
    header_row: { ge: 0, le: 250000 },
    row_offset: { ge: 0, le: 250000 },
    row_limit: { ge: 1, le: 250000 },
  };
  const records = rowsFunction<RowArgs>({
    paged: true,
    name: "records",
    title: "Published Records",
    category: "research",
    description: "Read source workbook or CSV rows as lossless JSON records with file provenance.",
    docs: "dataset_id, file_id and sheet_name are required. member defaults to empty, header_row to 1, row_offset to 0 and row_limit to 10000. Paging counts source rows including blanks; source_row is one-based. JSON keys are positional c0001, c0002 etc; use columns to map labels. Every nonblank cell is a string to preserve identifiers and precision; blank cells are null. Source missing codes such as #N/A and special survey codes remain strings until explicitly recoded. Excel dates remain serials; inspect cells for formatted values. No economic transformations, weights or seasonal adjustments are applied. Use native edition and respondent keys when joining microdata. Save source_sha256 and the source file for reproducibility; the cache is not a historical archive.",
    keywords: "records, source rows, microdata, JSON, provenance, observations",
    args: rowArgs,
    argDefaults: rowDefaults,
    argDocs: rowDocs,
    argConstraints: rowConstraints,
    validate: validateFile,
    columns: [
      integer("source_row", "One-based row in the original sheet including headers."),
      str("record_json", "JSON object of positional column keys to source strings or null."),
      ...PROVENANCE,
    ],
    load: async (a, window) => {
      const { artifact } = await registry.artifact(a.dataset_id, a.file_id);
      const sheet = selectSheet(readSheets(artifact, a.member), a.sheet_name);
      headers(sheet, a.header_row);
      const base = a.header_row + a.row_offset;
      const end = Math.min(sheet.rowCount, base + Math.min(a.row_limit, window.offset + window.limit));
      return (function* () {
        for (let r = base + window.offset; r < end; r++)
          yield { source_row: r + 1, record_json: JSON.stringify(rowRecord(sheet, r)), ...provenance(artifact) };
      })();
    },
    examples: [
      {
        sql: `SELECT source_row, record_json FROM ${q}.records(${exampleSheet}, row_limit := 5) ORDER BY source_row`,
        description: "Preview five source records without altering identifiers or missing codes",
      },
    ],
  });
  const cells = rowsFunction<RowArgs>({
    paged: true,
    name: "cells",
    title: "Source Cells",
    category: "research",
    description: "Inspect original cell values, Excel types and formatted text in a source row window.",
    docs: "The required arguments and paging semantics match records. Set header_row to 0 and a small row_limit to inspect titles, headers and units before selecting the actual data header. member defaults to empty. Returns all cells in the requested source rows, including blanks. source_type is the original Excel type code or text for CSV. value_text retains raw serial dates and missing codes; display_text uses publisher number/date formatting. Formula cached values are read without evaluation.",
    keywords: "cells, raw data, Excel dates, source units, inspection",
    args: rowArgs,
    argDefaults: rowDefaults,
    argDocs: rowDocs,
    argConstraints: rowConstraints,
    validate: validateFile,
    columns: [
      integer("source_row", "One-based source row."),
      integer("column_number", "One-based source column."),
      str("column_key", "Positional key used by records."),
      str("value_text", "Unmodified source value as text; blank becomes null.", true),
      str("display_text", "Publisher-formatted cell text when available.", true),
      str("source_type", "Excel n/s/b/e/z type, blank, or text for CSV."),
      ...PROVENANCE,
    ],
    load: async (a, window) => {
      const { artifact } = await registry.artifact(a.dataset_id, a.file_id);
      const sheet = selectSheet(readSheets(artifact, a.member), a.sheet_name);
      headers(sheet, a.header_row);
      const end = Math.min(sheet.rowCount, a.header_row + a.row_offset + a.row_limit);
      return (function* () {
        const base = a.header_row + a.row_offset;
        const limit = Math.min((end - base) * sheet.columnCount, window.offset + window.limit);
        for (let position = window.offset; position < limit; position++) {
          const r = base + Math.floor(position / sheet.columnCount);
          const c = position % sheet.columnCount;
          const cell = sheet.cell(r, c);
          yield {
            source_row: r + 1,
            column_number: c + 1,
            column_key: `c${String(c + 1).padStart(4, "0")}`,
            value_text: cell.value,
            display_text: cell.display,
            source_type: cell.type,
            ...provenance(artifact),
          };
        }
      })();
    },
    examples: [
      {
        sql: `SELECT source_row, column_number, display_text FROM ${q}.cells(${exampleSheet}, header_row := 0, row_limit := 5) ORDER BY source_row, column_number`,
        description: "Inspect title rows, labels and number formats",
      },
    ],
  });
  return {
    path: ["data"],
    comment: "Public research files, source records, documentation and revision metadata.",
    functions: [files, ...(example.archive ? [members] : []), sheets, columns, records, cells],
    tables: [asTable(datasets, "datasets", "data", ["dataset_id"])],
    tags: {
      ...SCHEMA_TAGS,
      "vgi.title": "Published Data",
      "vgi.categories": JSON.stringify([
        { name: "discovery", title: "Discovery", description: "Datasets, files and source definitions." },
        { name: "research", title: "Research Data", description: "Published workbook and CSV data." },
      ]),
      "vgi.example_queries": JSON.stringify([
        {
          sql: `SELECT dataset_id, title FROM ${q}.datasets ORDER BY dataset_id`,
          description: "List supported datasets",
        },
      ]),
    },
  };
}
