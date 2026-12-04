// The response-header security policy for every route, applied by the root
// middleware in app/root.tsx. The Vercel entries exist for the
// preview-deployment toolbar (vercel.live and its Pusher websocket); the
// Sentry entry assumes a US-region org.
//
// Two entries exist for the private Blob store, and both are load-bearing for
// browser uploads and previews rather than conveniences. A presigned upload is
// a request the browser makes to the Blob API at `https://vercel.com/api/blob`,
// so `connect-src` has to name that origin or the upload is blocked before it
// starts. A signed preview is fetched from
// `https://<store>.private.blob.vercel-storage.com`, so `img-src` has to name
// that host. The store id is deliberately not substituted in: it is storage
// configuration, and reading it here would make every response in the
// application depend on the storage variables being present. The wildcard is
// one host pattern inside a namespace Vercel owns, and what actually protects
// the objects is that each URL is short-lived and authorizes exactly one
// pathname (invariant 7).
//
// Clerk's Frontend API host is not hard-coded, because it differs per instance:
// `<slug>.clerk.accounts.dev` for a development instance and `clerk.<domain>`
// for production. The root middleware derives it from the publishable key
// (app/lib/auth/clerk-frontend-api.ts) and passes it in, so the policy names
// the one host this deployment actually talks to and moving to a production
// Clerk instance cannot leave behind a policy that blocks sign-in.

/**
 * Builds the policy for one Clerk host. `undefined` yields a policy with no
 * Clerk origin at all — correct rather than convenient: a deployment whose
 * publishable key cannot be read has no Clerk instance to allow, and silently
 * substituting a wildcard would trade a broken sign-in page for a permanently
 * loosened policy.
 */
export function buildSecurityHeaders(
  clerkFrontendApiHost: string | undefined,
): Record<string, string> {
  // Clerk serves its browser bundle from, and the browser calls, the Frontend
  // API host. `challenges.cloudflare.com` is Clerk's bot-protection widget,
  // which appears on sign-in when the Clerk instance has it enabled — allowed
  // unconditionally, because a policy that only works while a Dashboard toggle
  // stays off is a trap for whoever flips it. Avatars come from img.clerk.com,
  // which is the same host for every instance.
  const clerkOrigin: string =
    clerkFrontendApiHost === undefined
      ? ""
      : ` https://${clerkFrontendApiHost}`;

  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${clerkOrigin} https://challenges.cloudflare.com https://vercel.live`,
      `connect-src 'self'${clerkOrigin} https://clerk-telemetry.com https://*.ingest.us.sentry.io https://vercel.com https://vercel.live wss://ws-us3.pusher.com`,
      "img-src 'self' data: https://img.clerk.com https://*.private.blob.vercel-storage.com https://vercel.live https://vercel.com",
      "worker-src 'self' blob:",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' https://vercel.live https://assets.vercel.com",
      "frame-src 'self' https://challenges.cloudflare.com https://vercel.live",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ].join("; "),
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
  };
}

export function applySecurityHeaders(
  response: Response,
  clerkFrontendApiHost: string | undefined,
): Response {
  for (const [header, value] of Object.entries(
    buildSecurityHeaders(clerkFrontendApiHost),
  )) {
    response.headers.set(header, value);
  }
  return response;
}
