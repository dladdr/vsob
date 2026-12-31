# Changelog

## 1.0.4

- Undo and redo one move or group resize at a time. Resize handles and editing controls stay available after undo.
- Save the latest card positions even when an earlier edit, preview refresh or disk write is still in progress. Moving or resizing a card keeps its linked previews loaded.
- Finish pending saves on mouse release or focus loss. Dragging across a web preview no longer loses the release, and save acknowledgements no longer interrupt drawing a connection.
- Keep the original group and its cards in place when duplicating by dragging.
- Preserve the next edit after loading the latest revision, avoid spurious undo steps on blank files, and prevent a delayed undo from affecting a different editor.

## 1.0.3

- Register save completion before the save RPC, including when the native shortcut returns early before its will-save event, and wait for the successful disk-write notification.

- Treat saving an already-clean document as success and avoid reformat-only writes or redundant undo steps on repeated saves.

- Coalesce overlapping native and webview saves, acknowledge after disk persistence, and avoid false save-conflict warnings.
- Clear recovery drafts already identical to the saved document and retain specific failure reasons across refreshes.

- Render colored groups translucently and pass interior clicks to their cards, including older canvases that list groups after their contents.
- Replace the permanent bottom toolbars with an on-demand Canvas Tools panel, available from the background context menu and Command Palette.
- Wait for pending PDF page rendering before exporting it to PNG.

- Hide the original group title while renaming and keep the toolbar clear of the label.
- Support native copy/cut/paste in group and connection label editors without closing them when VS Code temporarily takes focus.
- Defer drag/resize saves until release, preserve active gestures through save acknowledgements, and serialize undo/redo with canvas updates and disk saves.
- Snap to equal gaps between neighbours and when extending rows/columns, with purple distance guides; combine object and grid snapping.

## 1.0.2

- Rename the package to `vsob` and publisher to `dladdr`, giving the extension ID `dladdr.vsob`.
- Use the display name **Obsidian Canvas for VS Code**, keeping the package logo and Obsidian-only canvas tab icon.
- Update settings navigation and packaged-runtime checks for the new identity.
- When upgrading, uninstall the previous extension ID before installing this version; canvas files and settings remain compatible.

## 1.0.1

- Add PDF, audio/video, web, Bases and nested-canvas previews, embedded-note editing, wikilinks and transclusions.
- Add file/folder imports, note conversion, group backgrounds, layout tools, resize snapping, read-only mode and PNG export.
- Add heading/block selectors, web URL actions, Bases view pinning/reset, and Command Palette navigation/export.
- Preserve external edits, metadata, stacking order, drafts, selection and viewport state across saves and refreshes.
- Correct vault resolution, clipboard validation, group connections, justification, editing shortcuts and preview refresh behavior.
- Expand coverage to 70 unit/provider tests, 79 browser tests and 11 real VS Code host checks, plus isolated VSIX smoke testing.

See the [coverage ledger](docs/feature-coverage.md) for supported features and remaining differences from native Obsidian.
