import { SignIn } from "@clerk/react-router";

import type { Route } from "./+types/sign-in";

/**
 * The one public page in the application.
 *
 * There is no sign-up route, and that is not an omission: the Clerk instance
 * runs in invite-only access mode, so the only way to an account is an
 * invitation an administrator sent. Clerk's own component hides its sign-up
 * prompt in that mode, and a `/sign-up` route here would offer a door that
 * Clerk would refuse to open.
 */
export function meta(_: Route.MetaArgs): Array<{ title: string }> {
  return [{ title: "Sign in · Beauty Co. Creative Workspace" }];
}

// Public, but still nothing a shared cache should keep: the page Clerk renders
// depends on the visitor's session state and on a Clerk handshake.
export function headers(_: Route.HeadersArgs): Record<string, string> {
  return { "Cache-Control": "private, no-store" };
}

export default function SignInPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col items-center gap-6 px-6 py-16">
      {/* Path routing, so Clerk's multi-step flows (a verification code, an
          invitation link, a session task) get real URLs under /sign-in rather
          than being held in component state. That is what the splat in
          app/routes.ts is for. */}
      <SignIn path="/sign-in" routing="path" />
    </main>
  );
}
