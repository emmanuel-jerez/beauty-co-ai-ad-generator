import React from "react";
import { useRevalidator } from "react-router";

import type { Route } from "./+types/library";
import { AssetIngestionList } from "~/components/AssetIngestionList/AssetIngestionList";
import { AssetUploader } from "~/components/AssetUploader/AssetUploader";
import { ApprovedReferenceList } from "~/components/ApprovedReferenceList/ApprovedReferenceList";
import { LibraryReviewQueue } from "~/components/LibraryReviewQueue/LibraryReviewQueue";
import { createAssetLibraryDao } from "~/lib/assets/asset-library.server";
import { createAssetGovernanceDao } from "~/lib/assets/asset-governance.server";
import { createAssetReviewDao } from "~/lib/assets/asset-review.server";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";
import { getStoragePolicy } from "~/lib/storage/storage-policy.server";
import { createImageRepresentationDao } from "~/lib/openai/image-representation.server";

import { loadLibraryPage, requestBlobGateway } from "./library.loader.server";
import { handleLibraryAction } from "./library.action.server";
import type { LibraryLoaderData } from "./library.types";

export function meta(_: Route.MetaArgs): Array<{ title: string }> {
  return [{ title: "Reference library · Beauty Co. Creative Workspace" }];
}

// This page names files an employee uploaded and carries short-lived signed
// preview URLs. Nothing about it may be held by a shared cache, and
// app/routes/protected-route-cache.test.ts fails the build if this export goes
// missing.
export function headers({
  loaderHeaders,
}: Route.HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export function loader({
  context,
}: Route.LoaderArgs): Promise<LibraryLoaderData> {
  return loadLibraryPage({
    // The wall's context, never anything the browser sent: the listing is
    // scoped to this person by Neon's UUID for them (invariant 6).
    auth: requireAccessAuth(context),
    dao: createAssetLibraryDao(getDatabase()),
    policy: getStoragePolicy(),
    blob: requestBlobGateway(),
    now: new Date(),
  });
}

export function action({
  request,
  context,
}: Route.ActionArgs): Promise<Response> {
  const database = getDatabase();
  return handleLibraryAction(request, {
    auth: requireAccessAuth(context),
    governance: createAssetGovernanceDao(database),
    review: createAssetReviewDao(database),
    representations: createImageRepresentationDao(database),
    now: new Date(),
  });
}

export default function Library({ loaderData }: Route.ComponentProps) {
  const { revalidate } = useRevalidator();
  const handleUploadSettled = React.useCallback((): void => {
    // The transfer finishing is not the asset changing state — Vercel's signed
    // callback is what commits `uploading → quarantined`. Asking the server
    // straight away is how the new row shows up at all; the list's own polling
    // is what catches the transition a moment later.
    void revalidate();
  }, [revalidate]);

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 py-12">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">
          Reference library
        </h1>
        <p className="text-muted-foreground">
          Upload brand, product, and competitive reference files. Each one is
          validated in isolation before anyone can use it, and only approved
          references become permanent reference material.
        </p>
      </div>
      <ApprovedReferenceList
        references={loaderData.approvedReferences}
        canGovern={loaderData.review.canReview}
      />
      <LibraryReviewQueue
        candidates={loaderData.review.candidates}
        isVisible={loaderData.review.canReview}
      />
      <AssetUploader
        policy={loaderData.upload}
        onUploadSettled={handleUploadSettled}
      />
      <AssetIngestionList assets={loaderData.assets} />
    </main>
  );
}
