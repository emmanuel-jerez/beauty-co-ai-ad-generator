import { expect } from "vitest";

/**
 * Shared by the database suites that assert *which* constraint rejected a write.
 *
 * That distinction is the whole value of those assertions: a test that only
 * checks "the write failed" passes just as happily when the wrong rule fires, so
 * a schema change that moves a rule from one constraint to another goes
 * unnoticed. Drizzle makes the check awkward, which is why this is a shared
 * helper rather than a one-liner at each call site — it wraps a driver failure
 * in its own error whose message is the failed SQL, leaving the constraint name
 * Postgres reported one or two `cause` links down.
 */

/** Flattens an error's `cause` chain into one searchable string. */
export function describeErrorChain(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages.length > 0 ? messages.join(" | ") : String(error);
}

/**
 * Asserts that a write is rejected, and that the named constraint is what
 * rejected it. Fails loudly when Postgres accepts the write instead, because a
 * silently-accepted write is the failure this is guarding against.
 */
export async function expectConstraintViolation(
  write: () => PromiseLike<unknown>,
  constraint: string,
): Promise<void> {
  let failure: unknown;
  let succeeded = false;
  try {
    await write();
    succeeded = true;
  } catch (error: unknown) {
    failure = error;
  }

  if (succeeded) {
    throw new Error(
      `expected the write to be rejected by ${constraint}, but Postgres accepted it`,
    );
  }
  expect(describeErrorChain(failure)).toContain(constraint);
}
