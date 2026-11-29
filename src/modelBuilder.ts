import * as path from 'path';
import * as vscode from 'vscode';
import { CanvasData, CanvasModel, EnrichedNode } from './types';
import { getImageMime, isImageFile, readTextFile, resolveFileUri } from './utils';

let markdownApiPromise: Thenable<unknown> | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validate before rendering or enriching; malformed input must never become editable state. */
export function canvasValidationError(value: unknown): string | undefined {
  if (!isRecord(value)) return 'Canvas must be a JSON object';
  if (value.nodes !== undefined && !Array.isArray(value.nodes)) return 'Canvas nodes must be an array';
  if (value.edges !== undefined && !Array.isArray(value.edges)) return 'Canvas edges must be an array';

  const nodeIds = new Set<string>();
  for (const [index, node] of ((value.nodes ?? []) as unknown[]).entries()) {
    const name = `Canvas node ${index + 1}`;
    if (!isRecord(node)) return `${name} must be an object`;
    if (typeof node.id !== 'string' || !node.id || nodeIds.has(node.id)) return `${name} must have a unique nonempty id`;
    nodeIds.add(node.id);
    if (!['text', 'file', 'link', 'group'].includes(node.type as string)) return `${name} has an unsupported type`;
    for (const key of ['x', 'y', 'width', 'height']) {
      if (typeof node[key] !== 'number' || !Number.isFinite(node[key])) return `${name} ${key} must be a finite number`;
    }
    if ((node.width as number) <= 0 || (node.height as number) <= 0) return `${name} dimensions must be positive`;
    const contentKey = { text: 'text', file: 'file', link: 'url' }[node.type as 'text' | 'file' | 'link'];
    if (contentKey && typeof node[contentKey] !== 'string') return `${name} ${contentKey} must be a string`;
    for (const key of ['label', 'color', 'subpath', 'background']) {
      if (node[key] !== undefined && typeof node[key] !== 'string') return `${name} ${key} must be a string`;
    }
    if (node.backgroundStyle !== undefined && !['cover', 'ratio', 'repeat'].includes(node.backgroundStyle as string)) {
      return `${name} has an invalid backgroundStyle`;
    }
  }
  const edgeIds = new Set<string>();
  for (const [index, edge] of ((value.edges ?? []) as unknown[]).entries()) {
    const name = `Canvas edge ${index + 1}`;
    if (!isRecord(edge)) return `${name} must be an object`;
    if (typeof edge.id !== 'string' || !edge.id || edgeIds.has(edge.id)) return `${name} must have a unique nonempty id`;
    edgeIds.add(edge.id);
    for (const key of ['fromNode', 'toNode']) {
      if (typeof edge[key] !== 'string' || !nodeIds.has(edge[key] as string)) return `${name} ${key} must reference an existing node`;
    }
    for (const key of ['fromSide', 'toSide']) {
      if (edge[key] !== undefined && !['top', 'bottom', 'left', 'right'].includes(edge[key] as string)) return `${name} has an invalid ${key}`;
    }
    for (const key of ['fromEnd', 'toEnd']) {
      if (edge[key] !== undefined && !['none', 'arrow'].includes(edge[key] as string)) return `${name} has an invalid ${key}`;
    }
    for (const key of ['label', 'text', 'color']) {
      if (edge[key] !== undefined && typeof edge[key] !== 'string') return `${name} ${key} must be a string`;
    }
  }
  return undefined;
}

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
    data = JSON.parse(raw.trim() || '{}') as CanvasData;
  } catch {
    return { error: 'Invalid JSON', raw };
  }

  const validationError = canvasValidationError(data);
  if (validationError) return { error: validationError, raw };
  const sourceData = JSON.parse(JSON.stringify(data)) as CanvasData;

  const baseDir = path.dirname(document.uri.fsPath);
  const workspaceFolders = vscode.workspace.workspaceFolders ?? [];

  if (Array.isArray(data.nodes)) {
    data.nodes = await Promise.all(
      data.nodes.map((node) => enrichNode(node as EnrichedNode, baseDir, workspaceFolders, webview)),
    );
  }

  return { data, sourceData };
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
        const cleaned = text.trim();
        const nested = JSON.parse(cleaned || '{}') as CanvasData;
        const validationError = canvasValidationError(nested);
        if (validationError) throw new Error(validationError);
        node._canvasData = nested;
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
