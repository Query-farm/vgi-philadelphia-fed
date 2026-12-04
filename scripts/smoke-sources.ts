/** Opt-in live publisher probe. Reports dimensions and hashes, never respondent data. */

import { archiveMembers, readSheets } from "../src/data/workbook.ts";
import { registry } from "../src/datasets.ts";

if (process.env.FED_FIXTURE_DIR) throw new Error("Unset FED_FIXTURE_DIR before checking live sources");
const ids = process.argv.slice(2);
if (!ids.length) throw new Error("Pass one or more dataset IDs from data.datasets");
const report: Record<string, unknown>[] = [];
for (const id of ids) {
  try {
    const files = await registry.files(id);
    const file =
      files.find((f) =>
        /Individual_NGDP|hp2602|hpta2602|2026-11-md|2026-11-qd|current_historical|sbu-data|contributions-data-series|chi-labor-market-indicators.xlsx/.test(
          f.url,
        ),
      ) ?? files.find((f) => ["xlsx", "xls", "csv", "json", "zip"].includes(f.format));
    if (!file) throw new Error("No supported data file found");
    const artifact = await registry.sources.get(file.url);
    const entry: Record<string, unknown> = {
      dataset_id: id,
      files: files.length,
      file_id: file.id,
      url: file.url,
      source_sha256: artifact.sha256,
      retrieved_at: artifact.retrievedAt,
      bytes: artifact.bytes.length,
    };
    if (file.format === "zip") entry.members = archiveMembers(artifact.bytes);
    else if (file.format === "json")
      entry.json_keys = Object.keys(JSON.parse(new TextDecoder().decode(artifact.bytes)));
    else entry.sheets = readSheets(artifact).map((s) => ({ name: s.name, rows: s.rowCount, columns: s.columnCount }));
    report.push({ ...entry, status: "passed" });
    console.error("PASS", id);
  } catch (error) {
    report.push({ dataset_id: id, status: "failed", error: String(error) });
    console.error("FAIL", id, String(error));
    process.exitCode = 1;
  }
}
console.log(JSON.stringify(report, null, 2));
