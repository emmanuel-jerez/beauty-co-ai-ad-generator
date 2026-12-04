import { defineConfig, globalIgnores } from "eslint/config";
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import projectRules from "./eslint-rules/index.js";

const eslintConfig = defineConfig([
  {
    plugins: { js },
    extends: ["js/recommended"],
  },
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    plugins: {
      local: projectRules,
    },
    rules: {
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "never" },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "local/react-hooks-prefix": "error",
      "local/require-clsx": "error",
      "local/require-react-types-prefix": "error",
    },
  },
  {
    files: ["app/**/*.{ts,tsx}"],
    rules: {
      "local/require-standalone-return-type": "error",
      "local/server-only-db-imports": "error",
      "local/vercel-blob-boundary": "error",
    },
  },
  {
    // Effect is a server-only runtime here. It parses configuration, holds
    // credentials as `Redacted`, and will own scoped resources and typed
    // orchestration on the server; none of that belongs in a browser bundle,
    // and a shared module importing it would put it there transitively.
    // Type-only imports stay allowed, because `Redacted` appears in shared
    // `.types.ts` contracts and TypeScript erases those before any bundling.
    //
    // The Vercel Sandbox SDK is here for a sharper reason than bundle size. It
    // discovers its own credential from the environment and can start compute
    // that costs money, so "which modules may reach it" is a security question:
    // it belongs behind the scoped resource wrapper in
    // app/lib/processing/sandbox.server.ts and nowhere a browser bundle or a
    // shared module could pull it in.
    files: ["app/**/*.{ts,tsx}"],
    ignores: ["app/**/*.server.*", "app/**/*.test.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "effect",
              message:
                "Import Effect only from .server modules; a shared or client module would pull its runtime into the browser bundle. Type-only imports are allowed.",
              allowTypeImports: true,
            },
            {
              name: "@vercel/sandbox",
              message:
                "Import the Vercel Sandbox SDK only from .server modules, behind app/lib/processing/sandbox.server.ts, which scopes every sandbox to an Effect Scope. Type-only imports are allowed.",
              allowTypeImports: true,
            },
          ],
          patterns: [
            {
              group: ["effect/*"],
              message:
                "Import Effect only from .server modules; a shared or client module would pull its runtime into the browser bundle. Type-only imports are allowed.",
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
  {
    files: ["eslint-rules/**", "eslint.config.mjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  globalIgnores([
    ".react-router/**",
    ".vercel/**",
    "build/**",
    "coverage/**",
    "test-results/**",
    "playwright-report/**",
  ]),
  eslintConfigPrettier,
]);

export default eslintConfig;
