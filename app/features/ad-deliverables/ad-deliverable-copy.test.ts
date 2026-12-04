import { describe, expect, it } from "vitest";

import {
  AD_DELIVERABLES,
  adWorkflowPath,
  isAdDeliverableKind,
} from "./ad-deliverable-copy";

describe("ad deliverable descriptors", () => {
  it("keeps the two slices path-disjoint and self-describing", () => {
    expect(AD_DELIVERABLES.tof_ad.path).toBe("/tof-ad");
    expect(AD_DELIVERABLES.bof_ad.path).toBe("/bof-ad");
    expect(AD_DELIVERABLES.tof_ad.label).toBe("Top-of-funnel ad");
    expect(AD_DELIVERABLES.bof_ad.label).toBe("Bottom-of-funnel ad");
    for (const descriptor of Object.values(AD_DELIVERABLES)) {
      expect(descriptor.kind).toBe(
        descriptor.path === "/tof-ad" ? "tof_ad" : "bof_ad",
      );
      // Creator-facing copy describes the task and outcome, never the run's
      // internals (plan MR-02).
      for (const copy of [
        descriptor.workspaceDescription,
        descriptor.briefSummary,
        descriptor.sourceGuidance,
      ]) {
        expect(copy.length).toBeGreaterThan(0);
        expect(copy).not.toMatch(
          /novelty-aware|untrusted evidence|semantic|durable lifecycle/iu,
        );
      }
    }
  });

  it("builds run paths under the deliverable's own root", () => {
    expect(adWorkflowPath("tof_ad", "abc")).toBe("/tof-ad/abc");
    expect(adWorkflowPath("bof_ad", "abc")).toBe("/bof-ad/abc");
  });

  it("recognizes exactly the two ad kinds", () => {
    expect(isAdDeliverableKind("tof_ad")).toBe(true);
    expect(isAdDeliverableKind("bof_ad")).toBe(true);
    expect(isAdDeliverableKind("advertorial")).toBe(false);
    expect(isAdDeliverableKind("creator_brief")).toBe(false);
  });
});
