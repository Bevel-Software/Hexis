# Name dialog on the personal space page (e1f1cc1fa)

Branch `test/name-dialog`, from `feat/spaces-and-nodes` at `bf3b12e5c` (holds `e1f1cc1fa`).
File: `packages/core-frontend/src/modules/spaces/__tests__/PersonalSpacePage.test.tsx`.

- The five tests that stubbed `window.prompt` now answer through the dialog.
- New, through the rendered page: no browser prompt is called; New page starts
  as `Untitled.md` (and creates it as is), New folder starts empty, renames start
  from the current name; Enter answers; the name is trimmed; an empty or blank
  name cannot be given by the button or by Enter; Cancel, Escape and the cross
  close each of the four questions with no request sent, and asking again starts
  fresh; a rename to the same name (also with spaces around it) sends nothing,
  for an entry and for the space; a rename inside a folder stays in it.
- Spaces suite: 11 files, 198 tests pass. `tsc --noEmit` and eslint clean.

## Found, pinned with `it.fails`

The name field never gets the focus. It has `autoFocus`, but the shared
`Dialog` (`shared/components/Dialog.tsx`, open effect) then focuses its first
focusable control: the header's Close cross. So after "New folder", typing
`drafts` and Enter types nothing and presses Close: the dialog shuts with
nothing done. One must click into the field first. Not fixed here: the change
is in the shared Dialog (e.g. prefer an `[autofocus]` element over the first
button), which every dialog uses.
