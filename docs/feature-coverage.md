# Desktop feature coverage

This ledger follows all 65 rows in the original [audit](obsidian-canvas-parity.md). The branch provides a production implementation for the 64 desktop rows; mobile gestures retain the original outside-scope classification. “Available” describes our implementation, not proof of identical behavior in a named native Obsidian build. Test links cover the associated feature groups; not every native variation has a separate acceptance test.

Validation: **75 unit/provider tests, 87 browser UI tests, thirteen VS Code host checks, plus an isolated packaged-runtime smoke check**. A [feature tour canvas](../test-workspace/parity-demo.canvas) includes local note, PDF, audio and Bases fixtures.

An [independent review follow-up](review-follow-up.md) records the correctness and native-behavior fixes.

These changes were introduced in **1.0.1** on **`master`**, following review on `codex/canvas-parity-fixes`. Version **1.0.2** renames the extension to `dladdr.vsob` with the display name Obsidian Canvas for VS Code.

Notable differences remain explicit: Bases uses a bounded, non-JavaScript expression interpreter and rejects unknown expressions; external websites/codecs can restrict previews; nested canvases provide graph previews and open-to-edit navigation; PNG export renders semantic canvas content rather than capturing every rich HTML/web-frame pixel. Arbitrary third-party Obsidian plugin views/functions are outside this native-core comparison. No native-app pixel or timing equivalence is claimed.

Unreleased interaction fixes on `codex/canvas-interaction-fixes` cover group label editing/clipboard, save/undo ordering, long drags, equal-distance snapping alongside grid snapping, legacy group rendering, and on-demand canvas tools.

## Creation and clipboard

| ID | Capability | Implementation | Validation |
| --- | --- | --- | --- |
| C01 | Canvas creation | Command Palette and Explorer creation; configurable destination. | [workspace UI](../tests/ui/workspace.spec.cjs), [host actions](../tests/workspace.test.cjs) |
| C02 | Text cards | Double-click, context menu and connected-card creation. | [canvas UI](../tests/ui/canvas.spec.cjs), [recovery UI](../tests/ui/sync-review.spec.cjs) |
| C03 | Note/media import | File picker and file drops, including binary media. | [workspace UI](../tests/ui/workspace.spec.cjs), [host actions](../tests/workspace.test.cjs) |
| C04 | Folder import | Folder picker imports with a containing group; Explorer folder drops import files recursively. 2,000-file limit. | [workspace UI](../tests/ui/workspace.spec.cjs), [host actions](../tests/workspace.test.cjs) |
| C05 | URL card creation | URL dialog, URL paste and browser URL drops. | [workspace UI](../tests/ui/workspace.spec.cjs), [host actions](../tests/workspace.test.cjs) |
| C06 | Plain-text paste | Plain-text clipboard creates text cards. | [canvas UI](../tests/ui/canvas.spec.cjs), [recovery UI](../tests/ui/sync-review.spec.cjs) |
| C07 | Card copy/cut/paste | Private/native node envelopes, cut/copy/paste and re-enrichment after save. | [canvas UI](../tests/ui/canvas.spec.cjs), [recovery UI](../tests/ui/sync-review.spec.cjs) |
| C08 | Convert card to note | Flush current changes, create Markdown without overwriting, convert the card. | [workspace UI](../tests/ui/workspace.spec.cjs), [host actions](../tests/workspace.test.cjs) |
| C09 | Swap referenced file | Replace reference while preserving geometry and user metadata. | [workspace UI](../tests/ui/workspace.spec.cjs), [host actions](../tests/workspace.test.cjs) |

## Content and references

| ID | Capability | Implementation | Validation |
| --- | --- | --- | --- |
| T01 | Markdown cards | Headings, fenced code, lists, callouts and inline formatting. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T02 | Edit embedded notes | Section-aware note editor; persistent drafts, revision checks and disk saves. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T03 | Image previews | Image previews including AVIF; runtime codec limitations apply. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T04 | PDF cards | Bundled PDF.js, local worker/fonts, page controls and page subpaths. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T05 | Audio/video cards | Audio/video controls; codec support follows the VS Code runtime. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T06 | Interactive web cards | Sandboxed web iframe with reload and external open; websites may refuse embedding. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T07 | Bases and pinned views | Vault queries, filters/formulas, dates/list operations, sort, summaries, views/search/pinning/unpinning. Bounded interpreter; unsupported expressions report errors. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T08 | Nested canvas preview | Readable nested graph with labels/connections and open-to-edit navigation; no nested editor inside the miniature. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T09 | Heading/block subpaths | Heading/block picker and reset, edit ranges, source navigation and PDF pages. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T10 | Reference freshness | Referenced document and filesystem refresh, including missing-file creation. | [model/provider](../tests/provider-review.test.cjs), [VS Code host](../tests/extension/suite.cjs) |
| T11 | Open referenced content | Clickable content headers and configurable Ctrl/Cmd/Alt openers. | [canvas UI](../tests/ui/canvas.spec.cjs), [recovery UI](../tests/ui/sync-review.spec.cjs) |
| T12 | Wikilinks and embeds | Wiki links and transclusions, recursive-embed guards, images/audio/video/PDF. | [content tests](../tests/content.test.cjs), [content UI](../tests/ui/content.spec.cjs) |
| T14 | Scroll card content | Scrollable selected previews and interactive content controls. | [canvas UI](../tests/ui/canvas.spec.cjs), [recovery UI](../tests/ui/sync-review.spec.cjs) |
| T13 | Vault-path resolution | Configurable vault root, containing-workspace priority and ambiguity protection. | [model/provider](../tests/provider-review.test.cjs), [VS Code host](../tests/extension/suite.cjs) |

