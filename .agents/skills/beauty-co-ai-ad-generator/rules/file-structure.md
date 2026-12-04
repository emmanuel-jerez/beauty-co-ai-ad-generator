# File Structure

## Extensions

- Client-only code uses `.client.ts` or `.client.tsx`.
- Server-only code uses `.server.ts`.
- Shared utilities live under `lib/` organized by domain.

## Components

Create a component directory when the component has prop interfaces, is complex,
or may grow sub-components/hooks:

```text
ComponentName/
  ComponentName.types.ts
  ComponentName.tsx
```

Simple flat components without prop interfaces may remain as a single file.

Hooks for a component go under `hooks/`; sub-components go under `components/`.

## Decomposition

- Organize by ownership, not by where code happened to be extracted from.
- Do not create giant catch-all modules named after a page, route, view,
  helpers, or utils when the code contains separable concerns.
- Prefer small sibling modules for independently changing concerns such as
  table rendering, form composition, row editing, custom inputs, state
  synchronization, mapping helpers, and formatting helpers.
- If a file needs many local component functions plus many non-render helpers,
  split it before finishing the change unless the user explicitly asked for a
  temporary move-only refactor.

## Routes And Lib Modules

- Route-specific types live beside the route as `*.types.ts`.
- Lib domain directories include a singular domain types file such as
  `library.types.ts` or `db.types.ts`.
- Use `types/` subdirectories only when multiple type files are needed.
