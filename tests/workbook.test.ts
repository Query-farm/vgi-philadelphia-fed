import { expect, test } from "bun:test";
import { zipSync } from "fflate";
import * as XLSX from "xlsx";
import { links } from "../src/data/registry.ts";
import { type Artifact, hash } from "../src/data/source.ts";
import {
  archiveMember,
  archiveMembers,
  headers,
  parseCsv,
  readSheets,
  rowRecord,
  selectSheet,
} from "../src/data/workbook.ts";

const artifact = (bytes: Uint8Array, suffix = "xlsx"): Artifact => ({
  bytes,
  url: `https://www.newyorkfed.org/test.${suffix}`,
  sha256: hash(bytes),
  retrievedAt: "2026-12-04T00:00:00.000Z",
  lastModified: null,
});
const encoded = (text: string) => new TextEncoder().encode(text);

test("CSV retains quoted newlines, escaped quotes, trailing empty fields and exact numeric text", () => {
  expect(parseCsv('\uFEFFid,value,note\r\n001,9007199254740993,"a,b\n""quote"""\r\n002,,')).toEqual([
    ["id", "value", "note"],
    ["001", "9007199254740993", 'a,b\n"quote"'],
    ["002", "", ""],
  ]);
  expect(parseCsv("")).toEqual([]);
  expect(() => parseCsv('a,"broken')).toThrow("unterminated");
  expect(() => parseCsv('"a"junk')).toThrow("Malformed");
});

test("workbooks preserve duplicate headers, date formats, source error codes and cached formulas", () => {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["id", "id", null, "date", "missing", "formula"],
    ["001", "9007199254740993", null, 45292, null, null],
  ]);
  sheet.D2 = { t: "n", v: 45292, z: "yyyy-mm-dd" };
  sheet.E2 = { t: "e", v: 42 };
  sheet.F2 = { t: "n", v: 6, f: "3+3" };
  XLSX.utils.book_append_sheet(book, sheet, "Published data");
  const parsed = selectSheet(
    readSheets(artifact(new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" })))),
    "Published data",
  );
  expect(headers(parsed, 1)).toEqual([
    { key: "c0001", label: "id" },
    { key: "c0002", label: "id" },
    { key: "c0003", label: null },
    { key: "c0004", label: "date" },
    { key: "c0005", label: "missing" },
    { key: "c0006", label: "formula" },
  ]);
  expect(rowRecord(parsed, 1)).toEqual({
    c0001: "001",
    c0002: "9007199254740993",
    c0003: null,
    c0004: "45292",
    c0005: "#N/A",
    c0006: "6",
  });
  expect(parsed.cell(1, 3).display).toBe("2024-01-01");
  expect(() => headers(parsed, 3)).toThrow("header_row");
  expect(() => selectSheet([parsed], "Wrong name")).toThrow("available");
});

test("legacy XLS preserves values and its declared empty A1 range", () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["x"], [123]]), "Sheet1");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([]), "Empty");
  const sheets = readSheets(artifact(new Uint8Array(XLSX.write(book, { type: "array", bookType: "xls" })), "xls"));
  expect(sheets[0]?.cell(1, 0).value).toBe("123");
  expect(sheets[1]?.rowCount).toBe(1);
  expect(sheets[1]?.cell(0, 0).value).toBeNull();
});

test("wide publisher sheets retain far-right values and declared empty columns", () => {
  const book = XLSX.utils.book_new();
  const sheet: XLSX.WorkSheet = {
    A1: { t: "s", v: "origin" },
    CLA2: { t: "s", v: "last policy observation" },
    "!ref": "A1:XFD3",
  };
  XLSX.utils.book_append_sheet(book, sheet, "Wide");
  const result = readSheets(artifact(new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }))))[0];
  expect(result?.columnCount).toBe(16_384);
  expect(result?.rowCount).toBe(3);
  expect(result?.cell(1, 2340).value).toBe("last policy observation");
  expect(result?.cell(2, 16_383).value).toBeNull();
});

test("archive selection preserves paths and rejects unknown or duplicate members", () => {
  const bytes = zipSync({ "folder/data.csv": encoded("id,weight\n001,1.25\n"), "README.txt": encoded("synthetic") });
  expect(archiveMembers(bytes).map((m) => m.name)).toEqual(["folder/data.csv", "README.txt"]);
  expect(archiveMember(bytes, "folder/data.csv")).toEqual(encoded("id,weight\n001,1.25\n"));
  const sheet = readSheets(artifact(bytes, "zip"), "folder/data.csv")[0];
  expect(sheet?.cell(1, 0).value).toBe("001");
  expect(() => archiveMember(bytes, "missing.csv")).toThrow("Unknown ZIP member");
  expect(() => readSheets(artifact(bytes, "zip"))).toThrow("Only CSV");
  const duplicate = zipSync({ "a.csv": encoded("x"), "b.csv": encoded("y") });
  // Replace both local and central-directory names without corrupting the ZIP layout.
  for (let i = 0; i < duplicate.length - 4; i++)
    if (duplicate[i] === 98 && new TextDecoder().decode(duplicate.slice(i, i + 5)) === "b.csv") duplicate[i] = 97;
  expect(() => archiveMembers(duplicate)).toThrow("duplicate member");
});

test("ZIP preflight rejects excessive expanded sizes before allocation", () => {
  const bytes = zipSync({ "data.csv": encoded("id\n1\n") });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i + 28 < bytes.length; i++)
    if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, 300 * 1024 * 1024, true);
  expect(() => archiveMembers(bytes)).toThrow("expanded-size");
});

test("publisher links are parsed as HTML, deduplicated and stripped of cache selectors", () => {
  const html =
    '<a href="/data.xlsx?sc_lang=en&amp;hash=ABC"> Data <b>file</b> </a><a href="/data.xlsx">x</a><a href="javascript:alert(1)">ignore</a><a href="https://user:pass@example.org/a.xlsx">ignore</a>';
  expect(links(artifact(encoded(html), "html"))).toEqual([
    { url: "https://www.newyorkfed.org/data.xlsx", title: "Data file" },
  ]);
});