## Selection and layout

| ID | Capability | Implementation | Validation |
| --- | --- | --- | --- |
| S01 | Single/Shift/box selection | Click/Shift/marquee selection. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S02 | Select all | Ctrl/Cmd+A outside text controls. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S03 | Drag multiple cards | Shared movement including nested groups. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S04 | Modifier duplication | Alt/Option duplication, with configurable drag modifier. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S05 | Axis-locked dragging | Shift locks drag to one axis. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S06 | Manual resize | Individual handles, edge hit regions and proportional selection resize. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S07 | Aspect-lock resize | Shift preserves resize aspect ratio. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S08 | Smart auto-size | Auto-size selected cards; intrinsic image dimensions. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S09 | Align/distribute layouts | Six alignments, row/column/grid, spacing distribution and justification. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S10 | Custom colors | Custom RGB colors through a color picker. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S12 | Keyboard nudging | Arrow nudging; Shift moves ten pixels; groups carry contents. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| S11 | Color removal | Remove stored colors with palette default. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |

## Groups and connections

| ID | Capability | Implementation | Validation |
| --- | --- | --- | --- |
| G01 | Create/rename groups | Selection grouping, empty groups, drag-create sizing and rename. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G02 | Move group contents | Nested groups move with descendants once, including keyboard/layout moves. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G03 | Group backgrounds | Choose/remove background and cover/ratio/repeat styles. | [workspace UI](../tests/ui/workspace.spec.cjs), [host actions](../tests/workspace.test.cjs) |
| G04 | Connect cards | Four-side connection ports. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G05 | Create connected card | Connection-to-empty-space creates a connected text card. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G06 | Connect groups | Groups expose connection ports. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G07 | Reconnect/disconnect endpoint | Drag selected endpoints to reconnect; empty-space release disconnects. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G08 | Follow connection | Follow either end and fit its target. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G09 | Connection labels | Toolbar, double-click and connection context controls for labels. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G10 | Arrow direction | None/either/both arrow ends. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G11 | Connection colors | Palette and custom connection colors. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| G12 | Delete selected edge | Delete/Backspace and toolbar removal. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |

## Navigation and settings

| ID | Capability | Implementation | Validation |
| --- | --- | --- | --- |
| N01 | Pan | Wheel/trackpad, middle/right/Space drag and Shift-wheel horizontal pan. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N02 | Cursor-relative zoom | Cursor-relative modifier zoom and zoom buttons. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N03 | Fit/selection/reset zoom | Fit/reset/selection controls and Shift+1/Shift+2. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N04 | Jump to group | Group navigation selector and Command Palette action. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N05 | Object snapping | Object edge/center and equal-gap snapping with both-axis guides. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N06 | Grid snapping | Configurable grid snapping. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N07 | Resize snapping | Object/grid snapping during resize. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N08 | Temporary snap bypass | Space bypass after a move/resize begins. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N09 | Read-only canvas | Read-only mutation guards in UI and host; navigation/export remain available. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N10 | Canvas preferences | Labels, wheel, modifiers, file locations, zoom threshold, vault and grid preferences. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| N11 | Canvas help/controls | Shortcut help, settings, history and navigation controls. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |

## Persistence and interoperability

| ID | Capability | Implementation | Validation |
| --- | --- | --- | --- |
| X01 | Undo/redo | Version-aware workspace edits, flushed history actions and immediate undo/redo rendering. | [model/provider](../tests/provider-review.test.cjs), [VS Code host](../tests/extension/suite.cjs) |
| X02 | JSON node/edge basics | Validated node/edge graph, preserved extension fields and raw snapshots. | [model/provider](../tests/provider-review.test.cjs), [VS Code host](../tests/extension/suite.cjs) |
| X03 | Array z-order | Cross-type node array draw order, selection-to-front and concurrent insertion ordering. | [canvas UI](../tests/ui/canvas.spec.cjs), [recovery UI](../tests/ui/sync-review.spec.cjs) |
| X04 | Integer geometry | New move/resize/layout geometry uses integers. | [canvas UI](../tests/ui/canvas.spec.cjs), [recovery UI](../tests/ui/sync-review.spec.cjs) |
| X05 | Six preset colors | Six standard preset indices; new choices 7/8 serialize as portable hex. Existing imported fields remain lossless. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| X06 | PNG export | Whole/viewport PNG, resolution/privacy/logo controls. Canvas rendering is not a pixel-identical capture of rich HTML or remote frames. | [interaction UI](../tests/ui/feature-parity.spec.cjs) |
| X07 | Mobile gestures | Mobile/touch parity remains outside the desktop matrix, as in the original audit. | — |
