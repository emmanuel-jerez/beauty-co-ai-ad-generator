import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY,
  IMMEDIATE_GENERATION_LAUNCH_POLICY,
} from "./launch-policy";

describe("generation-launch scheduled workload policy", () => {
  it("keeps the complete hung-consumer envelope inside the deployed route budget", async () => {
    const [vercelText, routeSource] = await Promise.all([
      readFile(new URL("../../../vercel.json", import.meta.url), "utf8"),
      readFile(
        new URL("../../routes/api.cron.generation-launch.ts", import.meta.url),
        "utf8",
      ),
    ]);
    const vercel = z
      .object({
        crons: z.array(z.object({ path: z.string(), schedule: z.string() })),
      })
      .parse(JSON.parse(vercelText));
    const configured = vercel.crons.find(
      (cron) => cron.path === "/api/cron/generation-launch",
    );
    const durationMatch = routeSource.match(
      /export const config = \{ maxDuration: (\d+) \};/u,
    );
    const literalMaxDurationMs = Number(durationMatch?.[1]) * 1_000;
    const { dispatch, cron } = GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY;

    expect(configured?.schedule).toBe(cron.schedule);
    expect(literalMaxDurationMs).toBe(cron.maxDurationSeconds * 1_000);
    expect(dispatch).toMatchObject({
      claimLimit: 10,
      concurrency: 5,
      consumerAttemptTimeoutMs: 15_000,
      inProcessConsumerRetries: 0,
    });

    const waves = Math.ceil(dispatch.claimLimit / dispatch.concurrency);
    const attemptsPerEvent = dispatch.inProcessConsumerRetries + 1;
    const hungConsumerBudgetMs =
      waves * attemptsPerEvent * dispatch.consumerAttemptTimeoutMs;
    expect(hungConsumerBudgetMs).toBeLessThan(literalMaxDurationMs);
    expect(hungConsumerBudgetMs).toBeLessThanOrEqual(literalMaxDurationMs / 2);
  });
});

describe("generation-launch immediate dispatch policy", () => {
  it("keeps the request-scoped fast path single-claim and dispatch-only", () => {
    const { dispatch } = IMMEDIATE_GENERATION_LAUNCH_POLICY;

    // An interrupted request function may strand at most one claimed event
    // for one claim timeout; reconciliation and retries stay in the cron.
    expect(dispatch).toMatchObject({
      claimLimit: 1,
      concurrency: 1,
      inProcessConsumerRetries: 0,
    });
    expect(dispatch.eventTypes).toEqual(
      GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY.dispatch.eventTypes,
    );
    expect(dispatch.consumerAttemptTimeoutMs).toBeLessThanOrEqual(
      GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY.dispatch
        .consumerAttemptTimeoutMs,
    );
    expect("cron" in IMMEDIATE_GENERATION_LAUNCH_POLICY).toBe(false);
  });
});
