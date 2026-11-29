<img src="media/icon.png" alt="Obsidian Canvas logo" width="128" height="128">

# Obsidian Canvas

Edit Obsidian `.canvas` files directly in VS Code. Arrange text cards, images, links, and groups on a visual canvas, connect related ideas, and snap items to shared edges and centers.

## Get started

1. Download the `.vsix` asset from [GitHub Releases](https://github.com/dladdr/vsob/releases).
2. In VS Code, run **Extensions: Install from VSIX...** from the Command Palette and select the downloaded file.
3. Open a `.canvas` file. If it opens as JSON, right-click its editor tab, select **Reopen Editor With...**, and choose **Obsidian Canvas**.
4. Double-click an empty area to create a text card. Double-click a text card to edit it.

An empty file works too: create `ideas.canvas` and open it to start drawing. Edits update the underlying JSON document; use **Save** (`Ctrl+S` / `Cmd+S`) to write them to disk. Saving preserves the canvas position and zoom.

Requires VS Code 1.85 or newer.

### Upgrading from Obsidian Canvas Viewer

The package was renamed from `obsidian-canvas-viewer` to `obsidian-canvas`. VS Code treats the new ID as a separate extension. If you installed the earlier VSIX, uninstall `vsob.obsidian-canvas-viewer` before installing the renamed package to avoid having two canvas editors registered.

## Features

- Create, edit, move, resize, and color text cards.
- Render Markdown, including lists, code blocks, tables, and callouts.
- View image, file, link, and nested-canvas nodes from existing canvases.
- Connect cards by dragging their connection ports; edit edge labels and colors.
- Arrange groups and move their contained cards together.
- Select several cards and copy, cut, paste, or move them together.
- Pan and zoom around large canvases.
- Snap to other items' edges and centers, with purple alignment guides during dragging.

## Snapping examples

### Align several items

Drag a card near the top or bottom edges of other cards. Every matching item is included in the guide, with circles marking the aligned corners. Equal-height cards can align their top edges, centers, and bottom edges at the same time.

![Top, center, and bottom guides across three cards](docs/images/snapping-multiple.png)

### Align centers

Cards with different dimensions can share a horizontal or vertical center. Center guides connect the centers of the matching cards, with a circle at each center.

![Center guides connecting cards with different dimensions](docs/images/snapping-centers.png)

### Snap on both axes

Horizontal and vertical snapping work independently. One card can align vertically with an item above it and horizontally with another item beside it. Both sides of matching edges can be marked simultaneously.

![Horizontal and vertical guides shown together](docs/images/snapping-both-axes.png)

Guides appear only while dragging and disappear when the mouse is released. Snapping uses an eight-screen-pixel tolerance, adjusted for zoom.

Run **Obsidian Canvas: Toggle Snapping** from the Command Palette to turn snapping on or off. You can also set it directly in VS Code settings:

```json
{
  "obsidianCanvas.snapping": false
}
```

## Controls

| Action | Control |
| --- | --- |
| Create a card | Double-click an empty area |
| Edit text | Double-click a text card |
| Finish editing | Click outside, or press `Ctrl+Enter` / `Cmd+Enter` |
| Move a card | Drag the card |
| Resize a card | Drag a resize handle |
| Select several cards | Shift-click cards, or drag a selection box on the background |
| Connect cards | Drag from a connection port |
| Delete selected cards | `Delete` or `Backspace` |
| Copy / cut / paste cards | `Ctrl+C/X/V` or `Cmd+C/X/V` |
| Pan | Scroll, use a trackpad, or drag with the middle mouse button |
| Zoom | `Ctrl` or `Cmd` + scroll |
| Save | `Ctrl+S` / `Cmd+S` |
| Toggle snapping | **Obsidian Canvas: Toggle Snapping** in the Command Palette |

## Try the example canvases

Open this repository in VS Code and try:

- [Snapping playground](test-workspace/snapping-demo.canvas): labeled cards for testing edge and center alignment, multi-item dragging, and saving without moving the view.
- [Basic canvas](test-workspace/basic.canvas): text cards, colors, and connections.
- [Feature showcase](test-workspace/features.canvas): groups, Markdown, and file references.
- [Empty canvas](test-workspace/empty-test.canvas): a blank file for creating your first card.

Or save this small example as `ideas.canvas`:

```json
{
  "nodes": [
    {
      "id": "idea",
      "type": "text",
      "x": 0,
      "y": 0,
      "width": 240,
      "height": 120,
      "text": "A new **idea**",
      "color": "6"
    },
    {
      "id": "next-step",
      "type": "text",
      "x": 360,
      "y": 0,
      "width": 240,
      "height": 120,
      "text": "What should happen next?"
    }
  ],
  "edges": [
    {
      "id": "connection",
      "fromNode": "idea",
      "fromSide": "right",
      "toNode": "next-step",
      "toSide": "left"
    }
  ]
}
```

## Development

```bash
npm ci
npm run build
npx playwright install chromium
npm run test:all
npm run package
```

The test suite includes snapping and parsing unit tests, Chromium tests using the production webview and real mouse input, a guide screenshot comparison, and checks inside an isolated VS Code Extension Development Host. Failed browser tests retain screenshots and Playwright traces.

`npm run test:extension` downloads a separate VS Code instance by default. To use an existing installation, set `VSCODE_EXECUTABLE_PATH` to its executable. On Linux, run the extension-host tests under a display server, such as `xvfb-run -a npm run test:extension`.

GitHub Actions runs the suite on pushes and pull requests. Pushing a `v*` tag matching the package version runs the full suite and publishes a GitHub release with the packaged VSIX.

Package name: `obsidian-canvas` · Extension ID: `vsob.obsidian-canvas`.
