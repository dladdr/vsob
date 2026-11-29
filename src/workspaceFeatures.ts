import * as path from "path";
import * as vscode from "vscode";
import { CanvasData, CanvasNode } from "./types";

export function canvasSettings(uri?: vscode.Uri): Record<string, unknown> {
  const config = vscode.workspace.getConfiguration("obsidianCanvas", uri);
  const defaults: Record<string, unknown> = {
    readOnly: false,
    showLabels: true,
    wheelBehavior: "pan",
    newFileLocation: "",
    modifierKey: "platform",
    vaultRoot: "",
    grid: false,
    gridSize: 20,
    snapping: true,
    dragModifier: "alt",
    newCanvasLocation: "",
    contentZoomThreshold: 0,
  };
  return Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [
      key,
      config.get(key, fallback),
    ]),
  );
}

export function referenceRoot(document: vscode.TextDocument): string {
  const configured = vscode.workspace
    .getConfiguration("obsidianCanvas", document.uri)
    .get<string>("vaultRoot", "");
  const workspace = vscode.workspace.getWorkspaceFolder?.(document.uri)?.uri
    .fsPath;
  return configured
    ? path.resolve(workspace || path.dirname(document.uri.fsPath), configured)
    : workspace || path.dirname(document.uri.fsPath);
}

function currentData(document: vscode.TextDocument): CanvasData {
  const value = JSON.parse(document.getText().trim() || "{}");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Open a valid canvas first.");
  return value;
}

function writable(document: vscode.TextDocument): void {
  if (
    vscode.workspace
      .getConfiguration("obsidianCanvas", document.uri)
      .get("readOnly", false)
  )
    throw new Error("Canvas is read-only.");
}

/** File writes use one WorkspaceEdit so creates and edits participate in VS Code undo. */
export async function workspaceAction(
  document: vscode.TextDocument,
  message: any,
): Promise<Record<string, unknown>> {
  const action = message.action;
  if (action !== "exportPNG" && action !== "refresh") writable(document);
  const root = referenceRoot(document);
  const toReference = (uri: vscode.Uri): string =>
    path.relative(root, uri.fsPath).split(path.sep).join("/");
  const fileNode = (uri: vscode.Uri, index: number): CanvasNode => ({
    id: `import-${Date.now()}-${index}`,
    type: "file",
    file: toReference(uri),
    x: (index % 4) * 340,
    y: Math.floor(index / 4) * 260,
    width: 300,
    height: 220,
  });
  // Share the same bounded traversal for folder picker and Explorer drops.
  const collectFiles = async (roots: vscode.Uri[]): Promise<vscode.Uri[]> => {
    const files = new Map<string, vscode.Uri>();
    const visited = new Set<string>();
    const walk = async (uri: vscode.Uri): Promise<void> => {
      if (visited.has(uri.toString())) return;
      visited.add(uri.toString());
      const kind = (await vscode.workspace.fs.stat(uri)).type;
      if (kind & vscode.FileType.SymbolicLink) return;
      if (kind & vscode.FileType.Directory) {
        for (const [name] of await vscode.workspace.fs.readDirectory(uri)) {
          if (name.startsWith(".") || name === "node_modules") continue;
          await walk(vscode.Uri.joinPath(uri, name));
        }
      } else if (kind & vscode.FileType.File) {
        files.set(uri.toString(), uri);
        if (files.size > 2000)
          throw new Error("Folder contains more than 2,000 files. Import a smaller folder.");
      }
    };
    for (const uri of roots) await walk(uri);
    return [...files.values()];
  };
  if (action === "pickBackground") {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      defaultUri: vscode.Uri.file(root),
      filters: {
        Images: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"],
      },
      openLabel: "Set group background",
    });
    return selected?.length
      ? { background: toReference(selected[0]) }
      : { cancelled: true };
  }
  if (action === "pickFiles" || action === "swapFile") {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: action !== "swapFile",
      defaultUri: vscode.Uri.file(root),
      openLabel: action === "swapFile" ? "Replace reference" : "Add to canvas",
    });
    return { nodes: (selected || []).map(fileNode), nodeId: message.nodeId };
  }
  if (action === "importFolder") {
    const folders = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      defaultUri: vscode.Uri.file(root),
      openLabel: "Import folder",
    });
    if (!folders?.length) return { nodes: [] };
    const files = await collectFiles(folders);
    const nodes = files.map(fileNode);
    if (nodes.length)
      nodes.unshift({
        id: `folder-${Date.now()}`,
        type: "group",
        label: path.basename(folders[0].fsPath),
        x: -30,
        y: -50,
        width: Math.min(4, files.length) * 340 + 20,
        height: Math.ceil(files.length / 4) * 260 + 60,
      });
    return { nodes };
  }
  if (action === "importDroppedFile") {
    if (typeof message.name !== "string" || typeof message.bytes !== "string")
      throw new Error("Invalid dropped file.");
    const bytes = Buffer.from(message.bytes, "base64");
    if (bytes.length > 100 * 1024 * 1024)
      throw new Error("Dropped file exceeds 100 MB.");
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(root, path.basename(message.name))),
      saveLabel: "Import dropped file",
    });
    if (!target) return { nodes: [] };
    // A drop never overwrites an existing workspace file.
    try {
      await vscode.workspace.fs.stat(target);
      throw new Error("File already exists. Choose another name.");
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("File already"))
        throw error;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(target, { overwrite: false });
    if (!(await vscode.workspace.applyEdit(edit)))
      throw new Error("Unable to create imported file.");
    await vscode.workspace.fs.writeFile(target, bytes);
    return { nodes: [fileNode(target, 0)] };
  }
  if (action === "dropFiles") {
    const values = Array.isArray(message.uris) ? message.uris : [];
    const uris = values
      .filter((value: unknown) => typeof value === "string")
      .map((value: string) => vscode.Uri.parse(value))
      .filter((uri: vscode.Uri) => uri.scheme === "file");
    const files = await collectFiles(uris);
    return { nodes: files.map(fileNode) };
  }
  if (action === "refresh") return { refresh: true };
  if (action === "createNote") {
    const data = currentData(document);
    const node = data.nodes?.find(
      (item) => item.id === message.nodeId && item.type === "text",
    );
    if (!node) throw new Error("Select a text card to convert.");
    const config = vscode.workspace.getConfiguration(
      "obsidianCanvas",
      document.uri,
    );
    const directory = path.resolve(
      root,
      config.get<string>("newFileLocation", ""),
    );
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(directory, "Untitled.md")),
      filters: { Markdown: ["md"] },
      saveLabel: "Convert card to note",
    });
    if (!target) return { cancelled: true };
    // Re-read after the dialog: an external edit must never be converted silently.
    const latest = currentData(document).nodes?.find(
      (item) => item.id === node.id,
    );
    if (!latest || latest.text !== node.text)
      throw new Error("The card changed while choosing a file. Try again.");
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(target, { overwrite: false });
    edit.insert(target, new vscode.Position(0, 0), node.text || "");
    if (!(await vscode.workspace.applyEdit(edit)))
      throw new Error("Unable to create note. The target may already exist.");
    const created = await vscode.workspace.openTextDocument(target);
    if (!(await created.save()))
      throw new Error("Unable to save the new note. The original text card was kept; the new note remains open for recovery.");
    return {
      nodeId: node.id,
      file: toReference(target),
      text: node.text || "",
    };
  }
  if (action === "exportPNG") {
    if (
      typeof message.data !== "string" ||
      !message.data.startsWith("data:image/png;base64,")
    )
      throw new Error("Invalid PNG export.");
    const bytes = Buffer.from(
      message.data.slice("data:image/png;base64,".length),
      "base64",
    );
    if (
      bytes.length > 100 * 1024 * 1024 ||
      bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
    )
      throw new Error("Invalid or oversized PNG export.");
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(
        document.uri.fsPath.replace(/\.canvas$/i, "") + ".png",
      ),
      filters: { PNG: ["png"] },
      saveLabel: "Export PNG",
    });
    if (!target) return { cancelled: true };
    await vscode.workspace.fs.writeFile(target, bytes);
    return { saved: target.fsPath };
  }
  throw new Error("Unknown workspace action.");
}

