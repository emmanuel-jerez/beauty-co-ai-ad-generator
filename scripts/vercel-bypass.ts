import { createHash } from "node:crypto";
import { chmod, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { APIRequestContext } from "@playwright/test";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const authDirectory = path.join(repoRoot, "playwright", ".auth");
const verificationPath = "/robots.txt";

interface BootstrapVercelBypassOptions {
  request: APIRequestContext;
  baseURL: string;
  bypassSecret: string;
}

interface PrepareVercelBypassStorageStateOptions {
  request: APIRequestContext;
  baseURL: string;
  bypassSecret: string | undefined;
  statePath: string;
}

function deploymentOrigin(baseURL: string): string {
  return new URL(baseURL).origin;
}

/**
 * A deterministic private path shared by the setup, consumers, and teardown.
 * The origin hash prevents concurrent runs against different deployments from
 * sharing state without putting the preview hostname into the filename.
 */
export function vercelBypassStorageStatePath(baseURL: string): string {
  const fingerprint = createHash("sha256")
    .update(deploymentOrigin(baseURL))
    .digest("hex")
    .slice(0, 16);
  return path.join(authDirectory, `vercel-bypass-${fingerprint}.json`);
}

/**
 * Exchanges the raw project-wide secret only at the exact deployment origin.
 * Redirects are deliberately not followed because Playwright forwards custom
 * request headers across them. A second request carries no raw header and must
 * prove that the 3xx response populated the cookie jar and reached this app.
 */
export async function bootstrapVercelBypass({
  request,
  baseURL,
  bypassSecret,
}: BootstrapVercelBypassOptions): Promise<void> {
  const origin = deploymentOrigin(baseURL);
  const bootstrapResponse = await request.get(origin, {
    headers: {
      "x-vercel-protection-bypass": bypassSecret,
      "x-vercel-set-bypass-cookie": "true",
    },
    maxRedirects: 0,
  });
  await bootstrapResponse.dispose();

  const verificationResponse = await request.get(
    new URL(verificationPath, origin).href,
    { maxRedirects: 0 },
  );
  try {
    const status = verificationResponse.status();
    const frameOptions = verificationResponse.headers()["x-frame-options"];
    if (status !== 200 || frameOptions !== "DENY") {
      throw new Error(
        `Vercel bypass bootstrap did not reach the application at ${origin}: expected status 200 with x-frame-options DENY, received status ${status} with x-frame-options ${frameOptions ?? "missing"}.`,
      );
    }
  } finally {
    await verificationResponse.dispose();
  }
}

/** Writes an empty or bootstrapped state file with private local permissions. */
export async function prepareVercelBypassStorageState({
  request,
  baseURL,
  bypassSecret,
  statePath,
}: PrepareVercelBypassStorageStateOptions): Promise<void> {
  const stateDirectory = path.dirname(statePath);
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  await chmod(stateDirectory, 0o700);

  if (bypassSecret !== undefined && bypassSecret !== "") {
    await bootstrapVercelBypass({ request, baseURL, bypassSecret });
  }

  await request.storageState({ path: statePath });
  await chmod(statePath, 0o600);
}

/** Removes the derived deployment credential after external smoke consumers. */
export async function removeVercelBypassStorageState(
  statePath: string,
): Promise<void> {
  await rm(statePath, { force: true });
}
