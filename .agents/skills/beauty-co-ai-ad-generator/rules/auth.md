# Authentication And Authorization

Clerk authenticates and holds the access scopes; Neon mirrors identity only
(invariant 13 in `docs/AGENTS.md`). Read that invariant before changing
anything in `app/lib/auth/`.

## The Wall

- Every protected route is registered inside the
  `layout("routes/protected.tsx", …)` block in `app/routes.ts`. A route outside
  that block is public — treat adding one as a deliberate decision, not a
  detail.
- The check runs in the layout's middleware, so it precedes every loader and
  action beneath it. Do not add per-loader authentication as a substitute.
- Loaders and actions read the authorization context with
  `requireAccessAuth(context)`. Never re-derive identity, and never read a
  scope from params, query, body, or headers.
- Denials are thrown, not returned: `redirect` to the sign-in path for an
  unauthenticated request, a 403 `Response` carrying an explanation for an
  authenticated one. A helper that returns `null` on failure invites a caller
  to ignore it.

## No Environment Bypass

- There is no development-mode bypass, in any form, and the reference
  repository's `NODE_ENV === "development"` early return is never ported.
- No module in `app/lib/auth/` or `app/routes/protected.tsx` may read
  `NODE_ENV`, `import.meta.env`, or `VERCEL_ENV`.
  `app/lib/auth/no-auth-bypass.test.ts` enforces this and runs in the gate.
- Development signs in against a real Clerk account holding real scopes, so the
  authorization path that runs in production is the one exercised locally.

## Access Scopes

- The vocabulary is `app/schemas/access.ts` — `admin`, `reviewer`, `creator`,
  the three archetypes in product brief §5. Nothing else defines a scope.
- Scopes come from the session token's `accessScopes` claim, which Clerk fills
  from each person's `public_metadata`. The claim template is documented in
  `app/lib/auth/access-scopes.ts`; a Dashboard that does not send it fails
  closed for everyone.
- `appAccessScopesFromClaims` also reads `metadata.accessScopes`, for instances
  configured to ship metadata wholesale rather than a named claim. Whatever
  fills either location must be `public_metadata`. Never map `unsafe_metadata`
  into a claim: it is writable from the browser through `user.update()`, so
  doing so would turn scope self-grant into a supported path.
- A session carrying no recognized scope is denied. An unrecognized scope is
  dropped, never defaulted — a scope nobody has described must not inherit a
  creator's abilities.
- Gate mutations with `hasAccessScope` / `hasAnyAccessScope`. The permission
  matrix is configurable by design (product brief §27.4), so add a check at the
  action rather than branching on a scope deep inside a helper.
- No table stores a scope. A column named for one is the first step back toward
  a database that can grant access; `app/lib/db/schema.test.ts` fails if one
  appears.

## Identity Synchronization

- Synchronization records _who_, never _what they may do_. Its failure modes
  therefore cost a stale email address, never access.
- Every write goes through `reconcileStoredUser`, a single upsert on `users`.
- Values written to Neon come from the shared schemas in
  `app/schemas/clerk-identity.ts`, which normalize an email address to the
  lowercase, trimmed form `users_email_check` accepts and a blank display name
  to NULL. Do not hand-normalize at a call site.
- A Clerk Backend API read happens only when a write is needed — first sign-in,
  or once past the refresh horizon in `access-scopes.ts`. Do not add a
  per-request Clerk API call.

## Caching

- Every route behind the wall exports `headers` returning
  `Cache-Control: private, no-store`; `app/routes/protected-route-cache.test.ts`
  fails the build otherwise. See `rules/route-modules.md`.

## Configuration

- `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` are read through
  `app/lib/auth/clerk-env.server.ts` and come from Bitwarden or Vercel
  environment variables, never from `.env` or any other repository file
  (`docs/secrets.md`).
- Do not introduce the `VITE_` spelling of the publishable key: the root loader
  passes it to the browser at request time, which keeps the build free of any
  one Clerk instance.
- The Content-Security-Policy's Clerk host is derived from the publishable key.
  Do not hard-code a Clerk domain or widen it to a wildcard.
- `CLERK_KEYLESS_DISABLED=true` stays in the `dev` script. Without it, missing
  keys make the SDK provision a throwaway Clerk application and write its secret
  key into `.clerk/.tmp/keyless.json` in the working tree. Missing keys must fail
  loudly instead.
- Clerk Organizations stay **off** in the Dashboard. Turning them on puts every
  account into a `choose-organization` session task, which Clerk treats as a
  pending (signed-out) session — locking the whole workspace out.