export async function editEmbeddedFile(
  document: vscode.TextDocument,
  message: any,
  referencedPaths: Set<string>,
): Promise<Record<string, unknown>> {
  writable(document);
  if (typeof message.path !== "string" || !referencedPaths.has(message.path))
    throw new Error("File is not referenced by this canvas.");
  if (
    typeof message.text !== "string" ||
    typeof message.originalText !== "string"
  )
    throw new Error("Missing file revision.");
  const uri = vscode.Uri.file(message.path);
  const target = await vscode.workspace.openTextDocument(uri);
  if (
    target.getText() !== message.originalText ||
    (typeof message.baseVersion === "number" &&
      target.version !== message.baseVersion)
  )
    throw new Error(
      "This note changed elsewhere. Refresh the card before editing again. Your text has been kept.",
    );
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(0, 0, target.lineCount, 0), message.text);
  if (!(await vscode.workspace.applyEdit(edit)))
    throw new Error("Unable to update note.");
  if (!(await target.save()))
    throw new Error(
      "The note was updated in its editor buffer but could not be saved to disk. Your draft is kept; save the note from its editor before retrying.",
    );
  return { version: target.version };
}

/** Accept only declared preferences, validating webview values before configuration writes. */
export async function updateCanvasSettings(
  document: vscode.TextDocument,
  input: unknown,
): Promise<void> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid canvas preferences.");
  const config = vscode.workspace.getConfiguration(
    "obsidianCanvas",
    document.uri,
  );
  const validators: Record<string, (value: unknown) => boolean> = {
    readOnly: (value) => typeof value === "boolean",
    snapping: (value) => typeof value === "boolean",
    grid: (value) => typeof value === "boolean",
    showLabels: (value) => typeof value === "boolean",
    gridSize: (value) =>
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 2 &&
      value <= 200,
    contentZoomThreshold: (value) =>
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 2,
    wheelBehavior: (value) => value === "pan" || value === "zoom",
    dragModifier: (value) => ["alt", "ctrl", "meta"].includes(String(value)),
    modifierKey: (value) =>
      ["platform", "ctrl", "meta", "alt"].includes(String(value)),
    newFileLocation: (value) => typeof value === "string",
    newCanvasLocation: (value) => typeof value === "string",
    vaultRoot: (value) => typeof value === "string",
  };
  const entries = Object.entries(input);
  for (const [key, value] of entries)
    if (
      !Object.prototype.hasOwnProperty.call(validators, key) ||
      !validators[key](value)
    )
      throw new Error(`Invalid preference: ${key}`);
  for (const [key, value] of entries) {
    const scope = config.inspect(key);
    const target =
      scope?.workspaceFolderValue !== undefined
        ? vscode.ConfigurationTarget.WorkspaceFolder
        : scope?.workspaceValue !== undefined ||
            vscode.workspace.workspaceFolders?.length
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
    await config.update(key, value, target);
  }
}
