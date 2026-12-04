import { readFile } from "node:fs/promises";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { RetrievalProjectionSynchronizer } from "~/lib/openai/retrieval-projection-reconciler.server";
import {
  RETRIEVAL_PROJECTION_PROVIDER_TIMEOUT_MS,
  RETRIEVAL_PROJECTION_RECONCILIATION_LIMIT,
} from "~/lib/openai/retrieval-projection-policy";
import type { RetrievalProjectionDao } from "~/lib/openai/retrieval-projection.types";
import { ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE } from "~/schemas/asset";
import { retrievalEnvironmentSchema } from "~/schemas/retrieval-projection";

import { RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY } from "./api.cron.retrieval-projection.policy";
import { retrievalProjectionOutboxWorkload } from "./api.cron.retrieval-projection.server";

function dao(): RetrievalProjectionDao {
  return {
    reconcileDesired: vi.fn(),
    requestAssetAbsent: vi.fn(),
    listSyncCandidates: vi.fn(),
    claim: vi.fn(),
    prepareOperation: vi.fn(),
    recordFileCreated: vi.fn(),
    recordAttached: vi.fn(),
    recordRepairDetached: vi.fn(),
    recordReady: vi.fn(),
    recordIndexing: vi.fn(),
    recordAbsent: vi.fn(),
    resetProviderState: vi.fn(),
    recordFailure: vi.fn(),
    listInventory: vi.fn(),
    beginProviderRepair: vi.fn(),
  };
}

function synchronizer(): RetrievalProjectionSynchronizer {
  return {
    syncProjection: vi.fn(),
    reconcileProviderDrift: vi.fn(),
  };
}

describe("retrieval-projection scheduled workload", () => {
  it("claims only durable projection-removal intent at concurrency one", () => {
    const projections = dao();
    const projectionSynchronizer = synchronizer();
    const workload = retrievalProjectionOutboxWorkload({
      dao: projections,
      synchronizer: projectionSynchronizer,
      environment: retrievalEnvironmentSchema.parse("test"),
    });

    expect(workload.eventTypes).toEqual([
      ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE,
    ]);
    expect({
      eventTypes: workload.eventTypes,
      claimLimit: workload.claimLimit,
      concurrency: workload.concurrency,
      consumerAttemptTimeoutMs: workload.consumerAttemptTimeoutMs,
      inProcessConsumerRetries: workload.inProcessConsumerRetries,
    }).toEqual(RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY.dispatch);
    expect(workload.consumer).toBeTypeOf("function");
    expect(projections.requestAssetAbsent).not.toHaveBeenCalled();
    expect(projectionSynchronizer.syncProjection).not.toHaveBeenCalled();
  });

  it("keeps the deployed cadence and parser-visible route budget aligned", async () => {
    const [vercelText, routeSource] = await Promise.all([
      readFile(new URL("../../vercel.json", import.meta.url), "utf8"),
      readFile(
        new URL("./api.cron.retrieval-projection.ts", import.meta.url),
        "utf8",
      ),
    ]);
    const vercel = z
      .object({
        crons: z.array(z.object({ path: z.string(), schedule: z.string() })),
      })
      .parse(JSON.parse(vercelText));
    const configured = vercel.crons.find(
      (cron) => cron.path === "/api/cron/retrieval-projection",
    );
    const durationMatch = routeSource.match(
      /export const config = \{ maxDuration: (\d+) \};/u,
    );
    const literalMaxDuration = Number(durationMatch?.[1]);

    expect(configured?.schedule).toBe(
      RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY.cron.schedule,
    );
    expect(literalMaxDuration).toBe(
      RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY.cron.maxDurationSeconds,
    );
    expect(RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY.cron).toEqual({
      schedule: "*/5 * * * *",
      maxDurationSeconds: 300,
    });
    expect(RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY.dispatch).toMatchObject({
      claimLimit: 1,
      concurrency: 1,
      consumerAttemptTimeoutMs: 90_000,
      inProcessConsumerRetries: 0,
    });
    expect(RETRIEVAL_PROJECTION_RECONCILIATION_LIMIT).toBe(1);
    const dispatch = RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY.dispatch;
    const dispatchAttempts = Math.ceil(
      dispatch.claimLimit / dispatch.concurrency,
    );
    const providerHeavyBudget =
      dispatchAttempts * dispatch.consumerAttemptTimeoutMs +
      RETRIEVAL_PROJECTION_PROVIDER_TIMEOUT_MS +
      RETRIEVAL_PROJECTION_RECONCILIATION_LIMIT *
        RETRIEVAL_PROJECTION_PROVIDER_TIMEOUT_MS;
    expect(providerHeavyBudget).toBeLessThan(literalMaxDuration * 1_000);
  });
});
