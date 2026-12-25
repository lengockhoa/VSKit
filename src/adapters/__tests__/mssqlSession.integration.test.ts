// What one statement sets up must still be there for the next one: each is its
// own request, but they share one SQL Server session. Run only when VSKIT_IT=1.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MsSqlAdapter } from "../mssql";

const IT = process.env.VSKIT_IT === "1";

describe.skipIf(!IT)("SQL Server console session", () => {
  const adapter = new MsSqlAdapter(
    {
      id: "it-session", name: "it-session", driver: "mssql",
      host: process.env.VSKIT_MSSQL_HOST ?? "127.0.0.1",
      port: Number(process.env.VSKIT_MSSQL_PORT ?? "1434"),
      user: process.env.VSKIT_MSSQL_USER ?? "sa",
      database: process.env.VSKIT_MSSQL_DB ?? "master",
    },
    process.env.VSKIT_MSSQL_PASS ?? "VSKitDevSql_2026!",
  );
  const one = async (sql: string) => {
    const { batched } = await adapter.runQuery(sql);
    const rows = await batched!.fetchBatch();
    await batched!.close();
    return rows;
  };

  beforeAll(() => adapter.connect());
  afterAll(() => adapter.close());

  it("keeps a temporary table", async () => {
    await adapter.runQuery("CREATE TABLE #t (id INT); INSERT INTO #t VALUES (7);");
    expect(await one("SELECT id FROM #t")).toEqual([[7]]);
  });

  it("keeps SET options", async () => {
    await adapter.runQuery("SET DATEFORMAT dmy");
    expect(await one("SELECT MONTH('31/12/2024') AS m")).toEqual([[12]]);
    await adapter.runQuery("SET DATEFORMAT mdy");
  });

  it("keeps a transaction open until it is rolled back", async () => {
    await adapter.runQuery("CREATE TABLE #tx (id INT)");
    await adapter.runQuery("BEGIN TRANSACTION");
    await adapter.runQuery("INSERT INTO #tx VALUES (1)");
    expect(await one("SELECT @@TRANCOUNT AS n")).toEqual([[1]]);
    await adapter.runQuery("ROLLBACK");
    expect(await one("SELECT COUNT(*) AS n FROM #tx")).toEqual([[0]]);
  });

  it("saves like the grid does, and undoes all of it when one statement fails", async () => {
    await adapter.runQuery("CREATE TABLE #save (id INT PRIMARY KEY, v INT)");
    await adapter.runQuery("BEGIN TRANSACTION;\nINSERT INTO #save VALUES (1, 1);\nCOMMIT TRANSACTION;");
    await expect(
      adapter.runQuery("BEGIN TRANSACTION;\nUPDATE #save SET v=2;\nINSERT INTO #save VALUES (1, 1);\nCOMMIT TRANSACTION;"),
    ).rejects.toThrow(/PRIMARY KEY/);
    expect(await one("SELECT v, @@TRANCOUNT AS n FROM #save")).toEqual([[1, 0]]);
  });
});
