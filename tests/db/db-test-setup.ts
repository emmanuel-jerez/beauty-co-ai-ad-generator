import { afterAll } from "vitest";

import { closeDatabase } from "~/lib/db/client.server";

/**
 * Runs once per database test file (vitest evaluates setup files in each
 * file's own module context, which is also why each file gets its own pool).
 *
 * Without this, a file that queried anything leaves up to five open WebSocket
 * connections to Neon behind, and the vitest worker cannot exit — the run
 * hangs after the last assertion passes, which looks like a broken test rather
 * than a leaked handle.
 */
afterAll(async () => {
  await closeDatabase();
});
