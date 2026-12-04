import { test as teardown } from "@playwright/test";

import {
  removeVercelBypassStorageState,
  vercelBypassStorageStatePath,
} from "../../scripts/vercel-bypass";

teardown.describe.configure({ mode: "serial" });

teardown("remove Vercel deployment-protection state", async () => {
  const baseURL = process.env["E2E_BASE_URL"];
  if (baseURL === undefined || baseURL === "") return;

  await removeVercelBypassStorageState(vercelBypassStorageStatePath(baseURL));
});
