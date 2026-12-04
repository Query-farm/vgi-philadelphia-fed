/** Lossless source-cell access. Never evaluates formulas or guesses economic units. */
import { unzipSync } from "fflate";
import * as XLSX from "xlsx";
import { type Artifact, SourceError } from "./source.ts";

const MAX_EXPANDED_BYTES = 256 * 1024 * 1024;
const MAX_ROWS = 250_000;
// Public SCE policy files use thousands of real columns; other workbooks format
// to Excel's final column. Preserve declared dimensions within the cell budget.
const MAX_COLUMNS = 16_384;
const MAX_CELLS = 20_000_000;
export interface SourceCell {
  value: string | null;
  type: string;
  display: string | null;
}
export interface Sheet {
  name: string;
  rowCount: number;
  columnCount: number;
  cell(row: number, column: number): SourceCell;
}

/** RFC 4180 parsing preserves identifiers, numeric precision and missing-value codes as text. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  let closed = false;
  let cellCount = 0;
  const pushCell = () => {
    row.push(value);
    value = "";
    closed = false;
    if (row.length > MAX_COLUMNS || ++cellCount > MAX_CELLS) throw new SourceError("CSV exceeds cell limit");
  };
  const pushRow = () => {
    pushCell();
    rows.push(row);
    row = [];
    if (rows.length > MAX_ROWS) throw new SourceError("CSV exceeds row limit");
  };
  const input = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else value += char;
    } else if (char === ",") pushCell();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      pushRow();
    } else if (char === '"' && !value && !closed) quoted = true;
    else {
      if (closed || char === '"') throw new SourceError(`Malformed CSV near character ${i}`);
      value += char;
    }
  }
  if (quoted) throw new SourceError("CSV has an unterminated quoted field");
  if (value || row.length || closed) pushRow();
  return rows;
}

export function archiveMembers(bytes: Uint8Array): { name: string; size: number }[] {
  const members: { name: string; size: number }[] = [];
  const names = new Set<string>();
  let total = 0;
  try {
    unzipSync(bytes, {
      filter: (file) => {
        total += file.originalSize;
        if (total > MAX_EXPANDED_BYTES || members.length >= 10_000)
          throw new SourceError("ZIP exceeds expanded-size or member limit");
        if (names.has(file.name)) throw new SourceError(`ZIP has duplicate member: ${file.name}`);
        names.add(file.name);
        members.push({ name: file.name, size: file.originalSize });
        return false;
      },
    });
  } catch (error) {
    throw new SourceError(`Cannot inspect ZIP: ${String(error)}`);
  }
  return members;
}

export function archiveMember(bytes: Uint8Array, name: string): Uint8Array {
  if (!archiveMembers(bytes).some((m) => m.name === name)) throw new SourceError(`Unknown ZIP member: ${name}`);
  const member = unzipSync(bytes, { filter: (file) => file.name === name })[name];
  if (!member) throw new SourceError(`Cannot read ZIP member: ${name}`);
  return member;
}

function dimensions(rows: number, columns: number): void {
  if (rows > MAX_ROWS || columns > MAX_COLUMNS || rows * columns > MAX_CELLS)
    throw new SourceError(`Worksheet exceeds limits (${rows} rows, ${columns} columns)`);
}

export function readSheets(artifact: Artifact, member = ""): Sheet[] {
  const filename = member || new URL(artifact.url).pathname;
  const bytes = member ? archiveMember(artifact.bytes, member) : artifact.bytes;
  if (/\.csv$/i.test(filename)) {
    const rows = parseCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const columns = rows.reduce((count, row) => Math.max(count, row.length), 0);
    dimensions(rows.length, columns);
    return [
      {
        name: "data",
        rowCount: rows.length,
        columnCount: columns,
        cell: (r, c) => {
          const raw = rows[r]?.[c] ?? "";
          return { value: raw === "" ? null : raw, display: raw === "" ? null : raw, type: "text" };
        },
      },
    ];
  }
  if (!/\.xlsx?$/i.test(filename))
    throw new SourceError("Only CSV, XLS and XLSX are tabular; select a supported member for ZIP archives");
  if (/\.xlsx$/i.test(filename)) archiveMembers(bytes);
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(bytes, {
      type: "array",
      dense: true,
      cellFormula: false,
      cellHTML: false,
      cellText: false,
      cellNF: true,
      sheetRows: MAX_ROWS + 1,
    });
  } catch (error) {
    throw new SourceError(`Cannot parse ${filename}: ${String(error)}`);
  }
  return workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    if (!sheet) throw new SourceError(`Missing worksheet: ${name}`);
    const ref: string | undefined = sheet["!fullref"] ?? sheet["!ref"];
    const range = ref ? XLSX.utils.decode_range(ref) : null;
    const rows = range ? range.e.r + 1 : 0;
    const columns = range ? range.e.c + 1 : 0;
    dimensions(rows, columns);
    return {
      name,
      rowCount: rows,
      columnCount: columns,
      cell: (r, c) => {
        const cell: XLSX.CellObject | undefined = sheet["!data"]?.[r]?.[c] ?? sheet[XLSX.utils.encode_cell({ r, c })];
        if (!cell || cell.v === undefined || cell.v === null || cell.t === "z")
          return { value: null, display: null, type: "blank" };
        const display = XLSX.utils.format_cell(cell);
        // Excel error codes (e.g. #N/A) must not be mistaken for numeric observations.
        return { value: cell.t === "e" ? display : String(cell.v), display, type: cell.t };
      },
    };
  });
}

export function selectSheet(sheets: Sheet[], name: string): Sheet {
  const sheet = sheets.find((s) => s.name === name);
  if (!sheet)
    throw new SourceError(`Unknown sheet ${JSON.stringify(name)}; available: ${sheets.map((s) => s.name).join(", ")}`);
  return sheet;
}

/** Column-position prefixes make duplicate, blank and hostile labels unambiguous. */
export function headers(sheet: Sheet, headerRow: number): { key: string; label: string | null }[] {
  if (!Number.isInteger(headerRow) || headerRow < 0 || headerRow > sheet.rowCount)
    throw new SourceError("header_row must be 0 (no header) or a valid one-based source row");
  return Array.from({ length: sheet.columnCount }, (_, c) => {
    const label = headerRow ? sheet.cell(headerRow - 1, c).value : null;
    return { key: `c${String(c + 1).padStart(4, "0")}`, label };
  });
}

export function rowRecord(sheet: Sheet, row: number): Record<string, string | null> {
  return Object.fromEntries(
    Array.from({ length: sheet.columnCount }, (_, c) => [
      `c${String(c + 1).padStart(4, "0")}`,
      sheet.cell(row, c).value,
    ]),
  );
}
