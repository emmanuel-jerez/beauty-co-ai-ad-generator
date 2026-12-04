import {
  type RouteConfig,
  index,
  layout,
  route,
} from "@react-router/dev/routes";

// Every route is registered here explicitly; there is no file-system routing
// convention in this repository.
//
// The shape of this file is the security boundary: everything inside the
// `layout("routes/protected.tsx", …)` block is behind the auth wall its
// middleware establishes, and everything outside it is public. Adding a route
// outside that block is a decision to make it public, so make it deliberately.
// `app/routes/protected-route-cache.test.ts` reads this file to find the
// protected set and fails the build when one of them can be cached by a shared
// cache, and `app/routes/public-route-allowlist.test.ts` reads it to fail the
// build when a route appears outside the block without a recorded reason.
export default [
  route("robots.txt", "routes/robots[.]txt.ts"),
  // Splat: Clerk's sign-in flow navigates to sub-paths of its own
  // (verification, invitation acceptance, session tasks).
  route("sign-in/*", "routes/sign-in.tsx"),
  // Public because Vercel's scheduler is not a Clerk session and never will
  // be. Its door is a bearer secret checked inside the route, not the wall
  // below — see the route module.
  route("api/cron/outbox-dispatch", "routes/api.cron.outbox-dispatch.ts"),
  route("api/cron/image-enrichment", "routes/api.cron.image-enrichment.ts"),
  route(
    "api/cron/retrieval-projection",
    "routes/api.cron.retrieval-projection.ts",
  ),
  route("api/cron/storage-expiry", "routes/api.cron.storage-expiry.ts"),
  // Public for the same scheduler-only reason as the other cron routes. It
  // claims only generation launch events and fails closed on CRON_SECRET.
  route("api/cron/generation-launch", "routes/api.cron.generation-launch.ts"),
  // Public because Vercel Blob's upload-completed callback has no Clerk
  // session. The same action independently requires Clerk before it issues a
  // grant; callbacks are verified with Vercel's Ed25519 signature.
  route("api/storage/uploads/handle", "routes/api.storage.uploads.handle.ts"),
  layout("routes/protected.tsx", [
    index("routes/home.tsx"),
    route("library", "routes/library.tsx"),
    route("generation", "routes/generation.tsx"),
    route("generation/:workflowId", "routes/generation-workflow.tsx"),
    route("generation/configuration", "routes/generation-configuration.tsx"),
    // The four standalone deliverables and the cross-deliverable Workflow
    // Center. Each request page owns a `:workflowId` run page beneath it, and
    // app/features/workflows/workflow-deliverables.test.ts holds these paths
    // equal to the deep links the Workflow Center and the shell navigation
    // emit.
    route("workflows", "routes/workflows.tsx"),
    route("advertorial", "routes/advertorial.tsx"),
    route("advertorial/:workflowId", "routes/advertorial-workflow.tsx"),
    route("creator-brief", "routes/creator-brief.tsx"),
    route("creator-brief/:workflowId", "routes/creator-brief-workflow.tsx"),
    route("tof-ad", "routes/tof-ad.tsx"),
    route("tof-ad/:workflowId", "routes/tof-ad-workflow.tsx"),
    route("bof-ad", "routes/bof-ad.tsx"),
    route("bof-ad/:workflowId", "routes/bof-ad-workflow.tsx"),
    route(
      "api/storage/uploads/prepare",
      "routes/api.storage.uploads.prepare.ts",
    ),
  ]),
] satisfies RouteConfig;
