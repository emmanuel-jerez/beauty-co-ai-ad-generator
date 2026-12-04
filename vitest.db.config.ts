import { defineConfig } from "vitest/config";

// The database suite. Never run directly: `pnpm test:db` goes through
// scripts/run-db-tests.ts, which applies migrations and sweeps the reserved
// `db_test` namespace first, and scripts/check-db-test-entry-points.ts fails
// `pnpm build` when any other executable surface names this file. Kept out of
// the root vite.config.ts projects so db tests never run under the unit
// suite's coverage floors — they need a real database, which unit tests must
// never require.
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    include: ["app/**/*.db.test.{ts,tsx}"],
    globals: true,
    testTimeout: 30_000,
    // Every file in this suite runs against the one BWS-backed database, so
    // files running in parallel would see and mutate each other's fixtures.
    // Files run one at a time here; scripts/run-db-tests.ts separately locks
    // the database so independent suite processes cannot overlap either.
    fileParallelism: false,
    // Ends the connection pool each file opened, so the vitest worker can
    // exit instead of hanging on live WebSockets to Neon.
    setupFiles: ["./tests/db/db-test-setup.ts"],
  },
});
