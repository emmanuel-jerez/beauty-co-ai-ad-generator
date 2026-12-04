# Route Modules

## Structure

- Register every route explicitly in `app/routes.ts`; there is no file-system
  routing convention in this repository.
- Keep loaders, actions, headers, and route-level composition in the route
  module. Decompose real work into sibling `*.loader.server.ts`,
  `*.action.server.ts`, and `*.types.ts` files so the route module stays a
  thin shell.
- Move reusable domain logic into `app/lib/` or route-adjacent helpers instead
  of duplicating it across route modules.
- Thinning a route module must not create a new overloaded route-adjacent view.
  Route UI should still be decomposed into focused components and helper
  modules when it contains distinct tables, forms, modals, widgets, or stateful
  interactions.

## The Public Set

`app/routes.ts` is the security boundary: everything inside the
`layout("routes/protected.tsx", …)` block is behind the auth wall, everything
outside it is served to anyone. A route added outside the block fails
`app/routes/public-route-allowlist.test.ts` until it is listed there with the
reason it cannot sit behind the wall.

## Protected Routes

Routes mounted under the protected layout must export a `headers` function
returning `Cache-Control: private, no-store`.

- Omitting `headers` is not acceptable for protected routes.
- Never return `s-maxage`, `public`, or `stale-while-revalidate` from protected
  routes.
- Every loader and action behind the wall authorizes server-side from the
  verified session; nothing the browser supplies is trusted.

## Cron Routes

For Vercel-specific route settings such as `maxDuration`, keep
`export const config = { ... }` as a direct exported object literal in the route
module and mirror the value in Nitro's `vercel.functionRules` in
`vite.config.ts`.

- Do not wrap the config in `as const`.
- Do not reference another constant or compute the config value.
- Route literals remain the inputs to the workload-policy tests, while Nitro's
  function rules are the deployed source. `pnpm vercel:check-cron-config`, part
  of `pnpm build`, reads the final Vercel Build Output and fails unless every
  scheduled path resolves to exactly one function with an explicit positive
  integer duration. `pnpm workflow:check-build-output` also holds the existing
  function budgets to their exact values.
- Cron routes carry a fail-closed bearer guard with a constant-time compare
  (`app/lib/cron/cron-auth.server.ts`) and reject unauthenticated calls before doing
  any work. An unset `CRON_SECRET` denies every request rather than admitting
  them.
- Declare the schedule in `vercel.json` and mirror it in the
  `## Scheduled jobs` table in `docs/AGENTS.md`; `pnpm agent:check` fails when
  the two disagree.

## Related Rules

- Load `rules/react.md` for `.tsx` routes, React components, hooks, or route UI.
- Load `rules/api-routes.md` for API-style route handlers and response shapes.
- Load `rules/db.md` for database-backed route behavior.
