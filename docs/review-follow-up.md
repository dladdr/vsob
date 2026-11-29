# Independent review follow-up

The feature branch was reviewed against [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/) for file interoperability and [Obsidian's Canvas help](https://obsidian.md/help/plugins/canvas) for documented desktop behavior. The format specification is authoritative for node/edge fields and array draw order; the help page supplies a behavior baseline rather than a complete implementation specification.

No open GitHub pull request existed during this review, so the review covered the branch diff against `origin/master` and subsequent fixes directly.

## Correctness fixes

- Preserve insertion positions when merging concurrent node/edge changes. Incompatible ordering constraints produce a recoverable conflict instead of silently changing stacking order.
- Resolve file references and Bases queries using the canvas's resource-scoped vault configuration, including nested references into an external vault. An explicitly configured vault never falls back to a different vault's same-name note.
- Refresh referenced backgrounds, nested transclusions and vault queries when their dependencies change. Include configured external vaults in webview resource roots and filesystem watches.
- Declare settings as resource scoped, honor folder overrides in toggle commands, and send each canvas its effective snapping setting.
- Validate clipboard graphs before inserting them and support IDs and Kanban values such as `__proto__` and `constructor` safely.
- Keep text cards intact when creating a converted note fails to save.
- Preserve selections across save acknowledgements and external model refreshes, filtering deleted targets.
- Keep wikilink-like text literal inside code and escaped markup, and avoid collisions between Markdown substitution tokens and user text.

## Documented behavior corrections

- Justification resizes each selected card to the full selection width or height.
- Escape finishes text and connection-label edits. Ctrl/Cmd+Y supports redo alongside Shift+Z.
- Selecting a card brings it forward in saved draw order; read-only selection does not edit the file.
- Groups accept incoming connections as well as outgoing ones, and connection labels have an explicit remove action.
- Web cards offer URL copying and editing. Bases views can be unpinned to the default view. Note cards expose heading/block narrowing and reset actions.
- Explorer folder drops recursively import their files with the same bounded traversal as the folder picker.
- Group navigation and PNG export have Command Palette entries. PNG options estimate file size before saving, use the Obsidian-only logo, and hide editable text while preserving media in privacy mode. Text already rasterized inside media is not redacted.

## Evidence and limits

Regression tests cover production synchronization and host code, actual pointer/keyboard interactions in Chromium, rendered PNG pixels, and an isolated real VS Code extension host. The latter checks actual file persistence, folder-scoped settings, external-vault transclusions and Bases enumeration. A packaged-runtime smoke check verifies bundled runtime resources without checkout dependencies.

Final validation: 70 unit/provider tests, 79 browser UI tests and 11 real VS Code host checks, plus the isolated packaged-runtime smoke check.

This does not establish exact native runtime equivalence. Mobile gestures remain outside the desktop scope; Bases supports a bounded expression/view implementation; nested canvases are previews with open-to-edit navigation; PNG export uses semantic rendering rather than capturing every HTML or remote-frame pixel. Imported legacy geometry and extension fields remain lossless rather than being silently normalized. See the [coverage ledger](feature-coverage.md) for feature-specific limits.
