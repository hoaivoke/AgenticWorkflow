# UI guidelines

- Use the components in `web/src/ui` before writing new ones. They already handle focus, disabled and loading states.
- Every interactive element is a real `<button>`, `<a>` or form control. Never put click handlers on a `<div>`.
- Icon-only controls need an accessible name, either `aria-label` or visually hidden text.
- Focus must always be visible. Use the shared `focus-ring` class; do not remove outlines.
- Dialogs trap focus, close on Escape and return focus to the control that opened them.
- Check layouts at 1440px and 390px wide. Nothing may scroll horizontally.
- Text contrast is at least 4.5:1, and 3:1 for large text and icons.
- Motion respects `prefers-reduced-motion`.
