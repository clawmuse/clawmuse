import { expect, it } from "vitest";
import { runReplicaRowStoreContract } from "./row-store.contract";
import { createSqliteReplicaRowStore } from "./row-store-sqlite";
import { createNodeSqliteDriver } from "./row-store-sqlite.test-driver";

runReplicaRowStoreContract("SQLite", async () => {
  const driver = createNodeSqliteDriver();
  return {
    store: createSqliteReplicaRowStore(driver, 1),
    async openWithSchemaVersion(schemaVersion) {
      const store = createSqliteReplicaRowStore(driver, schemaVersion);
      await store.open();
      return store;
    },
  };
});

it("batches a large directory across the native boundary and isolates large timeline payloads", async () => {
  const db = await createNodeSqliteDriver().open();
  const calls: number[] = [];
  const store = createSqliteReplicaRowStore(
    {
      open: async () => ({
        ...db,
        transaction: (operation) =>
          db.transaction((tx) =>
            operation({
              ...tx,
              run: (sql, params) => {
                calls.push(params?.length ?? 0);
                return tx.run(sql, params);
              },
            }),
          ),
      }),
    },
    1,
  );
  await store.open();
  calls.length = 0;
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    serverId: "a",
    kind: "workspace" as const,
    id: String(i),
    payload: "row " + i,
  }));
  const large = { serverId: "a", kind: "timeline" as const, id: "0", payload: "x".repeat(150000) };
  await store.apply({ deletes: [], upserts: [...rows, large, { ...rows[0], serverId: "b" }] });
  expect(calls).toHaveLength(18);
  expect(calls.slice(-2)).toEqual([4, 4]);
  expect(await store.read("a", ["workspace"])).toHaveLength(1000);
  calls.length = 0;
  await store.apply({ deletes: rows, upserts: [{ ...rows[0], payload: "replaced" }] });
  expect(calls).toHaveLength(17);
  expect(await store.read("a", ["workspace"])).toEqual([{ ...rows[0], payload: "replaced" }]);
  expect(await store.read("a", ["timeline"])).toEqual([large]);
  expect(await store.read("b", ["workspace"])).toEqual([{ ...rows[0], serverId: "b" }]);
});
