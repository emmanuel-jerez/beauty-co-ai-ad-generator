import { readFile } from "node:fs/promises";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { ImageRepresentationDao } from "~/lib/openai/image-representation.types";
import { IMAGE_REPRESENTATION_RECONCILIATION_LIMIT } from "~/lib/openai/image-representation-policy";
import type { OutboxSweepSummary } from "~/lib/outbox/outbox.types";
import { IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE } from "~/schemas/image-representation";

import { IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY } from "./api.cron.image-enrichment.policy";
import {
  imageEnrichmentOutboxWorkload,
  runImageEnrichmentSweep,
} from "./api.cron.image-enrichment.server";

function dao(): ImageRepresentationDao {
  return {
    claim: vi.fn(),
    recordReady: vi.fn(),
    recordAttemptFailure: vi.fn(),
    reconcileFailedDeliveries: vi.fn(async () => 0),
    reconcileCurrent: vi.fn(),
    retryFailed: vi.fn(),
  };
}

describe("image-enrichment scheduled workload", () => {
  it("claims only compatible image-representation events", () => {
    const workload = imageEnrichmentOutboxWorkload({ representations: dao() });

    expect(workload.eventTypes).toEqual([
      IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE,
    ]);
    expect({
      claimLimit: workload.claimLimit,
      concurrency: workload.concurrency,
      consumerAttemptTimeoutMs: workload.consumerAttemptTimeoutMs,
      inProcessConsumerRetries: workload.inProcessConsumerRetries,
    }).toEqual({
      claimLimit: IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.dispatch.claimLimit,
      concurrency: IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.dispatch.concurrency,
      consumerAttemptTimeoutMs:
        IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.dispatch
          .consumerAttemptTimeoutMs,
      inProcessConsumerRetries:
        IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.dispatch
          .inProcessConsumerRetries,
    });
    expect(workload.consumer).toBeTypeOf("function");
  });

  it("builds without resolving provider or storage credentials", () => {
    const representations = dao();

    imageEnrichmentOutboxWorkload({ representations });

    expect(representations.claim).not.toHaveBeenCalled();
  });

  it("reconciles terminal deliveries before and after each outbox sweep", async () => {
    const representations = dao();
    vi.mocked(representations.reconcileCurrent).mockResolvedValue(0);
    const order: string[] = [];
    vi.mocked(representations.reconcileFailedDeliveries).mockImplementation(
      async () => {
        order.push("reconcile-failed");
        return 0;
      },
    );
    const expected: OutboxSweepSummary = {
      reconciled: { requeued: 0, failed: 1 },
      dispatch: { claimed: 0, dispatched: 0, retried: 0, failed: 0 },
    };
    const sweep = vi.fn(async () => {
      order.push("sweep");
      return expected;
    });

    await expect(
      runImageEnrichmentSweep({
        representations,
        sweep,
      }),
    ).resolves.toEqual(expected);

    expect(order).toEqual(["reconcile-failed", "sweep", "reconcile-failed"]);
    expect(representations.reconcileCurrent).toHaveBeenCalledWith({
      limit: IMAGE_REPRESENTATION_RECONCILIATION_LIMIT,
    });
    expect(sweep).toHaveBeenCalledWith(
      expect.objectContaining({
        eventTypes: [IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE],
      }),
    );
  });

  it("keeps the deployed schedule and literal route budget aligned", async () => {
    const [vercelText, routeSource] = await Promise.all([
      readFile(new URL("../../vercel.json", import.meta.url), "utf8"),
      readFile(
        new URL("./api.cron.image-enrichment.ts", import.meta.url),
        "utf8",
      ),
    ]);
    const vercel = z
      .object({
        crons: z
          .array(
            z.object({
              path: z.string().optional(),
              schedule: z.string().optional(),
            }),
          )
          .optional(),
      })
      .parse(JSON.parse(vercelText));
    const configured = vercel.crons?.find(
      (cron) => cron.path === "/api/cron/image-enrichment",
    );
    const durationMatch = routeSource.match(
      /export const config = \{ maxDuration: (\d+) \};/u,
    );
    const literalMaxDuration = Number(durationMatch?.[1]);

    expect(configured?.schedule).toBe(
      IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.cron.schedule,
    );
    expect(literalMaxDuration).toBe(
      IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.cron.maxDurationSeconds,
    );
    expect(IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.cron).toMatchObject({
      maxDurationSeconds: 300,
      schedule: "* * * * *",
    });
    const dispatch = IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY.dispatch;
    expect(dispatch).toMatchObject({
      claimLimit: 1,
      concurrency: 1,
      consumerAttemptTimeoutMs: 120_000,
    });
    const worstCaseAttempts = Math.ceil(
      dispatch.claimLimit / dispatch.concurrency,
    );
    expect(worstCaseAttempts * dispatch.consumerAttemptTimeoutMs).toBeLessThan(
      literalMaxDuration * 1_000,
    );
  });
});
