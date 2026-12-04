import { DatabaseError, NeonDbError } from "@neondatabase/serverless";
import { DrizzleQueryError } from "drizzle-orm";

export type DatabaseFailureClassification = "transient" | "invariant";

const TRANSIENT_SQLSTATE_CLASSES = new Set(["08", "40", "53", "57"]);

/** Classify only errors emitted by the configured Neon database client. */
export function classifyDatabaseFailure(
  error: unknown,
): DatabaseFailureClassification | undefined {
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  if (!(cause instanceof DatabaseError || cause instanceof NeonDbError)) {
    return undefined;
  }
  const code = cause.code;
  return code === undefined || TRANSIENT_SQLSTATE_CLASSES.has(code.slice(0, 2))
    ? "transient"
    : "invariant";
}
