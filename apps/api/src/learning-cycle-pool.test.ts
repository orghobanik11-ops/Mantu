import { describe, expect, it, vi } from "vitest";
import {
  connectLearningCycleClient, releaseLearningCycleClient,
  withLearningCycleClient, withLearningCycleTransaction,
  type LearningCycleSqlClient, type LearningCycleSqlPool,
} from "./learning-cycle-pool";

class Pool implements LearningCycleSqlPool {
  statements: string[] = [];
  released = 0;
  fail?: string;
  releaseFails = false;
  async connect(): Promise<LearningCycleSqlClient> {
    return {
      query: async <Row = Record<string, unknown>>(text: string) => {
        this.statements.push(text);
        if (this.fail === text) throw new Error("query_failed");
        return { rows: [] as Row[], rowCount: 0 };
      },
      release: () => { this.released++; if (this.releaseFails) throw new Error("release_failed"); },
    };
  }
}

describe("Learning Cycle transaction-capable pool boundary", () => {
  it("rejects a missing or malformed pool before SQL", async () => {
    await expect(connectLearningCycleClient(null as unknown as LearningCycleSqlPool)).rejects.toThrow("learning_cycle_pool_invalid");
    await expect(connectLearningCycleClient({ connect: 1 } as unknown as LearningCycleSqlPool)).rejects.toThrow("learning_cycle_pool_invalid");
  });
  it("normalizes pool connection acquisition failures", async () => {
    const pool = { connect: vi.fn().mockRejectedValue(new Error("secret-bearing driver error")) };
    await expect(connectLearningCycleClient(pool)).rejects.toThrow("learning_cycle_pool_connection_failed");
  });
  it("releases a malformed acquired client when possible", async () => {
    const release = vi.fn();
    const pool = { connect: async () => ({ release }) } as unknown as LearningCycleSqlPool;
    await expect(connectLearningCycleClient(pool)).rejects.toThrow("learning_cycle_pool_client_invalid");
    expect(release).toHaveBeenCalledOnce();
  });

  it("awaits asynchronous cleanup of a malformed acquired client", async () => {
    let released = false;
    const pool = { connect: async () => ({ release: async () => { await Promise.resolve(); released = true; } }) } as unknown as LearningCycleSqlPool;
    await expect(connectLearningCycleClient(pool)).rejects.toThrow("learning_cycle_pool_client_invalid");
    expect(released).toBe(true);
  });
  it("validates a checked-out client and returns it", async () => {
    const pool = new Pool();
    const client = await connectLearningCycleClient(pool);
    expect(client).toBeTruthy();
    await releaseLearningCycleClient(client);
    expect(pool.released).toBe(1);
  });
  it("runs all transactional statements on one client and commits", async () => {
    const pool = new Pool();
    const value = await withLearningCycleTransaction(pool, async client => {
      await client.query("update aggregate");
      await client.query("insert event");
      await client.query("insert outbox");
      return "committed";
    });
    expect(value).toBe("committed");
    expect(pool.statements).toEqual(["begin", "set transaction isolation level read committed", "update aggregate", "insert event", "insert outbox", "commit"]);
    expect(pool.released).toBe(1);
  });
  it("rolls back callback failures and releases the client", async () => {
    const pool = new Pool();
    await expect(withLearningCycleTransaction(pool, async () => { throw new Error("domain_failed"); })).rejects.toThrow("domain_failed");
    expect(pool.statements.at(-1)).toBe("rollback");
    expect(pool.released).toBe(1);
  });
  it("attempts rollback after a commit failure because commit outcome is uncertain", async () => {
    const pool = new Pool(); pool.fail = "commit";
    await expect(withLearningCycleTransaction(pool, async () => "result")).rejects.toThrow("query_failed");
    expect(pool.statements.slice(-2)).toEqual(["commit", "rollback"]);
    expect(pool.released).toBe(1);
  });
  it("preserves the original query error when rollback also fails", async () => {
    const pool = new Pool();
    const original = pool.connect.bind(pool);
    pool.connect = async () => {
      const client = await original();
      return { ...client, query: async <Row = Record<string, unknown>>(text: string) => {
        if (text === "work") throw new Error("original_failure");
        if (text === "rollback") throw new Error("rollback_failure");
        return client.query<Row>(text);
      }};
    };
    await expect(withLearningCycleTransaction(pool, client => client.query("work"))).rejects.toThrow("original_failure");
    expect(pool.released).toBe(1);
  });
  it("does not let client release errors mask a successful result", async () => {
    const pool = new Pool(); pool.releaseFails = true;
    await expect(withLearningCycleClient(pool, async () => 42)).resolves.toBe(42);
    expect(pool.released).toBe(1);
  });
  it("does not let client release errors mask the original callback failure", async () => {
    const pool = new Pool(); pool.releaseFails = true;
    await expect(withLearningCycleClient(pool, async () => { throw new Error("callback_failure"); })).rejects.toThrow("callback_failure");
  });
  it("rejects non-function callbacks before acquiring a client", async () => {
    const pool = new Pool();
    await expect(withLearningCycleClient(pool, null as unknown as () => Promise<void>)).rejects.toThrow("learning_cycle_pool_callback_invalid");
    expect(pool.released).toBe(0);
  });
  it("normalizes synchronous and asynchronous release failures without exposing driver details", async () => {
    const syncFailure = await releaseLearningCycleClient({ query: vi.fn(), release: () => { throw new Error("secret"); } });
    const asyncFailure = await releaseLearningCycleClient({ query: vi.fn(), release: async () => { throw new Error("secret"); } });
    expect(syncFailure).toBe(false);
    expect(asyncFailure).toBe(false);
  });

  it("awaits asynchronous client release before returning", async () => {
    const pool = new Pool();
    let ended = false;
    const original = pool.connect.bind(pool);
    pool.connect = async () => {
      const client = await original();
      return { ...client, release: async () => { await Promise.resolve(); ended = true; } };
    };
    await withLearningCycleClient(pool, async () => "done");
    expect(ended).toBe(true);
  });
});
