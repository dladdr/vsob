import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

/** Generate a random nonce for webview CSP. */
export function getNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

/** Image file extensions we support rendering inline. */
const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".svg",
  ".avif",
]);

export function isImageFile(filename: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

const MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

export function getImageMime(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_MAP[ext] ?? "application/octet-stream";
}

export function fsExists(filePath: string): boolean {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

export function escapeGlob(value: string): string {
  return value.replace(/([\\{}()[\]*?])/g, "[$1]");
}

/** Try to read a file as a text document, falling back to raw fs read. */
export async function readTextFile(uri: vscode.Uri): Promise<string> {
  try {
    const doc = await vscode.workspace.openTextDocument(uri);
    return doc.getText();
  } catch {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(bytes).toString("utf8");
  }
}

export interface ResolveResult {
  uri: vscode.Uri | null;
  tried: string[];
}

/**
 * Resolve a file reference from a canvas node to an actual URI.
 * Obsidian file references are vault-relative. Prefer the containing workspace root,
 * using the originating canvas configuration even in transcluded notes. An explicit
 * vault root is authoritative; otherwise try other workspace roots and legacy
 * canvas-relative paths. A basename
 * fallback is safe only when exactly one matching file exists.
 */
export async function resolveFileUri(
  baseDir: string,
  filePath: string,
  workspaceFolders: readonly vscode.WorkspaceFolder[],
  resolutionScope?: vscode.Uri,
): Promise<ResolveResult> {
  const normalized = path.normalize(filePath);
  const tried: string[] = [];

  const scopeDirectory = resolutionScope
    ? path.dirname(resolutionScope.fsPath)
    : baseDir;
  const containingFolder = [...workspaceFolders]
    .filter((folder) => {
      const relative = path.relative(folder.uri.fsPath, scopeDirectory);
      return relative === "" ||
        (!relative.startsWith(`..${path.sep}`) &&
          relative !== ".." &&
          !path.isAbsolute(relative));
    })
    .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0];
  let configuredRoot = "";
  try {
    configuredRoot = vscode.workspace
      .getConfiguration("obsidianCanvas", resolutionScope || vscode.Uri.file(baseDir))
      .get<string>("vaultRoot", "");
  } catch {
    /* Older mocks and hosts. */
  }
  if (configuredRoot) {
    const root = path.isAbsolute(configuredRoot)
      ? configuredRoot
      : path.resolve(
          containingFolder?.uri.fsPath || scopeDirectory,
          configuredRoot,
        );
    const candidate = path.resolve(root, normalized);
    tried.push(candidate);
    if (fsExists(candidate)) return { uri: vscode.Uri.file(candidate), tried };
    // An explicit vault is authoritative. A similarly named file in another
    // workspace must never be shown or edited in place of a missing vault note.
    return { uri: null, tried };
  }

  const folders = [...workspaceFolders].sort((a, b) => {
    const score = (folder: vscode.WorkspaceFolder): number => {
      const relative = path.relative(folder.uri.fsPath, baseDir);
      return relative === "" ||
        (!relative.startsWith(`..${path.sep}`) &&
          relative !== ".." &&
          !path.isAbsolute(relative))
        ? folder.uri.fsPath.length
        : -1;
    };
    return score(b) - score(a);
  });

  for (const folder of folders) {
    const candidate = path.resolve(folder.uri.fsPath, normalized);
    tried.push(candidate);
    if (fsExists(candidate)) {
      return { uri: vscode.Uri.file(candidate), tried };
    }
  }

  const localPath = path.resolve(baseDir, normalized);
  if (!tried.includes(localPath)) {
    tried.push(localPath);
    if (fsExists(localPath)) return { uri: vscode.Uri.file(localPath), tried };
  }

  // 3. Global workspace search by basename
  const basename = path.basename(normalized);
  if (basename && workspaceFolders.length > 0) {
    try {
      const globName = escapeGlob(basename);
      const matches = await vscode.workspace.findFiles(
        `**/${globName}`,
        "**/{.git,node_modules}/**",
        2,
      );
      tried.push(...matches.map((match) => match.fsPath));
      if (matches.length === 1) {
        return { uri: matches[0], tried };
      }
    } catch {
      // ignore
    }
  }

  return { uri: null, tried };
}
