import { describe, expect, it, vi } from "vitest";
import { probeLearningCyclePool } from "./learning-cycle-pool-probe";
import type { LearningCycleSqlClient, LearningCycleSqlPool } from "./learning-cycle-pool";

class ProbePool implements LearningCycleSqlPool {
  statements: string[] = [];
  released = 0;
  isolation: unknown = "read committed";
  version: unknown = "160004";
  failOn?: string;
  async connect(): Promise<LearningCycleSqlClient> {
    return {
      query: async <Row = Record<string, unknown>>(text: string) => {
        this.statements.push(text);
        if (this.failOn === text) throw new Error("driver details must not escape");
        if (text === "show transaction_isolation") return { rows: [{ transaction_isolation: this.isolation }] as Row[], rowCount: 1 };
        if (text.includes("server_version_num")) return { rows: [{ server_version_num: this.version }] as Row[], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
      release: () => { this.released++; },
    };
  }
}

describe("Learning Cycle Postgres pool capability probe", () => {
  it("verifies read committed, supported Postgres and transaction advisory locks", async () => {
    const pool = new ProbePool();
    await expect(probeLearningCyclePool(pool)).resolves.toEqual({
      status: "ready", serverVersion: 160004, isolation: "read committed", advisoryLocks: true, rolledBack: true,
    });
    expect(pool.statements).toEqual([
      "begin", "show transaction_isolation",
      "select current_setting('server_version_num') as server_version_num",
      "select pg_advisory_xact_lock(hashtextextended($1, 0))", "rollback",
    ]);
    expect(pool.released).toBe(1);
  });

  it("rejects an invalid pool without attempting a connection", async () => {
    await expect(probeLearningCyclePool(null as never)).resolves.toEqual({ status: "unavailable", reason: "pool_invalid" });
  });

  it("normalizes connection errors without leaking driver details", async () => {
    const pool = { connect: vi.fn().mockRejectedValue(new Error("secret connection string")) };
    await expect(probeLearningCyclePool(pool)).resolves.toEqual({ status: "unavailable", reason: "connection_failed" });
  });

  it("fails closed when the transaction isolation level differs", async () => {
    const pool = new ProbePool(); pool.isolation = "serializable";
    const result = await probeLearningCyclePool(pool);
    expect(result).toEqual({ status: "unavailable", reason: "transaction_capability_missing" });
    expect(pool.statements.at(-1)).toBe("rollback");
    expect(pool.released).toBe(1);
  });

  it.each(["", "unknown", "99999", "not-a-number"])("rejects malformed/unsupported server version %s", async version => {
    const pool = new ProbePool(); pool.version = version;
    const result = await probeLearningCyclePool(pool);
    expect(result).toEqual({ status: "unavailable", reason: "server_version_unsupported" });
    expect(pool.statements.at(-1)).toBe("rollback");
  });

  it("rejects a server version below the supported floor", async () => {
    const pool = new ProbePool(); pool.version = "90600";
    expect(await probeLearningCyclePool(pool)).toEqual({ status: "unavailable", reason: "server_version_unsupported" });
  });

  it("fails closed if transaction advisory locks are unavailable", async () => {
    const pool = new ProbePool(); pool.failOn = "select pg_advisory_xact_lock(hashtextextended($1, 0))";
    expect(await probeLearningCyclePool(pool)).toEqual({ status: "unavailable", reason: "advisory_lock_unavailable" });
    expect(pool.statements.at(-1)).toBe("rollback");
  });

  it("reports rollback failure as unavailable", async () => {
    const pool = new ProbePool(); pool.failOn = "rollback";
    expect(await probeLearningCyclePool(pool)).toEqual({ status: "unavailable", reason: "rollback_failed" });
    expect(pool.released).toBe(1);
  });

  it("reports begin failure and releases the checked-out client", async () => {
    const pool = new ProbePool(); pool.failOn = "begin";
    expect(await probeLearningCyclePool(pool)).toEqual({ status: "unavailable", reason: "transaction_begin_failed" });
    expect(pool.released).toBe(1);
    expect(pool.statements).toEqual(["begin"]);
  });

  it("never queries or mutates application tables", async () => {
    const pool = new ProbePool();
    await probeLearningCyclePool(pool);
    expect(pool.statements.some(sql => /learning_cycles|learning_cycle_events|learning_cycle_outbox/i.test(sql))).toBe(false);
  });

  it("always returns only a bounded, secret-free status contract", async () => {
    const pool = new ProbePool(); pool.failOn = "begin";
    const result = await probeLearningCyclePool(pool);
    expect(JSON.stringify(result)).not.toMatch(/secret|postgres|password|driver details/i);
    expect(JSON.stringify(result).length).toBeLessThan(256);
  });

  it("fails closed when client release fails", async () => {
    const pool = new ProbePool();
    const connect = pool.connect.bind(pool);
    pool.connect = async () => {
      const client = await connect();
      return { ...client, release: () => { throw new Error("release secret"); } };
    };
    expect(await probeLearningCyclePool(pool)).toEqual({ status: "unavailable", reason: "release_failed" });
  });

  it("classifies isolation query failures separately from begin failures", async () => {
    const pool = new ProbePool(); pool.failOn = "show transaction_isolation";
    expect(await probeLearningCyclePool(pool)).toEqual({ status: "unavailable", reason: "isolation_check_failed" });
    expect(pool.statements.at(-1)).toBe("rollback");
  });

  it("classifies server-version query failures separately", async () => {
    const pool = new ProbePool();
    pool.failOn = "select current_setting('server_version_num') as server_version_num";
    expect(await probeLearningCyclePool(pool)).toEqual({ status: "unavailable", reason: "version_check_failed" });
    expect(pool.statements.at(-1)).toBe("rollback");
  });

  it("does not attempt application capability queries if begin fails", async () => {
    const pool = new ProbePool(); pool.failOn = "begin";
    await probeLearningCyclePool(pool);
    expect(pool.statements).toEqual(["begin"]);
  });
});
