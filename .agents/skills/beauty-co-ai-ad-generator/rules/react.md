# React

## Imports And Namespaces

- Import React as the default import in React files: `import React from "react";`
- Use `React.` prefixes for hooks: `React.useState`, `React.useEffect`,
  `React.useMemo`, `React.useCallback`, `React.useRef`.
- Use `React.` prefixes for React types: `React.ReactNode`,
  `React.ReactElement`, `React.MouseEvent`, `React.Dispatch`, and related
  aliases.

## Components And Hooks

- Prefer `function` declarations for React components and custom hooks.
- Top-level handlers inside component bodies may use arrow function assignments.
- Nested helper functions inside handlers/effects should use `function`.
- Prefer inferred effect callback return types.

## Component Extraction

- Any JSX block that can be a component must be extracted.
- Headers, footers, sections, list items, conditional branches, and calculations
  for JSX should live in focused component functions.
- Components handle their own visibility. Pass `isVisible` and return `null`
  instead of rendering `{condition && <Component />}` in the parent.
- Branch components receive only the props needed for that branch.
- Use React Context when many components need the same toggle/state prop.
- Page-level components should compose focused children instead of collecting
  every extracted section, form, modal, interaction helper, and pure mapper in
  one file.
- Extract stateful widgets, form sections, tables, modals, custom inputs, and
  repeated row/card renderers into their own component directories once they
  have independent state, helpers, or meaningful JSX.
- Keep interaction-specific helpers with the component that owns the
  interaction. For example, combobox filtering and option id helpers belong
  beside the combobox, not in the page view.

## Directory Shape

- Component directories contain `ComponentName.tsx` and
  `ComponentName.types.ts`.
- If a component has hooks, place them under `hooks/`.
- If a component has sub-components, place them under `components/`.
- Do not create empty `hooks/` or `components/` directories.
