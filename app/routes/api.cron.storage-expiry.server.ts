import type * as Redacted from "effect/Redacted";

import { authorizeCronRequest } from "~/lib/cron/cron-auth.server";
import { logFailure } from "~/lib/observability/failure-log.server";
import type { UploadExpirationSummary } from "~/lib/storage/storage.types";

import type { StorageExpiryCronResponse } from "./api.cron.storage-expiry.types";

const ROUTE_NAME = "storage-expiry";

export interface StorageExpiryCronDeps {
  readonly secret: Redacted.Redacted<string> | undefined;
  readonly sweep: () => Promise<UploadExpirationSummary>;
}

export async function handleStorageExpiryCron(
  request: Request,
  deps: StorageExpiryCronDeps,
): Promise<Response> {
  const authorization = authorizeCronRequest({
    authorizationHeader: request.headers.get("authorization"),
    secret: deps.secret,
  });

  if (authorization.kind === "unconfigured") {
    console.warn(
      `[cron/${ROUTE_NAME}] CRON_SECRET is not set; refusing to run`,
    );
    return jsonResponse(
      { success: false, error: "CRON_SECRET is not configured" },
      401,
    );
  }
  if (authorization.kind === "unauthorized") {
    return jsonResponse({ success: false, error: "unauthorized" }, 401);
  }

  try {
    return jsonResponse({ success: true, data: await deps.sweep() }, 200);
  } catch (error: unknown) {
    logFailure({ scope: `cron/${ROUTE_NAME}`, summary: "failed", error });
    return jsonResponse(
      { success: false, error: "storage expiry sweep failed" },
      500,
    );
  }
}

function jsonResponse(
  body: StorageExpiryCronResponse,
  status: number,
): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
