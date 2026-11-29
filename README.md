<div align="center">

<img src="media/icon.png" alt="Obsidian Canvas" width="128" height="128">

<h1>Obsidian Canvas</h1>

<strong>Your Obsidian canvases, right inside VS Code.</strong>

<p>Map ideas, connect notes, and turn a collection of files into a visual workspace.<br>Create and edit standard <code>.canvas</code> files without leaving your editor.</p>

[![MIT license](https://img.shields.io/badge/license-MIT-a882ff)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/dladdr/vsob?color=23a8f2)](https://github.com/dladdr/vsob/releases)
[![Tests](https://img.shields.io/github/actions/workflow/status/dladdr/vsob/test.yml?branch=master&label=tests)](https://github.com/dladdr/vsob/actions/workflows/test.yml)
[![VS Code 1.85+](https://img.shields.io/badge/VS_Code-1.85%2B-007acc)](https://code.visualstudio.com/)
[![Canvas format](https://img.shields.io/badge/format-.canvas-44cf6e)](https://jsoncanvas.org/)

[Get started](#get-started) · [Examples](#examples) · [Controls](#controls) · [Development](#development) · [License](#license)

</div>

![A canvas with colored groups, text cards, Markdown, labeled arrows, file references, and a nested canvas](docs/images/overview.png)

## What it does

- **Map your ideas** — create text cards, move and resize them, and choose colors to give your canvas structure.
- **Connect the details** — draw labeled connections, choose arrow directions, and color relationships.
- **Keep things together** — organize cards into named groups and move groups with their contents.
- **Write rich notes** — display Markdown with checklists, tables, callouts, links, inline formatting, and highlighted code.
- **Bring your files along** — preview Markdown files, images, and other canvases alongside your notes.
- **Arrange with precision** — snap to edges and centers on both axes, with guides marking every matching item.
- **Work across the canvas** — pan, zoom, select several cards, and copy, cut, or paste selections between canvases.
- **Keep your place** — start from a blank file and save your changes without resetting the view or zoom.

## Get started

1. Download the `.vsix` asset from [GitHub Releases](https://github.com/dladdr/vsob/releases).
2. In VS Code, run **Extensions: Install from VSIX...** from the Command Palette and select it.
3. Open a `.canvas` file. If it opens as JSON, right-click its tab, choose **Reopen Editor With...**, and select **Obsidian Canvas**.
4. Double-click an empty area to create a card. Double-click a text card to edit it.

You can start with an empty `ideas.canvas` file. Changes update the underlying JSON document; use **Save** (`Ctrl+S` / `Cmd+S`) to write them to disk. Your canvas position and zoom stay put.

**Upgrading from Obsidian Canvas Viewer?** The extension ID changed from `vsob.obsidian-canvas-viewer` to `vsob.obsidian-canvas`. Uninstall the earlier extension before installing the renamed package to avoid registering two canvas editors.

## Examples

These screenshots use the actual canvas renderer. The corresponding `.canvas` files are included so you can open them in VS Code and try the features yourself.

### Arrows, relationships, and groups

Connect cards through their connection ports. Use one-way arrows for a sequence, arrows at both ends for a conversation, or a line without arrowheads for a relationship. Add labels and colors, then collect related cards inside a named group.

![A grouped workflow with one-way arrows, a two-way feedback connection, labels, colors, and a connection without an arrowhead](docs/images/arrows.png)

[Open the arrows and groups example](test-workspace/readme-arrows.canvas). Drag a group by its border or label to move its contained cards too.

### Markdown and code

Keep checklists, tables, callouts, links, and code beside your ideas. Text cards support rich content; referenced Markdown files can also be previewed directly on the canvas.

![Notes with checklists, a callout, a table, highlighted code, and inline formatting](docs/images/markdown.png)

[Open the Markdown example](test-workspace/readme-markdown.canvas). Double-click a text card to edit it, then click outside or press `Ctrl+Enter` / `Cmd+Enter` to finish.

### Files, images, and nested canvases

View a Markdown note, an image, and a miniature of another canvas in the same workspace. Ctrl-click a Markdown or nested-canvas preview to open its source. Ctrl-click a link to open it in your browser; embedded website previews and Obsidian `.base` previews are not supported.

![A Markdown file, the project logo as an image, and a nested canvas preview connected inside a group](docs/images/files.png)

[Open the file and image example](test-workspace/readme-files.canvas). It references the included [research note](test-workspace/readme-note.md), project icon, and [basic canvas](test-workspace/basic.canvas).

### Snapping on both axes

Drag near another item's edges or center to align it. Horizontal and vertical snapping work independently, and every matching object is marked. Equal-sized items can align both opposite edges at once. Edge guides mark corners; center guides join the object centers.

![Purple guides marking edges and centers on both horizontal and vertical axes](docs/images/snapping-both-axes.png)

[Open the snapping playground](test-workspace/snapping-demo.canvas). Guides appear only during dragging and disappear on release. Snapping uses an eight-screen-pixel tolerance, adjusted for zoom.

Run **Obsidian Canvas: Toggle Snapping** from the Command Palette to enable or disable it. You can also set it in VS Code settings:

```json
{
  "obsidianCanvas.snapping": false
}
```

### Selection, editing, and navigation

Shift-click several cards or draw a selection box around them, then drag the selection to move it together. Copy, cut, and paste selected cards within a canvas or between canvases. Resize cards with their handles and change colors from the selection toolbar.

Scroll or use your trackpad to pan. Hold `Ctrl` or `Cmd` while scrolling to zoom. To try a completely fresh canvas, open the included [empty file](test-workspace/empty-test.canvas) and double-click to add your first card.

## Controls

| Action | Control |
| --- | --- |
| Create a card | Double-click an empty area |
| Edit text | Double-click a text card |
| Finish editing | Click outside, or `Ctrl+Enter` / `Cmd+Enter` |
| Move a card | Drag the card |
| Move a group with its cards | Drag the group border or label |
| Create a group | Right-click an empty area and choose **Add group** |
| Resize | Drag a resize handle |
| Select several cards | Shift-click, or drag a selection box on the background |
| Connect cards | Drag from a connection port |
| Change card colors | Use the selection toolbar |
| Edit a connection label | Select the connection, then choose **Edit label** in its toolbar |
| Change arrow direction or color | Select the connection and use its toolbar |
| Open a referenced Markdown file, nested canvas, or link | Ctrl-click it |
| Delete selected cards | `Delete` or `Backspace` |
| Copy / cut / paste | `Ctrl+C/X/V` or `Cmd+C/X/V` |
| Pan | Scroll, use a trackpad, or middle-button drag |
| Zoom | `Ctrl` or `Cmd` + scroll |
| Save | `Ctrl+S` / `Cmd+S` |
| Toggle snapping | **Obsidian Canvas: Toggle Snapping** in the Command Palette |

## Development

```bash
npm ci
npm run build
npx playwright install chromium
npm run test:all
npm run package
```

| Command | Checks |
| --- | --- |
| `npm test` | Parsing and snapping unit tests |
| `npm run test:ui` | Real mouse input in Chromium, rendered guide geometry, saving messages, and a screenshot comparison |
| `npm run test:extension` | Activation, configuration, opening, saving, undo, and redo in an isolated VS Code Extension Development Host |
| `npm run test:all` | All three layers |

Browser failures retain screenshots and Playwright traces. Extension-host tests download a separate VS Code instance by default; set `VSCODE_EXECUTABLE_PATH` to use an existing executable. On Linux, run them under a display server, such as `xvfb-run -a npm run test:extension`.

GitHub Actions runs the suite on pushes and pull requests. A `v*` tag matching the package version runs the full suite before publishing a GitHub release and its VSIX.

Package: `obsidian-canvas` · Extension ID: `vsob.obsidian-canvas`.

## License

[MIT](LICENSE) — Copyright © 2026 Kaki Anak.
