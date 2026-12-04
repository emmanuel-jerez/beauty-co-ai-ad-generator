import { test as setup } from "@playwright/test";

import {
  prepareVercelBypassStorageState,
  vercelBypassStorageStatePath,
} from "../../scripts/vercel-bypass";

setup.describe.configure({ mode: "serial" });

setup("prepare Vercel deployment-protection state", async ({ request }) => {
  const baseURL = process.env["E2E_BASE_URL"];
  if (baseURL === undefined || baseURL === "") {
    throw new Error(
      "vercel-bypass-setup runs only in external mode and requires E2E_BASE_URL.",
    );
  }

  await prepareVercelBypassStorageState({
    request,
    baseURL,
    bypassSecret: process.env["VERCEL_AUTOMATION_BYPASS_SECRET"],
    statePath: vercelBypassStorageStatePath(baseURL),
  });
});
