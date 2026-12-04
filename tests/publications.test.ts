import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Arguments, VgiClient } from "@query-farm/vgi";
import { subprocessConnect } from "@query-farm/vgi-rpc";

const ROOT = join(import.meta.dir, "..");
let client: VgiClient;
beforeAll(() => {
  client = new VgiClient(
    subprocessConnect([process.execPath, "run", join(ROOT, "src/worker.ts")], {
      env: { FED_FIXTURE_DIR: join(ROOT, "test/fixtures") },
      stderr: "inherit",
    }),
  );
});
afterAll(() => client?.close());
const file = ["spf_ngdp", "0ada8dc15e2bad95e15b"];
const sheet = [...file, "Fixture"];
async function rows(name: string, args: unknown[], named: Record<string, unknown> = {}) {
  const result: Record<string, unknown>[] = [];
  for await (const batch of client.tableFunctionRows({
    functionName: name,
    arguments: new Arguments(args, new Map(Object.entries(named))),
  }))
    result.push(...batch);
  return result;
}
test("publication discovery and worksheet dimensions use the source artifact", async () => {
  const files = await rows("files", ["spf_ngdp"]);
  expect(files).toHaveLength(1);
  expect(files[0]?.file_id).toBe(file[1]);
  expect(await rows("sheets", file)).toHaveLength(3);
  const columns = await rows("columns", sheet);
  expect(columns.map((c) => c.source_label)).toEqual(["id", "value", "weight", "missing"]);
});
test("multiple Arrow batches preserve all records with no duplicate or dropped boundary rows", async () => {
  const records = await rows("records", sheet, { row_limit: 10000 });
  expect(records).toHaveLength(5000);
  expect(records[0]?.source_row).toBe(2);
  expect(records[4999]?.source_row).toBe(5001);
  expect(new Set(records.map((r) => r.source_row)).size).toBe(5000);
  expect(JSON.parse(String(records[0]?.record_json))).toEqual({
    c0001: "000000",
    c0002: "9007199254740993",
    c0003: "1.25",
    c0004: "#N/A",
  });
  expect(new Set(records.map((r) => r.source_sha256)).size).toBe(1);
});
test("paging, header inspection and empty row windows follow source coordinates", async () => {
  const page = await rows("records", sheet, { row_offset: 2047, row_limit: 2 });
  expect(page.map((r) => r.source_row)).toEqual([2049, 2050]);
  expect(await rows("records", sheet, { row_offset: 5000 })).toEqual([]);
  expect(await rows("records", [...file, "Empty"], { header_row: 0 })).toEqual([]);
  const cells = await rows("cells", sheet, { header_row: 0, row_limit: 1 });
  expect(cells.map((c) => c.value_text)).toEqual(["id", "value", "weight", "missing"]);
});
test("invalid identifiers and row windows fail without a live request", async () => {
  await expect(rows("files", ["unknown"])).rejects.toThrow("Unknown dataset_id");
  await expect(rows("sheets", [file[0], "https://example.org/data.csv"])).rejects.toThrow("file_id");
  await expect(rows("records", sheet, { row_limit: 0 })).rejects.toThrow();
  await expect(rows("records", sheet, { row_offset: -1 })).rejects.toThrow();
  await expect(rows("sheets", [file[0], "00000000000000000000"])).rejects.toThrow("Unknown file_id");
});
