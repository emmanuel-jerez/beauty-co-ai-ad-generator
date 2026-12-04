# TypeScript

## Package Manager

- Use `pnpm` for package management and project scripts.
- Do not run or recommend `npm`, `npx`, `yarn`, or `bun` in this repository.
- Translate third-party `npm`/`npx` examples to `pnpm` equivalents before
  running them here.

## Type Safety

- Do not use `any`; use `unknown` with narrowing, Zod, imported library types,
  or explicit domain types.
- Do not use non-null assertions (`!`); use explicit null/undefined checks.
- Do not use casual type assertions in app-owned code.
- Third-party tools/APIs are exempt from local type-guard wrapping when their
  types can be imported safely and efficiently.
- For untyped or unsafe external data, use runtime validation or type guards.
- All standalone functions require explicit return types. React components and
  React effect callbacks may rely on contextual typing.
- Use `catch (error: unknown)` and narrow before reading error properties.

## Function Style

- Prefer `function` declarations for standalone functions and custom hooks.
- Use arrow functions for callbacks and function values passed to other APIs.
- Arrow function assignments are acceptable when preventing hoisting is useful.

## Module Cohesion

- A refactor is not complete if it only moves an oversized responsibility
  bucket to a new file. Split code by cohesive ownership boundaries.
- Files should have a clear reason to change. Avoid mixing orchestration,
  rendering, stateful interaction, pure transformations, data access,
  validation, and domain policy in one module when those concerns can stand on
  their own.
- Keep tiny helpers local only when they are private to a small component or
  function. When a helper cluster represents its own behavior, give it a named
  module beside the owner.
- Prefer explicit, named modules over large files with dozens of local
  functions. Moving code into a `View`, `Helpers`, or `Utils` file is not a
  substitute for real decomposition.

## Zod

- Shared schemas live under `app/schemas/` and are the single source of truth
  for client, server, form, webhook, and structured-output validation.
- Zod schemas may use inferred variable types.
- Values returned by `schema.parse()` and `schema.safeParse()` may use Zod
  inference.
- `z.infer<typeof schema>` counts as explicit typing.

## FormData And Unknown Values

- Validate form submissions through the shared Zod schemas under
  `app/schemas/` rather than hand-rolled per-field readers.
- Where a raw value must be narrowed, use guards such as
  `typeof value === "string"` or `value instanceof File`.
- Do not assert `formData.get(...) as string` in app-owned code.

## Indexed Access

With `noUncheckedIndexedAccess`, array/object access may return `undefined`.
Check explicitly or provide a default before reading properties.
