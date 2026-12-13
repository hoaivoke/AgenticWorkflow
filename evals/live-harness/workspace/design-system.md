# Design system

## Tokens

- Colors come from CSS variables: `--bg`, `--fg`, `--muted`, `--accent`, `--danger`. Never hard-code hex values.
- Spacing uses a 4px scale: `--space-1` (4px) to `--space-8` (32px).
- Radii: `--radius-sm` (4px) for inputs, `--radius-md` (8px) for cards and dialogs.
- Type: `--text-sm` 13px, `--text-md` 15px, `--text-lg` 18px. Line height 1.5.

## Components

- `Button` has `variant` (`primary`, `secondary`, `ghost`, `danger`) and `size` (`sm`, `md`). Icon-only buttons use `variant="ghost"` and `size="sm"`.
- `IconButton` wraps `Button` and requires a `label` prop, which becomes its accessible name.
- `Dialog` renders a modal with a title, body and footer. Pass `onClose` to show the close control.
- `Toast` announces status updates through an `aria-live="polite"` region.

## States

Every component supports hover, focus-visible, disabled, loading, empty and error states. Show loading with the `Spinner` component, not custom animations.
