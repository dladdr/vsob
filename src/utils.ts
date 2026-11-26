import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/** Generate a random nonce for webview CSP. */
export function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

/** Image file extensions we support rendering inline. */
const IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg',
]);

export function isImageFile(filename: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

export function getImageMime(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

export function fsExists(filePath: string): boolean {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

export function escapeGlob(value: string): string {
  return value.replace(/([\\{}()[\]*?])/g, '[$1]');
}

/** Try to read a file as a text document, falling back to raw fs read. */
export async function readTextFile(uri: vscode.Uri): Promise<string> {
  try {
    const doc = await vscode.workspace.openTextDocument(uri);
    return doc.getText();
  } catch {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(bytes).toString('utf8');
  }
}

export interface ResolveResult {
  uri: vscode.Uri | null;
  tried: string[];
}

/**
 * Resolve a file reference from a canvas node to an actual URI.
 * Searches: relative to canvas dir → workspace roots → global find.
 */
export async function resolveFileUri(
  baseDir: string,
  filePath: string,
  workspaceFolders: readonly vscode.WorkspaceFolder[],
): Promise<ResolveResult> {
  const normalized = path.normalize(filePath);
  const tried: string[] = [];

  // 1. Relative to canvas file directory
  const localPath = path.resolve(baseDir, normalized);
  tried.push(localPath);
  if (fsExists(localPath)) {
    return { uri: vscode.Uri.file(localPath), tried };
  }

  // 2. Relative to workspace roots
  for (const folder of workspaceFolders) {
    const candidate = path.resolve(folder.uri.fsPath, normalized);
    tried.push(candidate);
    if (fsExists(candidate)) {
      return { uri: vscode.Uri.file(candidate), tried };
    }
  }

  // 3. Global workspace search by basename
  const basename = path.basename(normalized);
  if (basename && workspaceFolders.length > 0) {
    try {
      const globName = escapeGlob(basename);
      const matches = await vscode.workspace.findFiles(
        `**/${globName}`,
        '**/{.git,node_modules}/**',
        1,
      );
      if (matches.length > 0) {
        tried.push(matches[0].fsPath);
        return { uri: matches[0], tried };
      }
    } catch {
      // ignore
    }
  }

  return { uri: null, tried };
}
