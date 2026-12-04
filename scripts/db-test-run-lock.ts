/**
 * The database suite's cross-process mutex.
 *
 * Vitest serializes files inside one process, but multiple worktrees can still
 * start independent `pnpm test:db` processes against the same development
 * database. The suite-wide sweep in either process would then delete the
 * other's fixtures. The transaction-scoped lock works through Neon's
 * transaction-mode pooler and releases on rollback after either a pass or a
 * failure; destroying the dedicated client remains the final backstop.
 */

export type DbTestRunLockClient = {
  readonly query: (statement: string) => Promise<unknown>;
  readonly release: (destroy?: Error | boolean) => void;
};

export const DB_TEST_RUN_BEGIN_SQL = "BEGIN";
export const DB_TEST_RUN_IDLE_TIMEOUT_SQL =
  "SET LOCAL idle_in_transaction_session_timeout = 0";
export const DB_TEST_RUN_LOCK_SQL = `
  SELECT pg_advisory_xact_lock(
    hashtextextended(current_database() || ':beauty-co-ai-ad-generator:db-test-suite-xact-v1', 0)
  )
`;
export const DB_TEST_RUN_ROLLBACK_SQL = "ROLLBACK";

export async function withDbTestRunLock<Result>(
  client: DbTestRunLockClient,
  run: () => Promise<Result>,
): Promise<Result> {
  let transactionStarted = false;
  try {
    await client.query(DB_TEST_RUN_BEGIN_SQL);
    transactionStarted = true;
    // Neon defaults idle transactions to five minutes, while the complete
    // suite can run longer. This setting is local to the lock transaction.
    await client.query(DB_TEST_RUN_IDLE_TIMEOUT_SQL);
    await client.query(DB_TEST_RUN_LOCK_SQL);
    return await run();
  } finally {
    try {
      if (transactionStarted) await client.query(DB_TEST_RUN_ROLLBACK_SQL);
    } finally {
      // This connection exists only to own the lock. Destroy it instead of
      // returning transaction state to the pool if rollback itself failed.
      client.release(true);
    }
  }
}
