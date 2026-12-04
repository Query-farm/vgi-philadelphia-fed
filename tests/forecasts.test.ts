import { expect, test } from "bun:test";
import { hash } from "../src/data/source.ts";
import { readSheets } from "../src/data/workbook.ts";
import { spfLayout } from "../src/forecasts.ts";

function sheet(csv: string) {
  const bytes = new TextEncoder().encode(csv);
  const result = readSheets({
    bytes,
    url: "https://www.philadelphiafed.org/test.csv",
    sha256: hash(bytes),
    retrievedAt: "2026-12-04T12:00:00.000Z",
    lastModified: null,
  })[0];
  if (!result) throw new Error("Missing test sheet");
  return result;
}
test("SPF respondent keys and forecast measures are separate", () => {
  const result = spfLayout(sheet("YEAR,QUARTER,ID,INDUSTRY,NGDP1,NGDP2\n2025,4,001,1,#N/A,30000\n"));
  expect(result.measures).toEqual([
    { label: "NGDP1", column: 4 },
    { label: "NGDP2", column: 5 },
  ]);
  expect(result.id).toBe(2);
});
test("aggregate SPF files have no fabricated respondent IDs", () => {
  const result = spfLayout(sheet("YEAR,QUARTER,NGDP1,NGDP2\n2025,4,29000,30000\n"));
  expect(result.id).toBe(-1);
  expect(result.industry).toBe(-1);
});
test("unknown layouts and duplicate horizon labels fail instead of overwriting", () => {
  expect(() => spfLayout(sheet("YEAR,QUARTER,NGDP1,NGDP1\n"))).toThrow("unique");
  expect(() => spfLayout(sheet("title,value\n"))).toThrow("YEAR and QUARTER");
});
