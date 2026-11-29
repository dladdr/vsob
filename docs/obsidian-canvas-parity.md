# Obsidian Canvas compatibility audit

Audited on **2026-11-29**, against extension **1.0.0**, commit `2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c`.

Two subagents researched the official baseline and audited the implementation independently. The parent agent then ran targeted Chromium probes using the unchanged production HTML, styles, scripts, and real mouse input. The VS Code message bridge was simulated. No production fixes are included in this audit.

**Coverage boundary:** this is an inventory of documented built-in features, not an exhaustive reverse-engineering of Obsidian. No Obsidian installation was available locally, so no native app version or side-by-side native runtime equivalence is claimed. Exact snapping visuals, platform modifiers, media codecs, and persistence timing remain live-test questions.

## Remediation branch

The original findings and matrix below describe the baseline above. Follow-up work was reviewed on **`codex/canvas-parity-fixes`** and is included in **1.0.1** on `master`. Baseline code citations link to the audited commit so they remain accurate after fixes.

The branch fixes the twelve observed probes: extension metadata survives edits; invalid documents disable stale writes while preserving recovery drafts; independent incoming changes merge and conflicting edits expose recovery controls; non-canvas JSON produces validation errors; headings and fenced code render; Ctrl/Cmd openers work; ordinary text, URL and canvas clipboard payloads create cards; nested groups move together; deleted groups lose attached connections; and selected overflowing previews scroll normally.

Additional safeguards cover document-version checks, delayed model delivery, failed workspace edits, immediate undo/redo, save-time draft flushing, integer drag coordinates, vault-root resolution, ambiguous filenames, AVIF detection, referenced-file refresh (including missing-file creation), and imported cross-type draw order. Recovery drafts remain available after viewport changes and webview recreation.

Validation passed: **70 unit/provider tests, 79 browser tests, and eleven real VS Code host checks**. An additional isolated VSIX smoke check activates the packaged extension and runs Bases/YAML without checkout dependencies. The package includes the local PDF runtime and shared UI modules.

Regression coverage uses [model tests](../tests/canvas.test.cjs), [provider tests](../tests/provider-review.test.cjs), [merge tests](../tests/sync-review.test.cjs), [browser interaction tests](../tests/ui/canvas.spec.cjs), [browser recovery tests](../tests/ui/sync-review.spec.cjs), and [real VS Code host checks](../tests/extension/suite.cjs). The browser bridge is simulated; host checks exercise the production provider against real VS Code documents and workspace edits. A full native Obsidian runtime comparison remains unperformed.

The follow-up implementation now covers the documented desktop feature surface, including media/PDF cards, Bases queries, embedded-note editing, imports, layout tools, navigation, settings and export. See the [current coverage ledger](feature-coverage.md) for each row and the remaining runtime differences. The matrix below remains the historical baseline.

The [independent review follow-up](review-follow-up.md) records additional interoperability and documented-behavior corrections.

## Results at a glance

The matrix has **65 capability rows**: 21 partial, 8 implemented, 31 missing, 3 broken, 1 divergent, 1 outside scope. Rows have different sizes and importance; these counts are **not a parity percentage**.

Foundational card editing, grouping, connection drawing, palette colors, panning, cursor-relative zoom, and custom alignment guides exist. Native creation/import workflows, richer embeds, layout commands, export, and interaction details are the largest capability gaps. Save synchronization and destructive roundtrips should be addressed before broadening feature coverage.

## Confirmed quirks and risks

“Observed” below means a browser or model-boundary result, not an actual Obsidian comparison or a destructive write to a user file. P1 indicates information-loss risk; P2 indicates a broken workflow or major compatibility gap.

### P1 — Destructive extension-field roundtrip (Q01)

**Robustness / extended-file compatibility.** An ordinary move removed root metadata and a node field named _thirdParty; an ordinary custom node field survived.

Third-party/root extensions can be silently erased. This is not a claim that native Obsidian itself uses those fields.

Evidence: [media/main.js:117](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L117), [media/main.js:129](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L129), [media/main.js:1820](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1820).

### P2 — Markdown depends on unrelated syntax (Q02)

**Documented native content gap.** Standalone # Heading and a fenced JavaScript block produced zero heading/pre elements.

