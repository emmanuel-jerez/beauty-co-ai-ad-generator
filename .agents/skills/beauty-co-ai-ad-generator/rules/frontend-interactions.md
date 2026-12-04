# Frontend Interactions

## Shared Components First

- Before building a new interactive control, check `app/components/` for a
  shared component that already owns the interaction, and extend it rather
  than forking it or building a bespoke sibling.

## Pointer Indicator

- Interactive elements use `cursor: pointer`.
- Apply `cursor-pointer` to buttons, links, toggles, tabs, clickable cards,
  icon buttons, dropdowns, and other action triggers that do not already inherit
  the desired cursor.

## Press Timing

- Prefer `onMouseDown` or `onPointerDown` for interactions where immediate
  response improves perceived speed.
- Do not use pointer/mouse-down when early firing disrupts the intended nature
  of the control: focus, drag, cancel, text selection, form submission, menu
  dismissal, or native browser behavior.
- Form submissions use `onSubmit` on the form.
- Standard navigation links use default link behavior.

Accessibility and keyboard shortcut parity are not project priorities unless a
task explicitly asks for them.
