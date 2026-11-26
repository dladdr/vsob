import * as path from 'path';
import * as vscode from 'vscode';
import { CanvasData, CanvasModel, EnrichedNode } from './types';
import { getImageMime, isImageFile, readTextFile, resolveFileUri } from './utils';

let markdownApiPromise: Thenable<unknown> | undefined;

async function renderMarkdownHtml(text: string): Promise<string | null> {
  try {
    const rendered = await vscode.commands.executeCommand<string>('markdown.api.render', text);
    if (typeof rendered === 'string') return rendered;
  } catch {
    // fallback below
  }

  try {
    if (!markdownApiPromise) {
      const ext = vscode.extensions.getExtension('vscode.markdown-language-features');
      if (ext) {
        markdownApiPromise = ext.activate();
      }
    }
    const api = (await markdownApiPromise) as { renderMarkdown?: (text: string) => Promise<string> } | undefined;
    if (api && typeof api.renderMarkdown === 'function') {
      const rendered = await api.renderMarkdown(text);
      if (typeof rendered === 'string') return rendered;
    }
  } catch {
    // ignore
  }

  return null;
}

/**
 * Build the enriched canvas model from a text document.
 * Resolves file references, loads images as data URIs, and reads text previews.
 */
export async function buildModel(
  document: vscode.TextDocument,
  webview?: vscode.Webview,
): Promise<CanvasModel> {
  const raw = document.getText();
  let data: CanvasData;

  try {
    data = JSON.parse(raw) as CanvasData;
  } catch {
    return { error: 'Invalid JSON', raw };
  }

  const baseDir = path.dirname(document.uri.fsPath);
  const workspaceFolders = vscode.workspace.workspaceFolders ?? [];

  if (Array.isArray(data.nodes)) {
    data.nodes = await Promise.all(
      data.nodes.map((node) => enrichNode(node as EnrichedNode, baseDir, workspaceFolders, webview)),
    );
  }

  return { data };
}

async function enrichNode(
  node: EnrichedNode,
  baseDir: string,
  workspaceFolders: readonly vscode.WorkspaceFolder[],
  webview?: vscode.Webview,
): Promise<EnrichedNode> {
  if (node.type !== 'file' || typeof node.file !== 'string') {
    return node;
  }

  const resolved = await resolveFileUri(baseDir, node.file, workspaceFolders);
  if (resolved.uri) {
    node._filePath = resolved.uri.fsPath;
    if (webview) {
      node._fileUri = webview.asWebviewUri(resolved.uri).toString();
    }
  }
  if (resolved.tried) {
    node._debugSearch = resolved.tried;
  }

  // Image files
  if (isImageFile(node.file)) {
    node._isImage = true;
    if (resolved.uri) {
      try {
        const bytes = await vscode.workspace.fs.readFile(resolved.uri);
        const base64 = Buffer.from(bytes).toString('base64');
        const mime = getImageMime(node.file);
        node._imageDataUri = `data:${mime};base64,${base64}`;
        node._imageMeta = { mime, bytes: bytes.length };
      } catch {
        node._fileError = 'Failed to read image';
      }
    } else {
      node._fileError = 'Image not found';
    }
    return node;
  }

  // Text-based files
  if (!resolved.uri) {
    node._fileError = 'File not found';
    return node;
  }

  try {
    const text = await readTextFile(resolved.uri);
    const lower = node.file.toLowerCase();

    if (lower.endsWith('.canvas')) {
      node._isCanvas = true;
      try {
        const cleaned = text.replace(/^\uFEFF/, '').trimStart();
        node._canvasData = JSON.parse(cleaned) as CanvasData;
        node._fileText = cleaned;
      } catch {
        node._canvasError = 'Invalid canvas';
        node._fileText = text;
      }
    } else {
      node._fileText = text;
    }

    if (lower.endsWith('.md')) {
      node._fileHtml = await renderMarkdownHtml(text);
    }
  } catch {
    node._fileError = 'Failed to read file';
  }

  return node;
}
