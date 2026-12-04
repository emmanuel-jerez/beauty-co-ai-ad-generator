import { timingSafeEqual } from "node:crypto";

import * as Redacted from "effect/Redacted";

/**
 * Who is allowed to trigger a scheduled route.
 *
 * A Vercel cron route has a public URL like any other route, so its only door
 * is this check. Everything about it is fail-closed: an unset secret denies
 * rather than admits, a missing header denies, and the comparison itself takes
 * the same time whether the first character is wrong or the last one is.
 *
 * Pure, and takes the secret as an argument, so the deny paths — the ones that
 * matter and the ones nobody exercises by hand — are ordinary unit tests.
 *
 * It takes the configured secret redacted and unwraps it here, in the one
 * comparison that needs the bytes. That keeps `CRON_SECRET` unprintable
 * everywhere else — including in the route modules that read it and hand it
 * along — while leaving this check exactly as strict as it was.
 */

export type CronAuthorization =
  /** The request carried the configured secret. */
  | { readonly kind: "authorized" }
  /**
   * No secret is configured, so no request can be authorized. Distinguished
   * from a wrong secret because the operator fix is different: this one is a
   * missing environment variable, not an intruder.
   */
  | { readonly kind: "unconfigured" }
  /** A secret is configured and this request did not present it. */
  | { readonly kind: "unauthorized" };

export interface CronAuthorizationInput {
  readonly authorizationHeader: string | null;
  readonly secret: Redacted.Redacted<string> | undefined;
}

export function authorizeCronRequest(
  input: CronAuthorizationInput,
): CronAuthorization {
  const secret: string =
    input.secret === undefined ? "" : Redacted.value(input.secret);
  if (secret === "") {
    return { kind: "unconfigured" };
  }

  const presented: string = input.authorizationHeader ?? "";
  return constantTimeEqual(presented, `Bearer ${secret}`)
    ? { kind: "authorized" }
    : { kind: "unauthorized" };
}

/**
 * Compare two strings without letting the time taken reveal how much of the
 * first one was right.
 *
 * `timingSafeEqual` refuses buffers of different lengths, so both are copied
 * into buffers of the same size before comparing and the length equality is
 * folded into the result afterwards. Length still leaks, which is unavoidable
 * and harmless: the length of a bearer token is not the secret.
 */
function constantTimeEqual(a: string, b: string): boolean {
  const bufferA: Buffer = Buffer.from(a, "utf8");
  const bufferB: Buffer = Buffer.from(b, "utf8");
  const width: number = Math.max(bufferA.length, bufferB.length);
  const paddedA: Buffer = Buffer.alloc(width);
  const paddedB: Buffer = Buffer.alloc(width);
  bufferA.copy(paddedA);
  bufferB.copy(paddedB);
  return timingSafeEqual(paddedA, paddedB) && bufferA.length === bufferB.length;
}
