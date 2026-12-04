/** Consistent typed metadata and bounded Arrow batches for public data adapters. */
import {
  batchFromColumns,
  constraintRecord,
  defineTableFunction,
  FunctionStability,
  schema,
  type TableDescriptor,
  type TableFunctionConfig,
  timestampMillis,
  utf8,
  type VgiDataType,
  type VgiFunction,
  type VgiSchema,
} from "@query-farm/vgi";
import { type Category, column, objectTags } from "../meta.ts";
import { sourceSnapshot } from "./source.ts";

export type Cell = string | number | bigint | boolean | Date | null;
export type Row = Record<string, Cell>;
export interface Column {
  name: string;
  type: VgiDataType;
  sql: string;
  description: string;
  nullable?: boolean;
}
export const PROVENANCE: Column[] = [
  {
    name: "source_url",
    type: utf8(),
    sql: "VARCHAR",
    description: "Publisher artifact URL used for this row.",
    nullable: false,
  },
  {
    name: "source_sha256",
    type: utf8(),
    sql: "VARCHAR",
    description: "SHA-256 of the downloaded source bytes.",
    nullable: false,
  },
  {
    name: "retrieved_at",
    type: timestampMillis(),
    sql: "TIMESTAMP_MS",
    description: "UTC retrieval time; not the original publication or vintage date.",
    nullable: false,
  },
  {
    name: "source_last_modified",
    type: utf8(),
    sql: "VARCHAR",
    description: "Unmodified HTTP Last-Modified header, when provided.",
  },
];

interface Definition<A> {
  name: string;
  title: string;
  description: string;
  category: Category;
  docs: string;
  keywords: string;
  columns: Column[];
  args?: TableFunctionConfig<A>["args"];
  argDefaults?: TableFunctionConfig<A>["argDefaults"];
  argDocs?: TableFunctionConfig<A>["argDocs"];
  argConstraints?: TableFunctionConfig<A>["argConstraints"];
  validate?: (args: A) => void;
  paged?: boolean;
  load: (
    args: A,
    window: { offset: number; limit: number },
  ) => Promise<Iterable<Row> | AsyncIterable<Row>> | Iterable<Row>;
  examples: { sql: string; description: string }[];
  executable?: { sql: string; description: string; expected_result: unknown[][] }[];
  offline?: boolean;
}

const schemas = new WeakMap<VgiFunction, VgiSchema>();
const uniqueKeys = new WeakMap<VgiFunction, string[]>();

/** Promote a parameterless scan to a discoverable SQL table. */
export function asTable(fn: VgiFunction, name: string, schemaName: string, primaryKey: string[]): TableDescriptor {
  const columns = schemas.get(fn);
  if (!columns) throw new Error("Table scan must be created by rowsFunction");
  uniqueKeys.set(fn, primaryKey);
  return {
    name,
    function: fn,
    columns,
    comment: fn.meta.description,
    tags: { ...fn.meta.tags, domain: "economics" },
    constraints: [
      ...columns.fields
        .filter((field) => !field.nullable)
        .map((field) =>
          constraintRecord({
            schemaPath: [schemaName],
            table: name,
            id: `${name}_${field.name}_not_null`,
            kind: "NOT_NULL",
            columns: [[field.name]],
            enforcement: "ENFORCED",
            validation: "ALL_ROWS",
          }),
        ),
      constraintRecord({
        schemaPath: [schemaName],
        table: name,
        id: `${name}_pk`,
        kind: "PRIMARY_KEY",
        columns: primaryKey.map((key) => [key]),
        enforcement: "ENFORCED",
        validation: "ALL_ROWS",
      }),
    ],
  };
}

export function rowsFunction<A = Record<string, never>>(definition: Definition<A>): VgiFunction {
  const outputSchema = schema(definition.columns.map((c) => column(c.name, c.type, c.description, c.nullable ?? true)));
  const fn = defineTableFunction<A, { done: boolean; offset: number; snapshot: string }>({
    name: definition.name,
    description: definition.description,
    args: definition.args,
    argDefaults: definition.argDefaults,
    argDocs: definition.argDocs,
    argConstraints: definition.argConstraints,
    onBind: ({ args }) => {
      definition.validate?.(args);
      return { outputSchema };
    },
    initialState: () => ({ done: false, offset: 0, snapshot: "" }),
    maxWorkers: 1,
    stability: definition.offline ? FunctionStability.CONSISTENT : FunctionStability.VOLATILE,
    process: async (params, state, out) => {
      if (state.done) {
        out.finish();
        return;
      }
      const result = await sourceSnapshot(state.snapshot, async () => {
        const columns: Record<string, Cell[]> = Object.fromEntries(definition.columns.map((c) => [c.name, []]));
        const uniqueKey = uniqueKeys.get(fn);
        const seen = new Set<string>();
        let skipped = 0;
        let count = 0;
        for await (const row of await definition.load(params.args, { offset: state.offset, limit: 2048 })) {
          if (uniqueKey) {
            const values = uniqueKey.map((key) => row[key]);
            if (values.some((value) => value === null || value === undefined))
              throw new Error(`${definition.name}: missing primary key`);
            const key = JSON.stringify(values, (_, value) => (typeof value === "bigint" ? String(value) : value));
            if (seen.has(key)) throw new Error(`${definition.name}: duplicate primary key`);
            seen.add(key);
          }
          if (!definition.paged && skipped++ < state.offset) continue;
          for (const spec of definition.columns) {
            const value = row[spec.name];
            if (value === undefined || (value === null && spec.nullable === false))
              throw new Error(`${definition.name}: missing required output ${spec.name}`);
            columns[spec.name]?.push(value);
          }
          if (++count === 2048) break;
        }
        return { columns, count };
      });
      state.snapshot = result.snapshot;
      state.offset += result.value.count;
      state.done = result.value.count < 2048;
      if (result.value.count) out.emit(batchFromColumns(result.value.columns, params.outputSchema));
      if (state.done) out.finish();
    },
    tags: {
      ...objectTags({
        title: definition.title,
        category: definition.category,
        keywords: definition.keywords,
        docLlm: definition.docs,
        docMd: `${definition.description}\n\n${definition.docs}`,
      }),
      "vgi.example_queries": JSON.stringify(definition.examples),
      "vgi.result_columns_schema": JSON.stringify(
        definition.columns.map((c) => ({ name: c.name, type: c.sql, description: c.description })),
      ),
      ...(definition.executable ? { "vgi.executable_examples": JSON.stringify(definition.executable) } : {}),
    },
    examples: definition.examples,
  });
  schemas.set(fn, outputSchema);
  return fn;
}
