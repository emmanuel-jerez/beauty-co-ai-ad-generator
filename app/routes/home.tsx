import type { Route } from "./+types/home";
import {
  HomeAttention,
  HomeHeader,
  LibraryShortcut,
  RecentWorkflows,
  StartCreative,
} from "./home.components";
import { loadHomePage } from "./home.loader.server";
import type { HomeLoaderData } from "./home.types";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";

export function meta(_: Route.MetaArgs): Array<{ title: string }> {
  return [{ title: "Beauty Co. Creative Workspace" }];
}

// This is an internal tool: nothing it serves may be cached by a shared
// cache. Every route under the protected layout carries this, and
// app/routes/protected-route-cache.test.ts fails the build when one does not.
export function headers({
  loaderHeaders,
}: Route.HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

/**
 * Reads the authorization context the protected layout's middleware
 * established. Nothing here re-derives who the visitor is, and nothing reads
 * scopes from the request: the name comes from the `users` row Clerk
 * synchronization wrote, and the scopes from the verified session — which is
 * what makes this page evidence that both halves ran rather than a claim that
 * they did.
 */
export function loader({ context }: Route.LoaderArgs): Promise<HomeLoaderData> {
  return loadHomePage(getDatabase(), requireAccessAuth(context));
}

export default function Home({ loaderData }: Route.ComponentProps) {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-6 py-12">
      <HomeHeader access={loaderData} />
      <HomeAttention dashboard={loaderData.dashboard} />
      <RecentWorkflows dashboard={loaderData.dashboard} />
      <StartCreative isVisible={loaderData.dashboard.canCreate} />
      <LibraryShortcut />
    </main>
  );
}
