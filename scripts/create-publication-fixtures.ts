/** Rebuild synthetic publication fixtures. No downloaded research records are committed. */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { zipSync } from "fflate";
import * as XLSX from "xlsx";
import { hash } from "../src/data/source.ts";

const root = join(import.meta.dir, "../test/fixtures");
await mkdir(root, { recursive: true });
const landing = "https://www.philadelphiafed.org/surveys-and-data/ngdp";
const url =
  "https://www.philadelphiafed.org/-/media/FRBP/Assets/Surveys-And-Data/survey-of-professional-forecasters/data-files/files/Individual_NGDP.xlsx";
const workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(
  workbook,
  XLSX.utils.aoa_to_sheet([
    ["id", "value", "weight", "missing"],
    ...Array.from({ length: 5000 }, (_, i) => [
      String(i).padStart(6, "0"),
      i === 0 ? "9007199254740993" : i,
      1.25,
      i % 2 ? null : "#N/A",
    ]),
  ]),
  "Fixture",
);
XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([]), "Empty");
XLSX.utils.book_append_sheet(
  workbook,
  XLSX.utils.aoa_to_sheet([
    ["YEAR", "QUARTER", "ID", "INDUSTRY", "NGDP1", "NGDP2"],
    [2025, 4, "001", "1", "#N/A", 30000.5],
    [2025, 4, "002", "2", 29900, 30010],
  ]),
  "NGDP",
);
for (const [source, bytes] of [
  [landing, new TextEncoder().encode(`<html><a href="${url}">Synthetic publication fixture</a></html>`)],
  [url, new Uint8Array(XLSX.write(workbook, { type: "array", bookType: "xlsx", compression: true }))],
] as const) {
  await Bun.write(join(root, `${hash(source)}.bin`), bytes);
  await Bun.write(
    join(root, `${hash(source)}.json`),
    `${JSON.stringify({ url: source, retrievedAt: "2026-12-04T12:00:00.000Z", kind: "synthetic" }, null, 2)}\n`,
  );
}

// A small synthetic archive exercises the same parser and catalog path as published ZIP bundles.
const archiveUrl =
  "https://www.philadelphiafed.org/-/media/FRBP/Assets/Surveys-And-Data/greenbook-data/GBweb/Gbweb_All_Column_Format.zip";
const archiveLanding = "https://www.philadelphiafed.org/surveys-and-data/real-time-data-research/philadelphia-data-set";
const archiveBytes = zipSync({ "synthetic/data.csv": new TextEncoder().encode("id,value\n001,2\n") });
const landingPath = join(root, `${hash(archiveLanding)}.bin`);
const oldHtml = `<html><a href="${url}">Synthetic base file</a></html>`;
await Bun.write(landingPath, oldHtml + `<a href="${archiveUrl}">Synthetic archive</a>`);
for (const source of [archiveLanding, archiveUrl]) {
  if (source === archiveUrl) await Bun.write(join(root, `${hash(source)}.bin`), archiveBytes);
  await Bun.write(
    join(root, `${hash(source)}.json`),
    `${JSON.stringify({ url: source, retrievedAt: "2026-12-04T12:00:00.000Z", kind: "synthetic" }, null, 2)}\n`,
  );
}
