# Styling

## className

- Static class strings are preferred for static styles.
- Use `clsx` for conditional classes, dynamic values, and prop merging.
- Import as `import clsx from "clsx";`.

## Prohibited className Patterns

- Do not use template literals for `className`.
- Do not use string concatenation for `className`.
- Do not call `clsx()` with only static strings; use one static string instead.
