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
    await expect(pool.connect()).rejects.not.toThrow("postgres://");
    expect(driver.ended).toBe(2);
  });

  it("contains asynchronous end failures at the shared release boundary", async () => {
    const driver = new Driver(); driver.failEnd = true;
    const pool = createHyperdriveLearningCyclePool(binding, () => driver);
    await expect(withLearningCycleTransaction(pool, async () => "committed")).resolves.toBe("committed");
    expect(driver.ended).toBe(1);
  });
});
