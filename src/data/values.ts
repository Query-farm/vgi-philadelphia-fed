/** Strict source decoding. Missing values remain distinct from malformed values. */
import { SourceError } from "./source.ts";

export function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new SourceError(`${label}: expected an object`);
  return value as Record<string, unknown>;
}

export function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new SourceError(`${label}: expected an array`);
  return value;
}

export function text(value: unknown, label: string, required = false): string | null {
  if (value === null || value === undefined || value === "") {
    if (required) throw new SourceError(`${label}: required value is missing`);
    return null;
  }
  if (typeof value !== "string" && typeof value !== "number") throw new SourceError(`${label}: expected text`);
  return String(value);
}

export function number(value: unknown, label: string): number | null {
  if (value === null || value === undefined || value === "" || value === "." || value === "#N/A" || value === "NA")
    return null;
  if (typeof value !== "number" && typeof value !== "string") throw new SourceError(`${label}: expected a number`);
  if (typeof value === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()))
    throw new SourceError(`${label}: invalid number ${value}`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new SourceError(`${label}: non-finite number`);
  return parsed;
}

/** Arrow decimals use an unscaled bigint; never round source money through Number. */
export function decimal(value: unknown, label: string, scale = 2): bigint | null {
  const raw = text(value, label);
  if (raw === null) return null;
  if (typeof value === "number" && !Number.isSafeInteger(value))
    throw new SourceError(`${label}: expected an exact numeric string`);
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match || (match[3]?.length ?? 0) > scale || (match[2]?.length ?? 0) > 38 - scale)
    throw new SourceError(`${label}: invalid DECIMAL(38,${scale})`);
  const magnitude = BigInt(`${match[2]}${(match[3] ?? "").padEnd(scale, "0")}`);
  return match[1] === "-" ? -magnitude : magnitude;
}

export function isoDate(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new SourceError(`${label}: use YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new SourceError(`${label}: invalid calendar date ${value}`);
  return value;
}

export function date(value: unknown, label: string, required = false): Date | null {
  if (value === null || value === undefined || value === "") {
    if (required) throw new SourceError(`${label}: required date missing`);
    return null;
  }
  return new Date(`${isoDate(value, label)}T00:00:00.000Z`);
}

export function dateRange(start: string, end: string): void {
  isoDate(start, "start_date");
  isoDate(end, "end_date");
  if (start > end) throw new SourceError("start_date must be on or before end_date");
}
