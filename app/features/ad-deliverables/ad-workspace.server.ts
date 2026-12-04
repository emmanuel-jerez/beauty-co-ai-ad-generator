import { eq } from "drizzle-orm";
import type { RouterContextProvider } from "react-router";

import type { AssetUploadPolicy } from "~/components/AssetUploader/AssetUploader.types";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase, type Database } from "~/lib/db/client.server";
import { generationPolicies } from "~/lib/db/schema";
import {
  loadGenerationWorkspace,
  type GenerationWorkspaceData,
} from "~/lib/generation/workspace.server";
import { getStoragePolicy } from "~/lib/storage/storage-policy.server";

import type { AdDeliverableKind } from "./ad-deliverables.types";
import { adQuantityCeiling } from "./ad-quantity";

export interface AdWorkspaceData extends GenerationWorkspaceData {
  readonly kind: AdDeliverableKind;
  /** The active policy's item ceiling the quantity field is bounded by. */
  readonly quantityCeiling: number;
}

export interface AdWorkspacePageData extends AdWorkspaceData {
  readonly upload: AssetUploadPolicy;
}

/**
 * The shared workspace read narrowed to one ad deliverable: this kind's recent
 * runs only, plus the quantity ceiling the single active generation policy
 * currently allows, so the form can bound the field the commit boundary will
 * refuse beyond. Authorization is the shared read's (creator scope).
 */
export async function loadAdWorkspace(
  db: Database,
  auth: AccessAuthContext,
  kind: AdDeliverableKind,
): Promise<AdWorkspaceData> {
  const [workspace, policyRows] = await Promise.all([
    loadGenerationWorkspace(db, auth),
    db
      .select({ config: generationPolicies.config })
      .from(generationPolicies)
      .where(eq(generationPolicies.status, "active"))
      .limit(2),
  ]);
  return {
    ...workspace,
    kind,
    recentWorkflows: workspace.recentWorkflows.filter(
      (workflow) => workflow.deliverableKind === kind,
    ),
    quantityCeiling: adQuantityCeiling(policyRows.map((row) => row.config)),
  };
}

/** The complete loader data behind one ad deliverable's request page. */
export async function loadAdWorkspacePage(input: {
  readonly context: Readonly<RouterContextProvider>;
  readonly kind: AdDeliverableKind;
}): Promise<AdWorkspacePageData> {
  const auth = requireAccessAuth(input.context);
  const workspace = await loadAdWorkspace(getDatabase(), auth, input.kind);
  const policy = getStoragePolicy();
  return {
    ...workspace,
    upload: {
      allowedContentTypes: policy.allowedContentTypes,
      maximumSizeInBytes: policy.maximumUploadSizeInBytes,
    },
  };
}
