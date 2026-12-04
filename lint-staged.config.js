/** @type {import('lint-staged').Configuration} */
export default {
  "*.{js,jsx,ts,tsx,mjs}": (files) => {
    const quoted = files.map((f) => JSON.stringify(f)).join(" ");
    return [`eslint --fix ${quoted}`, `prettier --write ${quoted}`];
  },
  "*.{json,md,yaml,yml,css}": "prettier --write",
  // `pnpm typecheck` rather than bare tsc: route modules import their
  // generated `./+types/*` modules, which only exist after
  // `react-router typegen` has run (fresh worktrees start without them).
  "*.{ts,tsx}": () => "pnpm typecheck",
};
