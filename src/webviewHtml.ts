import * as vscode from "vscode";
import { getNonce } from "./utils";

/**
 * Generate the HTML shell for the canvas webview.
 * The actual rendering logic lives in media/main.js.
 */
export function getWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
): string {
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "media", "main.js"),
  );
  const styleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "media", "main.css"),
  );
  const syncUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "media", "canvas-sync.js"),
  );
  const nonce = getNonce();
  const snappingUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "media", "snapping.js"),
  );
  const resource = (name: string): string =>
    webview
      .asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", name))
      .toString();
  const contentConfig = JSON.stringify({
    logoUri: resource("canvas-icon.png"),
    pdfModuleUri: resource("vendor/pdfjs/pdf.mjs"),
    pdfWorkerUri: resource("vendor/pdfjs/pdf.worker.mjs"),
    pdfAssetsUri: resource("vendor/pdfjs") + "/",
  }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
      img-src ${webview.cspSource} https: http: data: blob: vscode-resource: vscode-webview-resource:;
      style-src ${webview.cspSource} 'unsafe-inline';
      script-src 'nonce-${nonce}' ${webview.cspSource};
      media-src ${webview.cspSource} data: blob:;
      frame-src ${webview.cspSource} https: http: blob:;
      worker-src ${webview.cspSource} blob:;
      connect-src ${webview.cspSource} data: blob: vscode-resource: vscode-webview-resource:;" />
  <link rel="stylesheet" href="${styleUri}">
  <link rel="stylesheet" href="${resource("content-features.css")}">
  <link rel="stylesheet" href="${resource("workspace-features.css")}">
  <title>Obsidian Canvas</title>
</head>
<body>
  <div id="status"></div>
  <div id="viewport">
    <div id="stage">
      <div id="groups"></div>
      <svg id="edges" aria-hidden="true"></svg>
      <div id="nodes"></div>
      <svg id="snap-guides" aria-hidden="true"></svg>
    </div>
  </div>
  <script nonce="${nonce}" src="${syncUri}"></script>
  <script nonce="${nonce}" src="${snappingUri}"></script>
  <script nonce="${nonce}">window.CanvasContentConfig=${contentConfig};</script>
  <script nonce="${nonce}" src="${resource("content-features.js")}"></script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
  <script nonce="${nonce}" src="${resource("canvas-controls.js")}"></script>
  <script nonce="${nonce}" src="${resource("workspace-features.js")}"></script>
</body>
</html>`;
}
