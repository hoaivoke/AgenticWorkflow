# acme/app

acme/app is a TypeScript web store: a React client in `web/`, an HTTP API in `api/` and shared types in `shared/`.

## Working here

- Install with `pnpm install`. Run the client with `pnpm dev` and the API with `pnpm api`.
- Run `pnpm check` (format, lint and types) and `pnpm test <files>` before you report work as done. Paste the command output into your report.
- Keep changes small. Touch only the files the task needs, and update `shared/` types first when an API shape changes.
- Every way in needs a way out: if you add a toggle, a filter or a dialog, make sure the user can undo or close it.
- Never commit secrets, `.env` files or generated build output.

## Code style

- Prefer plain functions and inferred types. Avoid `any`.
- Name files after the main thing they export.
- Default to no comment. Write one only for a constraint the code cannot show.
- Money is stored in integer cents. Round only when displaying.

## Tests

- Unit tests live next to the code as `*.test.ts`.
- Add a test only when it guards behavior a reader could break by accident.
- Browser checks use the preview at http://localhost:5173 at 1440px and 390px wide.

## Reviews

- Reviews are done by a different person or agent than the author.
- A review lists findings with file and line, a failing example and a fix, then a verdict: APPROVED or CHANGES REQUESTED.
- A verifier reports PASS only with command output or screenshots that show each acceptance criterion.

## Releases

- Release notes are one line per change, written for shoppers, in the present tense.
- Do not mention internal ticket numbers in release notes.
