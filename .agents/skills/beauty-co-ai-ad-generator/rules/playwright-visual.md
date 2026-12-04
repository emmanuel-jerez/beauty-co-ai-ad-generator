# Playwright Visual Verification

Use this rule for frontend work that changes rendered UI, layout, styling,
interaction behavior, or client-side visual feedback.

Playwright is a development and CI tool only: production never runs browser
automation, crawling, or arbitrary-URL inspection (invariant 10 in
`docs/AGENTS.md`).

## When To Use Playwright

After implementing frontend changes, use Playwright to inspect the affected UI
when the change impacts:

- Routes, components, forms, tables, cards, menus, tabs, or modals.
- Tailwind classes, layout, spacing, color, typography, responsive behavior,
  or hover/focus states.
- Client interactions where visual feedback matters.

Do not use Playwright for purely server-side changes, data-only changes,
copy-only changes with no layout risk, or non-rendered tests/helpers unless
the user asks for visual validation.

## Workflow

1. Start or reuse the local dev server with `pnpm dev`; it boots with no
   secrets. Once the Neon database exists (database MR of the Phase 1 plan),
   run routes with database-backed loaders under the BWS-injected dev
   `DATABASE_URL` instead of a dummy fallback or skipping the check.
2. Open the affected route in Playwright.
3. Capture at least one desktop screenshot.
4. Capture a mobile-width screenshot when the UI is responsive or
   layout-sensitive.
5. Verify dark mode as well as light for theme-sensitive surfaces; the theme
   toggle sits in the app header.
6. Interact with changed controls, menus, tabs, filters, or forms.
7. Check for visual regressions: overlap, clipping, unreadable text, broken
   spacing, invisible states, layout shift, console errors, and failed
   network requests.
8. Fix issues found by inspection and repeat until the changed surface looks
   correct.

## Expectations

- Prefer visual inspection over assuming JSX/CSS is correct.
- Treat screenshots as feedback, not as proof by themselves.
- Verify empty, loading, and error states when practical.
- If authentication or missing data blocks inspection, report that clearly
  and run the best available fallback verification.
- Include the Playwright route, viewport, and any limitations in the final
  response.

## Commands

Use project scripts where available: `pnpm test:e2e` runs the scaffolded
suite through `playwright.config.ts` (port preflight, then the warmup
project, then specs as they arrive). Otherwise inspect the repo-local setup
with:

```sh
pnpm exec playwright --help
```
