# Workspace search in the compact layouts

## The gap

The capability matrix recorded workspace search as desktop-only, with the note
that adding it is a feature rather than a fix. The compact shell renders
`SourceWorkbench` and has neither an activity bar nor a sidebar, so
`view.showSearch` was gated on `ideMode` and the `Ctrl+Shift+F` binding set an
activity that the compact template never reads. A user on a narrow window could
not search the opened folder at all.

## The surface

The compact layouts already reach their side panels through `EdgeSheet`
drawers, so search joins them as a third sheet on the left edge:

| Part | Choice |
| --- | --- |
| Host | `EdgeSheet`, side `left`, titled with `ide.activity.search` |
| View | the existing `WorkspaceSearch`, unchanged |
| State | the same `useWorkspaceSearch` controller the sidebar uses |
| Events | the same five the sidebar already wires: query, case, submit, select, clear |

Nothing about the search itself is duplicated. The sheet is a second mount point
for one view driven by one controller, which keeps the two layouts from drifting
apart the way the earlier `Ctrl+N`, `Ctrl+J` and `view.togglePanel` defects did.

The sheet passes `desktop` from `workspaceKind`, so a browser build still gets
the "search needs the desktop app" hint instead of a control that silently does
nothing.

## Following the matrix's rules

Rule 1 asks that a new entry point be checked in both layouts. `view.showSearch`
is no longer gated, and the keyboard binding stays bound in both.

Rule 3 asks that the difference be handled inside the handler rather than by
hiding the entry point. `showSearch()` branches on `ideMode`: the desktop shell
selects the sidebar activity as before, and the compact shell opens the sheet.

Rule 2 asks that a visibility prop not be hard-coded. `searchOpen` is a real
prop on the shell, computed in `App.vue` from either the sidebar activity or the
compact flag, and never pinned to a literal.

## One sheet at a time

The compact layout shows one drawer at a time. Opening search closes the history
and inspector drawers, and opening either of those closes search. The history and
inspector toggles already did this for each other, so the same rule now covers
the third drawer.

Selecting a result opens the file and closes the sheet, because the sheet covers
the workbench the file has to appear in. The desktop sidebar stays open, which is
how it already behaved.

## Accessible names

`EdgeSheet` derived its dismiss labels from the edge: a left sheet always said
"Dismiss Recent runs". With a second left-edge sheet that wording would describe
the wrong panel, so the component now takes optional `dismissLabel` and
`closeLabel` props. The history and inspector callers keep the derived defaults,
and search passes its own pair from the catalogue.

## How it is checked

`apps/web/tests/compactSearch.test.ts` mounts the whole app with a compact
`matchMedia` stub and asserts the palette command and the shortcut both open the
sheet, that a submit reaches `workspace.search` with the query and case flag,
that a result click reads the file and closes the sheet, that only one sheet is
open at a time, and that the desktop sidebar path still renders search with no
sheet involved.
