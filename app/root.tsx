import { ClerkProvider, UserButton, useAuth } from "@clerk/react-router";
import { clerkMiddleware, rootAuthLoader } from "@clerk/react-router/server";
import React from "react";
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useNavigation,
} from "react-router";

import type { Route } from "./+types/root";
import { ThemeToggle } from "~/components/ThemeToggle/ThemeToggle";
import { WorkspaceNavigation } from "~/components/WorkspaceNavigation/WorkspaceNavigation";
import { getClerkFrontendApiHost } from "~/lib/auth/clerk-env.server";
import { SIGN_IN_PATH } from "~/lib/auth/access-scopes";
import { captureClientException } from "~/lib/observability/sentry";
import { applySecurityHeaders } from "~/lib/routing/security-headers.server";
import "./app.css";

const MAIN_CONTENT_ID = "main-content";

// Runs before hydration so the first paint already has the right theme. It
// cannot import from the bundle, so the valid theme literals are repeated
// here in plain JavaScript — keep them in sync with `app/schemas/theme.ts`.
const DARK_MODE_SCRIPT = `
(function(){
  var theme = 'system';
  try {
    var stored = localStorage.getItem('theme-preference');
    theme = (stored === 'light' || stored === 'dark' || stored === 'system') ? stored : 'system';
  } catch (error) {
    theme = 'system';
  }
  var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  var isDark = theme === 'dark' || (theme === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', isDark);
})();
`;

// The policy itself lives (and is tested) in
// app/lib/routing/security-headers.server.ts. The Clerk instance host it has to
// allow is derived from the publishable key rather than hard-coded, so a
// development and a production Clerk instance both work without an edit here.
const securityHeadersMiddleware: Route.MiddlewareFunction = async (
  _args,
  next,
) => {
  return applySecurityHeaders(await next(), getClerkFrontendApiHost());
};

// Order matters: the header middleware wraps everything after it, so Clerk's
// responses — including the redirects it issues during a sign-in handshake —
// carry the policy too. `clerkMiddleware()` itself protects nothing; it only
// makes the verified session available. The wall is
// app/routes/protected.tsx.
export const middleware: Route.MiddlewareFunction[] = [
  securityHeadersMiddleware,
  clerkMiddleware(),
];

// Hydrates Clerk's state server-side so <ClerkProvider> is never "loading" on
// first paint, which is what keeps a signed-in header from flickering through
// a signed-out frame.
export function loader(
  args: Route.LoaderArgs,
): ReturnType<typeof rootAuthLoader> {
  return rootAuthLoader(args);
}

export function links(): ReturnType<Route.LinksFunction> {
  return [];
}

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow, noarchive, nosnippet" />
        <script dangerouslySetInnerHTML={{ __html: DARK_MODE_SCRIPT }} />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

function AppHeader() {
  const { isSignedIn } = useAuth();

  return (
    <header className="border-b border-border bg-background">
      <div className="flex min-h-16 items-center gap-4 px-6 py-3">
        <span className="shrink-0 text-sm font-semibold tracking-tight">
          Beauty Co. Creative Workspace
        </span>
        <WorkspaceNavigation isVisible={isSignedIn === true} />
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <ThemeToggle isVisible={isSignedIn === true} />
          <AccountControls isVisible={isSignedIn === true} />
        </div>
      </div>
    </header>
  );
}

function SkipToMainContent(): React.ReactElement {
  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    const mainContent: HTMLElement | null =
      document.getElementById(MAIN_CONTENT_ID);
    if (mainContent === null) return;

    event.preventDefault();
    mainContent.focus();
  };

  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      onClick={handleClick}
      className="sr-only z-[60] cursor-pointer rounded-md bg-background px-3 py-2 text-sm font-semibold text-foreground shadow-lg outline-none focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-background"
    >
      Skip to main content
    </a>
  );
}

function RouteContent(): React.ReactElement {
  return (
    <div id={MAIN_CONTENT_ID} tabIndex={-1} className="outline-none">
      <Outlet />
    </div>
  );
}

interface AccountControlsProps {
  isVisible: boolean;
}

// Clerk's own account menu: profile management and sign-out. There is no
// organization switcher because this workspace has no organizations at all —
// authorization is a scope list on the person (invariant 13). Where
// sign-out lands is set on the provider below, not here — `UserButton`'s
// `signInUrl` applies to multi-session "add another account" only, which this
// app does not use.
function AccountControls({ isVisible }: AccountControlsProps) {
  if (!isVisible) return null;

  return <UserButton />;
}

function GlobalNavigationProgress() {
  const navigation = useNavigation();
  const isNavigating = navigation.state === "loading";

  if (!isNavigating) return null;

  return (
    <div
      aria-label="Loading"
      aria-live="polite"
      className="fixed inset-x-0 top-0 z-50 h-1 bg-primary/20"
      role="status"
    >
      <div className="h-full w-1/3 animate-pulse bg-primary shadow-sm" />
    </div>
  );
}

export default function App({ loaderData }: Route.ComponentProps) {
  return (
    // Signing out lands on the sign-in page rather than on `/`, which the wall
    // would only bounce back here anyway.
    <ClerkProvider loaderData={loaderData} afterSignOutUrl={SIGN_IN_PATH}>
      <SkipToMainContent />
      <GlobalNavigationProgress />
      <AppHeader />
      <RouteContent />
    </ClerkProvider>
  );
}

interface ErrorStackTraceProps {
  isVisible: boolean;
  stack: string | undefined;
}

function ErrorStackTrace({ isVisible, stack }: ErrorStackTraceProps) {
  if (!isVisible || stack === undefined) return null;
  return (
    <pre className="w-full p-4 overflow-x-auto">
      <code>{stack}</code>
    </pre>
  );
}

/**
 * A thrown `Response`'s body, when it is a message worth showing. Anything else
 * — an object payload, an empty body — is left to the status text rather than
 * rendered as `[object Object]`.
 */
function errorResponseDetails(data: unknown): string | undefined {
  if (typeof data !== "string") return undefined;
  const trimmed: string = data.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = "Oops!";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "404" : "Error";
    details =
      error.status === 404
        ? "The requested page could not be found."
        : // The body a thrown Response carried, when it carried one. The auth
          // wall explains a denial there — an account nobody has granted a
          // scope, a grant made only of scopes this version does not know —
          // and that sentence is the only thing that makes a 403 actionable
          // for the person reading it. Falls back to the status text, which is
          // all a bare `throw new Response(null, …)` leaves behind.
          (errorResponseDetails(error.data) ?? (error.statusText || details));
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  if (error && error instanceof Error) {
    captureClientException(error);
  }

  return (
    <main className="pt-16 p-4 container mx-auto">
      <h1>{message}</h1>
      <p>{details}</p>
      <ErrorStackTrace isVisible={stack !== undefined} stack={stack} />
    </main>
  );
}
