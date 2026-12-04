import { Outlet } from "react-router";

import type { Route } from "./+types/protected";
import {
  accessAuthContext,
  requireAccess,
} from "~/lib/auth/access-scopes.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";

/**
 * The auth wall. Every route registered under this layout in `app/routes.ts` is
 * behind it, and nothing else in the application is.
 *
 * The check runs in middleware rather than in a loader for one reason that
 * matters: middleware runs before every loader and action beneath it, including
 * ones added later by someone who never reads this file. A route that forgets to
 * authenticate cannot exist under here.
 *
 * The context it establishes carries the scopes the Clerk session granted and
 * Neon's UUID for the person holding them — never anything the browser sent.
 */
const requireAccessScopes: Route.MiddlewareFunction = async (args, next) => {
  const auth = await requireAccess(args);
  args.context.set(accessAuthContext, auth);
  return next();
};

export const middleware: Route.MiddlewareFunction[] = [requireAccessScopes];

/**
 * React Router uses the *leaf* route's `headers`, so this export does not cover
 * the routes beneath it — each one carries its own `private, no-store`, and
 * `app/routes/protected-route-cache.test.ts` fails the build when one does not.
 * It is here for the layout's own responses.
 */
export function headers({
  loaderHeaders,
}: Route.HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export default function ProtectedLayout() {
  return <Outlet />;
}
