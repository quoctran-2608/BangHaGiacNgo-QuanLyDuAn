/**
 * Real SQLite Test Harness for Cloudflare SQLite-backed Durable Object tests.
 *
 * Uses Node.js 22 built-in `node:sqlite` (`DatabaseSync`) to execute real SQLite
 * statements (schemas, primary keys, indexes, transactions, disk persistence across
 * simulated Worker/DO restarts) conforming to the Cloudflare `SqlStorage` contract.
 *
 * Note: This verifies real SQLite semantics and coordinator concurrency in Node.js 22,
 * while native Cloudflare `workerd` / `wrangler dev` verification is performed separately
 * on a machine with Wrangler installed.
 */

import { DatabaseSync } from 'node:sqlite';
import type {
  DurableObjectNamespaceLike,
  DurableObjectStateLike,
  DurableObjectStorageLike,
  SqlStorageCursor,
  WorkerEnv,
} from '../src/cfTypes.js';
import {
  LunarReminderCoordinator,
  type CoordinatorDependencies,
} from '../src/deliveryStore.js';

export class NodeSqliteDurableStorage implements DurableObjectStorageLike {
  readonly db: DatabaseSync;

  constructor(filename = ':memory:') {
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  readonly sql = {
    exec: <T = Record<string, unknown>>(
      query: string,
      ...bindings: unknown[]
    ): SqlStorageCursor<T> => {
      const trimmed = query.trim();
      const stmt = this.db.prepare(trimmed);
      const isRead = /^SELECT\b/i.test(trimmed);
      const sqlParams = bindings as Array<string | number | null | Uint8Array>;

      if (isRead) {
        const rows = stmt.all(...sqlParams) as T[];
        return {
          toArray: () => rows,
          one: () => {
            if (rows.length !== 1) {
              throw new Error(`Expected exactly 1 row, got ${rows.length}`);
            }
            return rows[0];
          },
          rowsRead: rows.length,
          rowsWritten: 0,
        };
      }

      const info = stmt.run(...sqlParams);
      const written = Number(info.changes ?? 0);
      return {
        toArray: () => [] as T[],
        one: () => {
          throw new Error('No rows returned from write statement');
        },
        rowsRead: 0,
        rowsWritten: written,
      };
    },
  };

  transactionSync<T>(closure: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = closure();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if transaction already closed
      }
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}

export function createTestDoBinding(
  storage: NodeSqliteDurableStorage,
  envRef: () => WorkerEnv,
  deps: CoordinatorDependencies = {}
): {
  namespace: DurableObjectNamespaceLike;
  getCoordinator: () => LunarReminderCoordinator;
} {
  const state: DurableObjectStateLike = {
    storage,
    blockConcurrencyWhile: async <T>(cb: () => Promise<T>) => cb(),
  };

  let instance: LunarReminderCoordinator | null = null;
  const getCoordinator = () => {
    if (!instance) {
      instance = new LunarReminderCoordinator(state, envRef(), deps);
    }
    return instance;
  };

  const namespace: DurableObjectNamespaceLike = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const req =
          input instanceof Request ? input : new Request(String(input), init);
        return getCoordinator().fetch(req);
      },
    }),
  };

  return { namespace, getCoordinator };
}
