/** Typed long-form SPF responses, preserving source horizon and probability-bin names. */
import { float64, int32, utf8 } from "@query-farm/vgi";
import { integer, str } from "./data/publications.ts";
import { provenance, SourceError } from "./data/source.ts";
import { PROVENANCE, rowsFunction } from "./data/table.ts";
import { number } from "./data/values.ts";
import { readSheets, type Sheet, selectSheet } from "./data/workbook.ts";
import { registry } from "./datasets.ts";

export function spfLayout(sheet: Sheet) {
  const labels = Array.from({ length: sheet.columnCount }, (_, c) => sheet.cell(0, c).value ?? "");
  if (new Set(labels).size !== labels.length || labels.some((label) => !label))
    throw new SourceError("SPF requires unique, nonblank first-row column labels");
  const year = labels.indexOf("YEAR");
  const quarter = labels.indexOf("QUARTER");
  if (year < 0 || quarter < 0)
    throw new SourceError(
      "SPF source must have YEAR and QUARTER columns in its first row; use the raw workbook interface for other layouts",
    );
  const id = labels.indexOf("ID");
  const industry = labels.indexOf("INDUSTRY");
  const measures = labels
    .map((label, column) => ({ label, column }))
    .filter(({ column }) => ![year, quarter, id, industry].includes(column));
  return { labels, year, quarter, id, industry, measures };
}

export const spfResponses = rowsFunction<{
  dataset_id: string;
  file_id: string;
  sheet_name: string;
  source_measure: string;
}>({
  name: "spf_responses",
  title: "SPF Forecast Responses",
  category: "research",
  paged: true,
  description:
    "Read SPF individual or aggregate responses as typed long-form values without inferring forecast target dates.",
  docs: "dataset_id, file_id and sheet_name are required. Use an spf_ dataset and a workbook whose first row contains YEAR and QUARTER. source_measure optionally selects an exact source column; it defaults to all response columns. Individual files retain respondent ID and industry; aggregate files leave those fields NULL. source_measure preserves the publisher's horizon, dispersion measure or probability-bin identifier. Horizon conventions and bin boundaries change across variables and history, so this function does not assign guessed target dates or merge bins. Missing source observations such as #N/A are NULL; value_text retains the original missing code. Consult the selected variable's documentation for units and horizon definitions. Other workbook layouts remain available through the raw data interface.",
  keywords: "SPF, forecasts, individual responses, consensus, dispersion, probabilities, Philadelphia",
  args: { dataset_id: utf8(), file_id: utf8(), sheet_name: utf8(), source_measure: utf8() },
  argDefaults: { source_measure: "" },
  argDocs: {
    dataset_id: "SPF dataset identifier from data.datasets.",
    file_id: "Exact published workbook file ID.",
    sheet_name: "Exact sheet name from data.sheets.",
    source_measure: "Optional exact response-column name; empty returns all.",
  },
  argConstraints: { dataset_id: { pattern: "^spf_[a-z0-9_]+$" }, file_id: { pattern: "^[0-9a-f]{20}$" } },
  validate: (a) => {
    registry.dataset(a.dataset_id);
  },
  columns: [
    str("dataset_id", "Source variable dataset."),
    integer("survey_year", "Survey year from YEAR, not forecast target year."),
    integer("survey_quarter", "Survey quarter from QUARTER, 1–4."),
    str("respondent_id", "Unmodified respondent ID when supplied; combine with survey edition.", true),
    str("industry", "Unmodified source industry code when supplied.", true),
    str("source_measure", "Original horizon, probability-bin or statistic column name."),
    {
      name: "value",
      type: float64(),
      sql: "DOUBLE",
      description: "Published response in source units; missing codes map to null.",
    },
    str("value_text", "Original source response, retaining missing codes.", true),
    integer("source_row", "One-based source worksheet row."),
    ...PROVENANCE,
  ],
  load: async (a, window) => {
    const { artifact } = await registry.artifact(a.dataset_id, a.file_id);
    const sheet = selectSheet(readSheets(artifact), a.sheet_name);
    const layout = spfLayout(sheet);
    const measures = layout.measures.filter((m) => !a.source_measure || m.label === a.source_measure);
    if (!measures.length) throw new SourceError(`Unknown SPF source_measure: ${a.source_measure}`);
    return (function* () {
      const end = Math.min(Math.max(0, sheet.rowCount - 1) * measures.length, window.offset + window.limit);
      for (let position = window.offset; position < end; position++) {
        const r = Math.floor(position / measures.length) + 1;
        const measure = measures[position % measures.length];
        if (!measure) throw new SourceError("SPF cursor is outside the source dimensions");
        const year = number(sheet.cell(r, layout.year).value, "YEAR");
        const quarter = number(sheet.cell(r, layout.quarter).value, "QUARTER");
        if (
          year === null ||
          !Number.isInteger(year) ||
          year < 1900 ||
          year > 9999 ||
          quarter === null ||
          !Number.isInteger(quarter) ||
          quarter < 1 ||
          quarter > 4
        )
          throw new SourceError(`Invalid SPF survey year/quarter at source row ${r + 1}`);
        const raw = sheet.cell(r, measure.column).value;
        yield {
          dataset_id: a.dataset_id,
          survey_year: year,
          survey_quarter: quarter,
          respondent_id: layout.id < 0 ? null : sheet.cell(r, layout.id).value,
          industry: layout.industry < 0 ? null : sheet.cell(r, layout.industry).value,
          source_measure: measure.label,
          value: number(raw, measure.label),
          value_text: raw,
          source_row: r + 1,
          ...provenance(artifact),
        };
      }
    })();
  },
  examples: [
    {
      sql: "SELECT survey_year, survey_quarter, respondent_id, value FROM philadelphia_fed.research.spf_responses('spf_ngdp', '0ada8dc15e2bad95e15b', 'NGDP', source_measure := 'NGDP2') WHERE survey_year = 2025 ORDER BY survey_year, survey_quarter, respondent_id",
      description: "Read individual nominal-GDP responses while retaining the source horizon code",
    },
  ],
});