A quote, task list, table or horizontal rule can switch the whole card into a different renderer.

Evidence: [media/main.js:2020](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L2020), [media/main.js:2327](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L2327).

### P1 — Invalid document can emit stale editable data (Q03)

**Robustness.** After a valid model was replaced by Invalid JSON, double-clicking still opened a new editor. Finishing emitted both the hidden old card and the new card.

The host save handler would replace invalid/newer document contents with this stale payload. The probe did not write a real user document.

Evidence: [media/main.js:1791](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1791), [media/main.js:1146](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1146), [src/editorProvider.ts:30](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/editorProvider.ts#L30).

### P1 — Incoming changes disappear during editing (Q04)

**Synchronization / data safety.** A render containing changed text and an externally added card was sent during editing. The emitted update omitted the added card and used local text.

This confirms dropped information at the browser/host boundary. End-to-end timing with real external writes and undo/redo still needs testing.

Evidence: [media/main.js:160](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L160), [src/editorProvider.ts:87](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/editorProvider.ts#L87).

### P2 — Ctrl-click openers are unreachable through normal hit testing (Q05/Q06/Q11)

**Interaction regression.** Inline link, URL card, and enriched Markdown-file card clicks emitted no open requests. The anchor computed pointer-events was none.

The callbacks exist, but clickable wrappers live below the actual event target. Cmd-click is separately unsupported.

Evidence: [media/main.css:109](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.css#L109), [media/main.js:337](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L337), [media/main.js:1938](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1938), [media/main.js:1995](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1995).

### P2 — Ordinary clipboard content is ignored (Q07)

**Documented native creation gap.** A plain-text clipboard response created zero cards.

Canvas copy/paste is confined to our private _vsob envelope; native text/URL creation and native-format interchange are missing.

Evidence: [media/main.js:902](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L902), [media/main.js:930](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L930).

### P2 — Valid non-canvas JSON crashes model construction (Q08)

**Validation.** The JSON null caused TypeError at nodes access instead of a validation error model.

Parsing succeeds without validating the root shape; rendering assumes a usable object.

Evidence: [src/modelBuilder.ts:43](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/modelBuilder.ts#L43), [src/modelBuilder.ts:54](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/modelBuilder.ts#L54).

### P2 — Nested group rectangles are left behind (Q09)

**Documented native group gap.** Moving the outer group by (60,70) also moved its child card, but the inner group remained at (40,40).

Nested visual grouping breaks during parent movement; the same containment helper also affects copying.

Evidence: [media/main.js:1211](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1211), [media/main.js:1292](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1292), [media/main.js:878](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L878).

### P2 — Group deletion leaves a dangling connection (Q10)

**Graph consistency.** After deleting the group, a saved edge still referenced its missing ID and one stale edge remained visible.

Imported group-connected canvases can become inconsistent on deletion.

Evidence: [media/main.js:1118](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1118).

### P2 — Long card content cannot be scrolled with the wheel (Q12)

**Documented native interaction gap.** The selected card overflowed, but wheel input left its content scrollTop at 0 and panned the viewport.

Long previews are clipped without normal wheel access to the hidden content.

Evidence: [media/main.js:260](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L260), [media/main.css:109](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.css#L109).

### Additional source-confirmed concerns

- **Preview freshness and resolution:** referenced-file changes do not refresh the canvas directly, and basename fallback can select an unintended note. See [src/editorProvider.ts:87](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/editorProvider.ts#L87) and [src/utils.ts:80](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/utils.ts#L80).
- **History testing gap:** cooldown filtering can ignore undo/external changes. The existing extension-host suite applies a WorkspaceEdit directly; it does not exercise saves from webview messages or assert the visual undo result. See [tests/extension/suite.cjs:47](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/tests/extension/suite.cjs#L47).
- **Half-pixel geometry:** the shared snapping algorithm returns `dx = 349.5` when a 101px card center aligns to a 200px card after a 349px drag. The drag handler stores the corrected coordinate without another rounding step. JSON Canvas requires integer geometry. See [media/snapping.js:23](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/snapping.js#L23) and [media/main.js:1326](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1326); integer requirement: [J].
- **Edit commit behavior:** text-card Escape commits, but group/edge-label Escape cancels. Textarea input is not sent to the host until editing finishes. Pressing Save while actively typing requires a true VS Code UI test. See [media/main.js:1727](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1727).
- **Draw order:** fixed group/edge/card layers cannot represent arbitrary cross-type array z-order, and selected-card elevation is not saved as reordered node data. See [media/main.js:1840](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1840) and [media/main.css:64](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.css#L64); format rule: [J].

## Feature matrix

**Implemented:** an implementation path exists. **Partial:** only a subset or a materially different workflow exists. **Broken:** normal interaction failed in a browser probe. **Missing:** no implementation path was found. **Divergent:** an extension-specific choice affects interoperability. **Outside scope:** not a current desktop-extension target.

### Creation and clipboard

| ID | Native capability | Current status | Our implementation / difference | Evidence |
| --- | --- | --- | --- | --- |
| C01 | Canvas creation [H] | Partial | Opening blank .canvas files works; no dedicated Create Canvas command or explorer action. | [src/modelBuilder.ts:43](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/modelBuilder.ts#L43) |
| C02 | Text cards [P] | Implemented | Double-click, background context menu, and drag-connection-to-new-card paths exist. | [media/main.js:281](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L281) |
| C03 | Note/media import [H] | Missing | No file picker or drop handlers; existing file nodes can only be loaded from JSON or private clipboard data. | [media/main.js:307](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L307) |
| C04 | Folder import [P] | Missing | No folder-to-cards workflow. | [media/main.js:307](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L307) |
| C05 | URL card creation [P] | Missing | No URL prompt, browser drag import, or ordinary URL-paste creation. | [media/main.js:930](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L930) |
| C06 | Plain-text paste [P] | Missing | Clipboard input accepts only the private _vsob JSON envelope. Probe Q07 created no card. | [media/main.js:930](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L930) |
| C07 | Card copy/cut/paste [P] | Partial | System clipboard bridge handles our own card payloads. Native clipboard interoperability is not verified; pasted file previews are not re-enriched immediately. | [media/main.js:878](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L878) |
| C08 | Convert card to note [P] | Missing | No text-to-file conversion action. | [media/main.js:989](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L989) |
| C09 | Swap referenced file [P] | Missing | No file replacement action. | [media/main.js:989](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L989) |

### Content and references

| ID | Native capability | Current status | Our implementation / difference | Evidence |
| --- | --- | --- | --- | --- |
| T01 | Markdown cards [H] | Partial | Inline formatting and selected rich constructs work, but headings, ordinary lists, and fenced code alone miss the full Markdown renderer. Q02 reproduces this. | [media/main.js:2020](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L2020) |
| T02 | Edit embedded notes [P] | Missing | Only text-card content has an inline editor; file references are loaded for preview. | [media/main.js:1685](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1685) |
| T03 | Image previews [F] | Partial | PNG/JPEG/GIF/BMP/SVG/WebP paths exist. AVIF is absent from the image extension set; animation, codec and large-image behavior need live testing. | [src/utils.ts:15](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/utils.ts#L15) |
| T04 | PDF cards [P] | Missing | No PDF renderer; non-image content falls into text decoding and generic preview. | [src/modelBuilder.ts:104](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/modelBuilder.ts#L104) |
| T05 | Audio/video cards [P] | Missing | No audio or video elements, controls, or playback pipeline. | [src/modelBuilder.ts:104](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/modelBuilder.ts#L104) |
| T06 | Interactive web cards [P] | Missing | URL cards display the URL and Not supported rather than an embedded page. | [media/main.js:1938](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1938) |
| T07 | Bases and pinned views [H] | Missing | .base previews explicitly display Not supported; no query or view-pinning implementation. | [media/main.js:2003](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L2003) |
| T08 | Nested canvas preview [P] | Partial | A static miniature exists, but nodes are resized to approximate boxes and card text is omitted. This is not a full interactive nested canvas view. | [media/main.js:2337](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L2337) |
| T09 | Heading/block subpaths [J] | Missing | The file subpath field is retained as an ordinary property but is never interpreted or narrowed in the preview. | [src/modelBuilder.ts:74](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/modelBuilder.ts#L74) |
| T10 | Reference freshness [E] | Partial | Referenced file contents are read when building a model; only canvas-document edits trigger refresh. Note-file changes are not watched. | [src/editorProvider.ts:87](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/editorProvider.ts#L87) |
| T11 | Open referenced content [H] | Broken | Ctrl-click inline links, URL cards, and enriched Markdown cards emitted zero open requests in Q05, Q06, Q11. Click targets are blocked by descendant pointer-events rules; macOS Cmd-click is also absent. | [media/main.js:337](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L337) |
| T12 | Wikilinks and embeds [E] | Missing | No Obsidian wikilink/transclusion resolver in text cards; generic Markdown/API output does not supply vault semantics. | [media/main.js:2253](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L2253) |
| T14 | Scroll card content [H] | Broken | Wheel input over an overflowing selected card pans the viewport; Q12 confirmed the content remained at scrollTop 0. | [media/main.js:260](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L260) |
| T13 | Vault-path resolution [J] | Partial | Search tries the canvas directory before workspace roots, then the first basename match. Ambiguous names can resolve to a different file; no vault-root setting. | [src/utils.ts:80](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/utils.ts#L80) |

### Selection and layout

| ID | Native capability | Current status | Our implementation / difference | Evidence |
| --- | --- | --- | --- | --- |
| S01 | Single/Shift/box selection [H] | Implemented | Click, Shift toggle, and marquee selection paths exist; precise enclosure and scrolling behavior has not been matched against the native app. | [media/main.js:357](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L357) |
| S02 | Select all [H] | Missing | No canvas select-all handler; browser/textarea selection behavior is not equivalent. | [media/main.js:867](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L867) |
| S03 | Drag multiple cards [P] | Implemented | Shared offsets move the selected cards and contained non-group cards. | [media/main.js:1271](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1271) |
| S04 | Modifier duplication [P] | Missing | No drag-to-duplicate modifier path. | [media/main.js:1271](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1271) |
| S05 | Axis-locked dragging [P] | Missing | Shift affects selection, not an axis constraint during movement. | [media/main.js:1317](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1317) |
| S06 | Manual resize [H] | Partial | Eight handles resize an individual item; no equivalent continuous edge hit target or selection-box resize. | [media/main.js:1398](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1398) |
| S07 | Aspect-lock resize [H] | Missing | Resize computes width and height independently and does not inspect Shift. | [media/main.js:1417](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1417) |
| S08 | Smart auto-size [P] | Missing | No fit-card-to-content operation; new text cards have fixed dimensions. | [media/main.js:1146](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1146) |
| S09 | Align/distribute layouts [H] | Missing | The multi-selection toolbar offers delete and color, without alignment, row/column/grid, spacing or justify operations. | [media/main.js:442](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L442) |
| S10 | Custom colors [P] | Partial | Imported hex/RGB colors render; the editing UI offers palette entries rather than a custom-color picker. | [media/main.js:1039](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1039) |
| S12 | Keyboard nudging [R] | Missing | No arrow-key card movement handler. Native support is documented in historical release notes; current defaults need live verification. | [media/main.js:867](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L867) |
| S11 | Color removal [P] | Implemented | Palette key 0 removes the stored color property. | [media/main.js:1088](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1088) |

### Groups and connections

| ID | Native capability | Current status | Our implementation / difference | Evidence |
| --- | --- | --- | --- | --- |
| G01 | Create/rename groups [P] | Partial | Empty groups and label editing exist; no group-around-selection action or drag-create sized group. | [media/main.js:1169](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1169) |
| G02 | Move group contents [P] | Broken | Contained non-group cards move, but nested group rectangles remain behind. Q09 confirms this. | [media/main.js:1211](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1211) |
| G03 | Group backgrounds [J] | Missing | background and backgroundStyle are retained on ordinary saves but never rendered or editable. | [media/main.js:1928](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1928) |
| G04 | Connect cards [H] | Implemented | Four-side ports create edges between cards; geometry and precise native routing remain unverified. | [media/main.js:1457](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1457) |
| G05 | Create connected card [P] | Implemented | Dropping a connection on empty space offers a new text card. | [media/main.js:1544](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1544) |
| G06 | Connect groups [P] | Partial | Imported group edges render, but group nodes have no connection ports. Deleting a group leaves its edges dangling; Q10 confirms this. | [media/main.js:1895](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1895) |
| G07 | Reconnect/disconnect endpoint [H] | Missing | No endpoint handles or reattachment operation; a selected edge can only be removed from its toolbar. | [media/main.js:582](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L582) |
| G08 | Follow connection [H] | Missing | No jump-to-opposite-end action. | [media/main.js:582](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L582) |
| G09 | Connection labels [H] | Partial | Toolbar editing exists; native double-click and edge context-menu paths are absent. Escape cancels an edge label, unlike text-card Escape behavior. | [media/main.js:664](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L664) |
| G10 | Arrow direction [J] | Implemented | None, either direction, and both-end arrow shapes can be cycled; imported endpoint defaults match the spec. | [media/main.js:641](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L641) |
| G11 | Connection colors [J] | Partial | Palette editing and imported custom colors exist; no custom-color picker. | [media/main.js:716](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L716) |
| G12 | Delete selected edge [H] | Partial | Toolbar deletion exists; Delete/Backspace handles selected cards only. | [media/main.js:867](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L867) |

### Navigation and settings

| ID | Native capability | Current status | Our implementation / difference | Evidence |
| --- | --- | --- | --- | --- |
| N01 | Pan [P] | Partial | Wheel/trackpad and middle-button drag work. Space-drag, right-drag, and explicit Shift-wheel mapping are absent. | [media/main.js:170](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L170) |
| N02 | Cursor-relative zoom [H] | Partial | Ctrl/Cmd-wheel zoom works with a 0.25–2.5 clamp; no Space-wheel or zoom control buttons. | [media/main.js:260](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L260) |
| N03 | Fit/selection/reset zoom [P] | Missing | No fit, zoom-to-selection, reset actions, or Shift+1/Shift+2 shortcuts. | [media/main.js:260](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L260) |
| N04 | Jump to group [H] | Missing | The only contributed user command toggles snapping. | [src/extension.ts:8](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/extension.ts#L8) |
| N05 | Object snapping [P] | Partial | Nearest edge-edge or center-center alignment, both axes and multiple guides exist for dragging only. Exact native guides and thresholds are unverified. | [media/snapping.js:23](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/snapping.js#L23) |
| N06 | Grid snapping [H] | Missing | The visible dot grid has no associated snapping calculation or setting. | [media/snapping.js:23](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/snapping.js#L23) |
| N07 | Resize snapping [H] | Missing | The resize handler never invokes the snapping engine. | [media/main.js:1417](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1417) |
| N08 | Temporary snap bypass [P] | Missing | No Space-key bypass during dragging or resizing; only a global/workspace toggle exists. | [media/main.js:1317](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1317) |
| N09 | Read-only canvas [H] | Missing | No document-level editing lock or read-only canvas setting. | [package.json:76](../package.json#L76) |
| N10 | Canvas preferences [R] | Partial | Only object snapping is exposed. Label visibility, wheel behavior, default new-file location, and Ctrl/Cmd-drag preferences from historical release notes are absent. | [package.json:76](../package.json#L76) |
| N11 | Canvas help/controls [H] | Missing | No in-canvas shortcut-help panel, undo/redo buttons, zoom controls, or settings panel. | [src/webviewHtml.ts:39](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/webviewHtml.ts#L39) |

### Persistence and interoperability

| ID | Native capability | Current status | Our implementation / difference | Evidence |
| --- | --- | --- | --- | --- |
| X01 | Undo/redo [H] | Partial | VS Code workspace edits provide host history, but cooldown filters and dropped render messages can desynchronize the UI. Current host tests bypass the webview save path. | [src/editorProvider.ts:87](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/editorProvider.ts#L87) |
| X02 | JSON node/edge basics [J] | Implemented | Four node types, positions, sizes, edges and basic defaults are interpreted. This is source-supported format coverage, not a claim of complete JSON Canvas validation. | [src/types.ts:21](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/src/types.ts#L21) |
| X03 | Array z-order [J] | Partial | Cards and groups render in separate fixed CSS layers. Array order works within a layer but not across node types; selection raises a node only temporarily. | [media/main.js:1840](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1840) |
| X04 | Integer geometry [J] | Partial | Dragging can save half-pixel positions when unequal-width centers align, even though JSON Canvas requires integers. Needs an interoperability decision for odd-size items. | [media/main.js:1326](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L1326) |
| X05 | Six preset colors [J] | Divergent | Entries 1–6 exist, plus nonstandard 7/8 and RGB strings. Foreign apps need not understand our extra palette indices. Preset RGB equality is not required by the spec. | [media/main.js:33](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L33) |
| X06 | PNG export [H] | Missing | No whole-canvas/viewport export, resolution choice, privacy mode, or logo option. | [package.json:69](../package.json#L69) |
| X07 | Mobile gestures [H] | Outside scope | No touch/pointer/pinch handlers. Native mobile parity is separate from this desktop VS Code extension's current scope. | [media/main.js:170](https://github.com/dladdr/vsob/blob/2ca1f18bbc5c449a23a05fc1e371a5f82044ba0c/media/main.js#L170) |

## What should happen next

1. **Protect existing files.** Preserve unknown data, invalidate stale UI state after parse errors, queue/reconcile document updates, and make save/history operations version-aware. Add real webview-to-host save/undo tests.
2. **Repair expected interactions.** Fix event targets for file/link opening, consistent Markdown rendering, normal paste, nested-group movement, and group-edge deletion. These are existing workflows rather than new feature expansion.
3. **Close format gaps.** Render subpaths and group backgrounds; settle cross-type z-order, standard-color serialization, path resolution, and odd-size center-alignment geometry. Retain unsupported data losslessly.
4. **Complete everyday Canvas workflows.** File/media/URL import, note conversion and swapping, select-all, layout commands, snapping while resizing, temporary bypass, aspect locking, fit/selection zoom, and export.
5. **Run a native-app acceptance matrix.** Compare the same fixtures in a named Obsidian desktop version and the installed VSIX. Treat help/product tips as acceptance leads, not guarantees of pixel-identical behavior.

## Native checks still required

- Exact edge routing, snap thresholds, tie-breaking, guide dots/colors, and multi-target alignment. The official material documents snapping; it does not establish our purple-circle design as the native visual contract.
- Ctrl/Cmd versus Alt/Option drag behavior on each platform and configured preference. The historical release notes and current Help differ; test defaults and settings instead of choosing one silently.
- Empty/whitespace files, save/autosync timing, view restoration, file-watcher behavior, extension-field roundtrips, undo during active edits, and simultaneous external edits.
- PDF-page/subpath and advanced note-embed behavior on actual Canvas cards. Generic note-embed documentation [E] is not proof that every option appears identically on a Canvas card.
- Media decoding, very large canvases, accessibility, keyboard focus, IME/text composition, trackpad gestures, and mobile behavior.

Native mobile support is documented [H], but it is separated from desktop-extension parity. Community-plugin features such as AI workflows, alternate shapes/edge styles, portals, or group folding are not counted as native requirements without separate evidence.

## Reproduce the diagnostic probes

```bash
npm ci
npm run build
npx playwright install chromium
node tests/ui/server.cjs
```

In another terminal, from the repository root:

```bash
node scripts/audit-canvas-parity.cjs
```

The script records 12 current behaviors in `test-results/obsidian-canvas-probes.json` by default. The [archived observations](obsidian-canvas-probes.json) preserve the original baseline. It intentionally records bugs rather than asserting that they are fixed, and uses temporary browser contexts rather than editing a user document. Stop the local harness when finished.

The full machine-readable inventory is [obsidian-canvas-parity.json](obsidian-canvas-parity.json). Regression tests now cover the remediation and feature implementation separately from the archived research observations.

## Primary evidence

- **[H]** — Obsidian Canvas Help.
- **[P]** — Obsidian Canvas product page and tips.
- **[J]** — JSON Canvas 1.0 specification.
- **[F]** — Accepted file formats.
- **[E]** — Embed files.
- **[R]** — Obsidian 1.1.15 historical release notes.

[H]: https://obsidian.md/help/plugins/canvas
[P]: https://obsidian.md/canvas#protips
[J]: https://jsoncanvas.org/spec/1.0/
[F]: https://obsidian.md/help/file-formats
[E]: https://obsidian.md/help/embeds
[R]: https://obsidian.md/changelog/2023-02-22-desktop-v1.1/
