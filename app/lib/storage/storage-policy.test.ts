import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  STORAGE_EXPIRATION_CLAIM_TIMEOUT_MS,
  STORAGE_EXPIRATION_PROVIDER_TIMEOUT_MS,
} from "./storage-policy";

/**
 * The expiry sweep's numbers, read against the route that has to run inside
 * them.
 *
 * Same guardrail `processing-policy.test.ts` keeps over the dispatch route, and
 * for the same reason: the budget lives in the route module because that is
 * where Vercel reads it, the batch and the deadlines live here, and neither
 * file can see the other. An assertion that reads both is the only place the
 * arithmetic between them is actually true.
 */

const HERE: string = dirname(fileURLToPath(import.meta.url));
const EXPIRY_ROUTE_PATH: string = resolve(
  HERE,
  "../../routes/api.cron.storage-expiry.ts",
);

function declaredRouteBudgetMs(): number {
  const source: string = readFileSync(EXPIRY_ROUTE_PATH, "utf8");
  const match: RegExpMatchArray | null = source.match(
    /export const config = \{ maxDuration: (\d+) \}/u,
  );
  if (match?.[1] === undefined) {
    throw new Error(
      "Could not read maxDuration from the storage expiry route. If the declaration moved, update this guardrail rather than deleting it.",
    );
  }
  return Number(match[1]) * 1_000;
}

describe("the expiry invocation budget", () => {
  it("gives up on a hung Blob call while the sweep can still record it", () => {
    // The whole point of the bound. Reaching it first leaves the sweep alive to
    // release the claim and write down a failure; reaching the route's budget
    // first means the platform kills the invocation with nothing recorded about
    // any of the claims it was holding.
    expect(STORAGE_EXPIRATION_PROVIDER_TIMEOUT_MS).toBeLessThan(
      declaredRouteBudgetMs(),
    );
  });

  it("keeps one pathological object from consuming the whole invocation", () => {
    // A claim performs at most two Blob operations and the sweep allows each a
    // single immediate retry, so four attempts is the worst one object can
    // cost. That has to stay a fraction of the budget, or the other claims in
    // the batch are paying for it.
    expect(STORAGE_EXPIRATION_PROVIDER_TIMEOUT_MS * 4).toBeLessThan(
      declaredRouteBudgetMs(),
    );
  });

  it("stays well inside the stale-claim timeout, so a slow sweep keeps its rows", () => {
    expect(declaredRouteBudgetMs()).toBeLessThan(
      STORAGE_EXPIRATION_CLAIM_TIMEOUT_MS,
    );
  });
});
