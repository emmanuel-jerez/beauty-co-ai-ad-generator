import { afterEach, describe, expect, it, vi } from "vitest";

import { playwrightTraceMode } from "./playwright-artifact-policy";
import { vercelBypassStorageStatePath } from "./vercel-bypass";

describe("Playwright trace artifact policy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("disables traces for a deployed smoke target", () => {
    expect(playwrightTraceMode("https://preview.example.test")).toBe("off");
  });

  it("retains failure traces only for the local target", () => {
    expect(playwrightTraceMode(undefined)).toBe("retain-on-failure");
  });

  it("wires the cookie bootstrap without a global bypass header", async () => {
    vi.stubEnv("CI", "true");
    vi.stubEnv("E2E_BASE_URL", "https://preview.example.test");
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", "fake-bypass-secret");
    vi.resetModules();

    const { default: config } = await import("../playwright.config");

    expect(config.use?.trace).toBe("off");
    expect(config.reporter).toBe("list");
    expect(config.use?.extraHTTPHeaders).toBeUndefined();

    const projects = config.projects ?? [];
    const bypassSetup = projects.find(
      (project) => project.name === "vercel-bypass-setup",
    );
    const bypassTeardown = projects.find(
      (project) => project.name === "vercel-bypass-teardown",
    );
    const clerkSetup = projects.find(
      (project) => project.name === "clerk-setup",
    );
    const chromium = projects.find((project) => project.name === "chromium");

    expect(bypassSetup?.retries).toBe(0);
    expect(bypassSetup?.teardown).toBe("vercel-bypass-teardown");
    expect(bypassSetup?.use?.storageState).toBeUndefined();
    expect(bypassTeardown?.use?.storageState).toBeUndefined();
    expect(clerkSetup?.use?.storageState).toBeUndefined();
    expect(chromium?.dependencies).toEqual([
      "clerk-setup",
      "vercel-bypass-setup",
    ]);
    expect(chromium?.use?.storageState).toBe(
      vercelBypassStorageStatePath("https://preview.example.test"),
    );
  });

  it("keeps external consumer state wired when protection is disabled", async () => {
    vi.stubEnv("CI", "true");
    vi.stubEnv("E2E_BASE_URL", "https://unprotected.example.test");
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", undefined);
    vi.resetModules();

    const { default: config } = await import("../playwright.config");
    const projects = config.projects ?? [];
    const chromium = projects.find((project) => project.name === "chromium");

    expect(projects.map((project) => project.name)).toEqual([
      "clerk-setup",
      "vercel-bypass-setup",
      "vercel-bypass-teardown",
      "chromium",
    ]);
    expect(chromium?.use?.storageState).toBe(
      vercelBypassStorageStatePath("https://unprotected.example.test"),
    );
    expect(config.use?.extraHTTPHeaders).toBeUndefined();
  });

  it("does not create Vercel state dependencies in local mode", async () => {
    vi.stubEnv("CI", "true");
    vi.stubEnv("E2E_BASE_URL", undefined);
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", "irrelevant-local-value");
    vi.resetModules();

    const { default: config } = await import("../playwright.config");
    const projects = config.projects ?? [];
    const chromium = projects.find((project) => project.name === "chromium");

    expect(projects.map((project) => project.name)).toEqual([
      "clerk-setup",
      "warmup",
      "chromium",
    ]);
    expect(chromium?.use?.storageState).toBeUndefined();
    expect(config.use?.extraHTTPHeaders).toBeUndefined();
  });
});
