import { describe, expect, it, vi } from "vitest";
import { createHyperdriveLearningCyclePool } from "./learning-cycle-hyperdrive-pool";
import { withLearningCycleTransaction } from "./learning-cycle-pool";
import type { HyperdriveDriverClient } from "./learning-cycle-hyperdrive-pool";

class Driver implements HyperdriveDriverClient {
  statements: string[] = [];
  connected = 0;
  ended = 0;
  failConnect = false;
  failEnd = false;
  async connect() { this.connected++; if (this.failConnect) throw new Error("connection string secret"); }
  async query<Row = Record<string, unknown>>(text: string) {
    this.statements.push(text);
    return { rows: [] as Row[], rowCount: 0 };
  }
  async end() { this.ended++; if (this.failEnd) throw new Error("driver secret"); }
}
const binding = { connectionString: "postgres://test-only.invalid/db" };

describe("Hyperdrive Learning Cycle Pool adapter", () => {
  it("rejects missing bindings and factories before creating a client", () => {
    expect(() => createHyperdriveLearningCyclePool(null as never, vi.fn())).toThrow("learning_cycle_hyperdrive_binding_invalid");
    expect(() => createHyperdriveLearningCyclePool({ connectionString: " " }, vi.fn())).toThrow("learning_cycle_hyperdrive_binding_invalid");
    expect(() => createHyperdriveLearningCyclePool(binding, null as never)).toThrow("learning_cycle_hyperdrive_binding_invalid");
  });

  it("connects one driver client and forwards parameterized queries", async () => {
    const driver = new Driver();
    const pool = createHyperdriveLearningCyclePool(binding, vi.fn(() => driver));
    const client = await pool.connect();
    const result = await client.query("select $1::text", ["safe"]);
    expect(driver.connected).toBe(1);
    expect(driver.statements).toEqual(["select $1::text"]);
    expect(result).toEqual({ rows: [], rowCount: 0 });
  });

  it("pins a complete transaction to one driver client and awaits end", async () => {
    const driver = new Driver();
    const pool = createHyperdriveLearningCyclePool(binding, () => driver);
    await withLearningCycleTransaction(pool, async client => {
      await client.query("select 1");
      await client.query("update aggregate");
      await client.query("insert event");
    });
    expect(driver.statements).toEqual([
      "begin", "set transaction isolation level read committed", "select 1",
      "update aggregate", "insert event", "commit",
    ]);
    expect(driver.connected).toBe(1);
    expect(driver.ended).toBe(1);
  });

  it("rolls back and closes the same driver client after transaction work fails", async () => {
    const driver = new Driver();
    const pool = createHyperdriveLearningCyclePool(binding, () => driver);
    await expect(withLearningCycleTransaction(pool, async () => { throw new Error("work_failed"); })).rejects.toThrow("work_failed");
    expect(driver.statements.at(-1)).toBe("rollback");
    expect(driver.ended).toBe(1);
  });

  it("normalizes driver connection errors", async () => {
    const driver = new Driver(); driver.failConnect = true;
    const pool = createHyperdriveLearningCyclePool(binding, () => driver);
    await expect(pool.connect()).rejects.toThrow("learning_cycle_hyperdrive_connect_failed");
  });

  it("rejects a malformed driver factory result", async () => {
    const pool = createHyperdriveLearningCyclePool(binding, () => ({ connect: vi.fn() } as never));
    await expect(pool.connect()).rejects.toThrow("learning_cycle_hyperdrive_connect_failed");
  });

  it("rejects malformed query results", async () => {
    const driver = new Driver();
    const malformed = { connect: async () => {}, query: async () => ({ rows: null, rowCount: 0 }), end: async () => {} } as unknown as HyperdriveDriverClient;
    const client = await createHyperdriveLearningCyclePool(binding, () => malformed).connect();
    await expect(client.query("select 1")).rejects.toThrow("learning_cycle_hyperdrive_query_result_invalid");
    await client.release();
  });

  it("rejects queries after the logical client has been released", async () => {
    const driver = new Driver();
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    await client.release();
    await expect(client.query("select 1")).rejects.toThrow("learning_cycle_hyperdrive_client_released");
    expect(driver.ended).toBe(1);
  });

  it("makes release idempotent", async () => {
    const driver = new Driver();
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    await client.release(); await client.release();
    expect(driver.ended).toBe(1);
  });

  it("supports concurrent logical clients without sharing transaction state", async () => {
    const drivers: Driver[] = [];
    const pool = createHyperdriveLearningCyclePool(binding, () => {
      const driver = new Driver(); drivers.push(driver); return driver;
    });
    const [a, b] = await Promise.all([pool.connect(), pool.connect()]);
    await Promise.all([a.query("select 'a'"), b.query("select 'b'")]);
    await Promise.all([a.release(), b.release()]);
    expect(drivers).toHaveLength(2);
    expect(drivers[0].statements).toEqual(["select 'a'"]);
    expect(drivers[1].statements).toEqual(["select 'b'"]);
    expect(drivers.every(driver => driver.ended === 1)).toBe(true);
  });

  it("does not expose the connection string in normalized errors", async () => {
    const driver = new Driver(); driver.failConnect = true;
    const pool = createHyperdriveLearningCyclePool(binding, () => driver);
    await expect(pool.connect()).rejects.toThrow("learning_cycle_hyperdrive_connect_failed");
    expect(driver.ended).toBe(1);
  });

  it("contains asynchronous end failures at the shared release boundary", async () => {
    const driver = new Driver(); driver.failEnd = true;
    const pool = createHyperdriveLearningCyclePool(binding, () => driver);
    await expect(withLearningCycleTransaction(pool, async () => "committed")).resolves.toBe("committed");
    expect(driver.ended).toBe(1);
  });

  it("serializes concurrent queries on one checked-out driver client", async () => {
    const calls: string[] = [];
    let finishFirst!: () => void;
    const firstGate = new Promise<void>(resolve => { finishFirst = resolve; });
    const driver: HyperdriveDriverClient = {
      connect: async () => {},
      query: async <Row>(text: string) => {
        calls.push(`start:${text}`);
        if (text === "first") await firstGate;
        calls.push(`end:${text}`);
        return { rows: [] as Row[], rowCount: 0 };
      },
      end: async () => { calls.push("end:client"); },
    };
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    const first = client.query("first");
    const second = client.query("second");
    await Promise.resolve();
    expect(calls).toEqual(["start:first"]);
    finishFirst();
    await Promise.all([first, second]);
    expect(calls).toEqual(["start:first", "end:first", "start:second", "end:second"]);
    await client.release();
  });

  it("waits for an in-flight query before closing the driver", async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const calls: string[] = [];
    const driver: HyperdriveDriverClient = {
      connect: async () => {},
      query: async <Row>() => { calls.push("query-start"); await gate; calls.push("query-end"); return { rows: [] as Row[], rowCount: 0 }; },
      end: async () => { calls.push("driver-end"); },
    };
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    const query = client.query("select 1");
    await Promise.resolve();
    const release = client.release();
    await expect(client.query("select 2")).rejects.toThrow("learning_cycle_hyperdrive_client_released");
    expect(calls).toEqual(["query-start"]);
    finish();
    await Promise.all([query, release]);
    expect(calls).toEqual(["query-start", "query-end", "driver-end"]);
  });

  it("shares one in-progress release operation across concurrent callers", async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let endCalls = 0;
    const driver: HyperdriveDriverClient = {
      connect: async () => {},
      query: async <Row>() => ({ rows: [] as Row[], rowCount: 0 }),
      end: async () => { endCalls++; await gate; },
    };
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    const a = client.release(), b = client.release();
    await Promise.resolve();
    expect(endCalls).toBe(1);
    finish();
    await Promise.all([a, b]);
    expect(endCalls).toBe(1);
  });

  it("rejects blank, oversized SQL and excessive parameter lists before driver calls", async () => {
    const driver = new Driver();
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    await expect(client.query(" ")).rejects.toThrow("learning_cycle_hyperdrive_query_invalid");
    await expect(client.query("x".repeat(65 * 1024))).rejects.toThrow("learning_cycle_hyperdrive_query_invalid");
    await expect(client.query("select 1", Array(1_001).fill("x"))).rejects.toThrow("learning_cycle_hyperdrive_query_invalid");
    expect(driver.statements).toEqual([]);
    await client.release();
  });

  it("rejects negative, fractional and unsafe row counts", async () => {
    for (const rowCount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const driver: HyperdriveDriverClient = {
        connect: async () => {},
        query: async <Row>() => ({ rows: [] as Row[], rowCount }),
        end: async () => {},
      };
      const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
      await expect(client.query("select 1")).rejects.toThrow("learning_cycle_hyperdrive_query_result_invalid");
      await client.release();
    }
  });

  it("normalizes factory exceptions without exposing connection details", async () => {
    const pool = createHyperdriveLearningCyclePool(binding, () => { throw new Error("secret connection string"); });
    await expect(pool.connect()).rejects.toThrow("learning_cycle_hyperdrive_connect_failed");
  });

  it("does not allow a queued query to start after release begins", async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const statements: string[] = [];
    const driver: HyperdriveDriverClient = {
      connect: async () => {},
      query: async <Row>(text: string) => { statements.push(text); if (text === "active") await gate; return { rows: [] as Row[], rowCount: 0 }; },
      end: async () => { statements.push("closed"); },
    };
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    const active = client.query("active");
    const queued = client.query("queued");
    await Promise.resolve();
    const releasing = client.release();
    finish();
    await active;
    await expect(queued).rejects.toThrow("learning_cycle_hyperdrive_client_released");
    await releasing;
    expect(statements).toEqual(["active", "closed"]);
  });


  it("keeps the client usable after an individual query fails", async () => {
    let calls = 0;
    const driver: HyperdriveDriverClient = {
      connect: async () => {},
      query: async <Row>(text: string) => {
        calls++;
        if (text === "bad") throw new Error("query_failed");
        return { rows: [] as Row[], rowCount: 0 };
      },
      end: async () => {},
    };
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    await expect(client.query("bad")).rejects.toThrow("query_failed");
    await expect(client.query("good")).resolves.toEqual({ rows: [], rowCount: 0 });
    expect(calls).toBe(2);
    await client.release();
  });

  it("does not retry driver close after a failed idempotent release", async () => {
    let closes = 0;
    const driver: HyperdriveDriverClient = {
      connect: async () => {},
      query: async <Row>() => ({ rows: [] as Row[], rowCount: 0 }),
      end: async () => { closes++; throw new Error("close_failed"); },
    };
    const client = await createHyperdriveLearningCyclePool(binding, () => driver).connect();
    const first = client.release();
    const second = client.release();
    await expect(first).rejects.toThrow("close_failed");
    await expect(second).rejects.toThrow("close_failed");
    expect(closes).toBe(1);
  });

  it.each([
    "https://db.example.test/database",
    "postgres://",
    "postgres://db.example.test",
    "postgres://db.example.test/",
    "postgres://db.example.test/database#fragment",
    " postgres://db.example.test/database",
    "postgres://db.example.test/database ",
    "postgres://db.example.test/database\\n",
  ])("rejects malformed or non-Postgres connection binding %s", connectionString => {
    const factory = vi.fn();
    expect(() => createHyperdriveLearningCyclePool({ connectionString }, factory)).toThrow("learning_cycle_hyperdrive_binding_invalid");
    expect(factory).not.toHaveBeenCalled();
  });

  it("rejects an oversized connection string before invoking the factory", () => {
    const factory = vi.fn();
    const connectionString = "postgres://db.example.test/" + "x".repeat(5_000);
    expect(() => createHyperdriveLearningCyclePool({ connectionString }, factory)).toThrow("learning_cycle_hyperdrive_binding_invalid");
    expect(factory).not.toHaveBeenCalled();
  });

  it("accepts postgres and postgresql URL schemes with query options", async () => {
    for (const connectionString of [
      "postgres://user:pass@db.example.test:5432/mantu?sslmode=require",
      "postgresql://user:pass@db.example.test/mantu?application_name=mantu",
    ]) {
      const driver = new Driver();
      const client = await createHyperdriveLearningCyclePool({ connectionString }, () => driver).connect();
      expect(driver.connected).toBe(1);
      await client.release();
    }
  });

});
