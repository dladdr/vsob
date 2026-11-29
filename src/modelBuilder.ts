import * as path from "path";
import * as vscode from "vscode";
import { CanvasData, CanvasModel, EnrichedNode } from "./types";
import {
  escapeHtml,
  mediaKind,
  sliceSubpath,
  evaluateExpression,
  matchesFilter,
  BaseFile,
  summarizeValues,
  listSubpaths,
  markdownCodeMask,
} from "./contentModel";
import {
  getImageMime,
  isImageFile,
  readTextFile,
  resolveFileUri,
} from "./utils";

interface Dependencies {
  files: Set<string>;
  roots: Set<string>;
}
function recordDependency(
  dependencies: Dependencies,
  resolved: { uri: vscode.Uri | null; tried?: string[] },
) {
  for (const file of resolved.tried || []) dependencies.files.add(file);
  if (resolved.uri) dependencies.files.add(resolved.uri.fsPath);
}

let markdownApiPromise: Thenable<unknown> | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate before rendering or enriching; malformed input must never become editable state. */
export function canvasValidationError(value: unknown): string | undefined {
  if (!isRecord(value)) return "Canvas must be a JSON object";
  if (value.nodes !== undefined && !Array.isArray(value.nodes))
    return "Canvas nodes must be an array";
  if (value.edges !== undefined && !Array.isArray(value.edges))
    return "Canvas edges must be an array";

  const nodeIds = new Set<string>();
  for (const [index, node] of ((value.nodes ?? []) as unknown[]).entries()) {
    const name = `Canvas node ${index + 1}`;
    if (!isRecord(node)) return `${name} must be an object`;
    if (typeof node.id !== "string" || !node.id || nodeIds.has(node.id))
      return `${name} must have a unique nonempty id`;
    nodeIds.add(node.id);
    if (!["text", "file", "link", "group"].includes(node.type as string))
      return `${name} has an unsupported type`;
    for (const key of ["x", "y", "width", "height"]) {
      if (typeof node[key] !== "number" || !Number.isFinite(node[key]))
        return `${name} ${key} must be a finite number`;
    }
    if ((node.width as number) <= 0 || (node.height as number) <= 0)
      return `${name} dimensions must be positive`;
    const contentKey = { text: "text", file: "file", link: "url" }[
      node.type as "text" | "file" | "link"
    ];
    if (contentKey && typeof node[contentKey] !== "string")
      return `${name} ${contentKey} must be a string`;
    for (const key of ["label", "color", "subpath", "background"]) {
      if (node[key] !== undefined && typeof node[key] !== "string")
        return `${name} ${key} must be a string`;
    }
    if (
      node.backgroundStyle !== undefined &&
      !["cover", "ratio", "repeat"].includes(node.backgroundStyle as string)
    ) {
      return `${name} has an invalid backgroundStyle`;
    }
  }
  const edgeIds = new Set<string>();
  for (const [index, edge] of ((value.edges ?? []) as unknown[]).entries()) {
    const name = `Canvas edge ${index + 1}`;
    if (!isRecord(edge)) return `${name} must be an object`;
    if (typeof edge.id !== "string" || !edge.id || edgeIds.has(edge.id))
      return `${name} must have a unique nonempty id`;
    edgeIds.add(edge.id);
    for (const key of ["fromNode", "toNode"]) {
      if (typeof edge[key] !== "string" || !nodeIds.has(edge[key] as string))
        return `${name} ${key} must reference an existing node`;
    }
    for (const key of ["fromSide", "toSide"]) {
      if (
        edge[key] !== undefined &&
        !["top", "bottom", "left", "right"].includes(edge[key] as string)
      )
        return `${name} has an invalid ${key}`;
    }
    for (const key of ["fromEnd", "toEnd"]) {
      if (
        edge[key] !== undefined &&
        !["none", "arrow"].includes(edge[key] as string)
      )
        return `${name} has an invalid ${key}`;
    }
    for (const key of ["label", "text", "color"]) {
      if (edge[key] !== undefined && typeof edge[key] !== "string")
        return `${name} ${key} must be a string`;
    }
  }
  return undefined;
}

async function renderMarkdownHtml(text: string): Promise<string | null> {
  try {
    const rendered = await vscode.commands.executeCommand<string>(
      "markdown.api.render",
      text,
    );
    if (typeof rendered === "string") return rendered;
  } catch {
    // fallback below
  }

  try {
    if (!markdownApiPromise) {
      const ext = vscode.extensions.getExtension(
        "vscode.markdown-language-features",
      );
      if (ext) {
        markdownApiPromise = ext.activate();
      }
    }
    await markdownApiPromise;
    const retried = await vscode.commands.executeCommand<string>(
      "markdown.api.render",
      text,
    );
    if (typeof retried === "string") return retried;
    const api = (await markdownApiPromise) as
      { renderMarkdown?: (text: string) => Promise<string> } | undefined;
    if (api && typeof api.renderMarkdown === "function") {
      const rendered = await api.renderMarkdown(text);
      if (typeof rendered === "string") return rendered;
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
    data = JSON.parse(raw.trim() || "{}") as CanvasData;
  } catch {
    return { error: "Invalid JSON", raw };
  }

  const validationError = canvasValidationError(data);
  if (validationError) return { error: validationError, raw };
  const sourceData = JSON.parse(JSON.stringify(data)) as CanvasData;

  const baseDir = path.dirname(document.uri.fsPath);
  const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
  const dependencies: Dependencies = { files: new Set(), roots: new Set() };

  if (Array.isArray(data.nodes)) {
    data.nodes = await Promise.all(
      data.nodes.map((node) =>
        enrichNode(
          node as EnrichedNode,
          baseDir,
          workspaceFolders,
          dependencies,
          document.uri,
          webview,
        ),
      ),
    );
  }

  return {
    data,
    sourceData,
    dependencies: [...dependencies.files],
    watchRoots: [...dependencies.roots],
  };
}

async function enrichNode(
  node: EnrichedNode,
  baseDir: string,
  workspaceFolders: readonly vscode.WorkspaceFolder[],
  dependencies: Dependencies,
  resolutionScope: vscode.Uri,
  webview?: vscode.Webview,
): Promise<EnrichedNode> {
  if (node.type === "group" && typeof node.background === "string") {
    const background = await resolveFileUri(
      baseDir,
      node.background,
      workspaceFolders,
      resolutionScope,
    );
    recordDependency(dependencies, background);
    if (background.uri && isImageFile(node.background)) {
      try {
        const bytes = await vscode.workspace.fs.readFile(background.uri);
        node._backgroundUri = `data:${getImageMime(node.background)};base64,${Buffer.from(bytes).toString("base64")}`;
      } catch {
        node._fileError = "Failed to read group background";
      }
    }
    return node;
  }
  if (node.type === "text") {
    if (typeof node.text === "string" && /!?\[\[/.test(node.text)) {
      try {
        node._contentHtml = await renderVaultMarkdown(
          node.text,
          baseDir,
          workspaceFolders,
          webview,
          new Set(),
          dependencies,
          resolutionScope,
        );
      } catch {
        /* An unreadable transclusion must not prevent the parent canvas from opening. */
      }
    }
    return node;
  }
  if (node.type !== "file" || typeof node.file !== "string") return node;

  const resolved = await resolveFileUri(
    baseDir,
    node.file,
    workspaceFolders,
    resolutionScope,
  );
  recordDependency(dependencies, resolved);
  if (resolved.uri) {
    node._filePath = resolved.uri.fsPath;
    if (webview) {
      node._fileUri = webview.asWebviewUri(resolved.uri).toString();
    }
  }
  if (resolved.tried) {
    node._debugSearch = resolved.tried;
  }

  const kind = mediaKind(node.file);
  node._mediaKind = kind;
  if (resolved.uri && ["audio", "video", "pdf"].includes(kind)) {
    if (webview) node._mediaUri = webview.asWebviewUri(resolved.uri).toString();
    else node._mediaUri = resolved.uri.toString();
    return node;
  }

  // Image files
  if (isImageFile(node.file)) {
    node._isImage = true;
    if (resolved.uri) {
      try {
        const bytes = await vscode.workspace.fs.readFile(resolved.uri);
        const base64 = Buffer.from(bytes).toString("base64");
        const mime = getImageMime(node.file);
        node._imageDataUri = `data:${mime};base64,${base64}`;
        node._imageMeta = { mime, bytes: bytes.length };
      } catch {
        node._fileError = "Failed to read image";
      }
    } else {
      node._fileError = "Image not found";
    }
    return node;
  }

  // Text-based files
  if (!resolved.uri) {
    node._fileError = "File not found";
    return node;
  }

  try {
    const text = await readTextFile(resolved.uri);
    const lower = node.file.toLowerCase();
    node._originalFileText = text;
    const openDoc = vscode.workspace.textDocuments?.find(
      (d) => d.uri.fsPath === resolved.uri!.fsPath,
    );
    if (openDoc) node._fileVersion = openDoc.version;

    if (lower.endsWith(".canvas")) {
      node._isCanvas = true;
      try {
        const cleaned = text.trim();
        const nested = JSON.parse(cleaned || "{}") as CanvasData;
        const validationError = canvasValidationError(nested);
        if (validationError) throw new Error(validationError);
        node._canvasData = nested;
        node._fileText = cleaned;
      } catch {
        node._canvasError = "Invalid canvas";
        node._fileText = text;
      }
    } else {
      node._fileText = text;
    }

    if (lower.endsWith(".md")) {
      const slice = sliceSubpath(text, node.subpath);
      node._subpathFound = slice.found;
      node._subpathOptions = listSubpaths(text);
      node._subpathStart = slice.start;
      node._subpathEnd = slice.end;
      node._fileEditText = text.slice(slice.start, slice.end);
      node._fileText = slice.text;
      node._fileHtml = await renderVaultMarkdown(
        slice.text,
        path.dirname(resolved.uri.fsPath),
        workspaceFolders,
        webview,
        new Set([resolved.uri.fsPath]),
        dependencies,
        resolutionScope,
      );
    }
    if (lower.endsWith(".base"))
      node._baseData = await buildBase(
        text,
        baseDir,
        workspaceFolders,
        node.subpath,
        dependencies,
        resolutionScope,
      );
  } catch {
    node._fileError = "Failed to read file";
  }

  return node;
}

async function renderVaultMarkdown(
  text: string,
  baseDir: string,
  folders: readonly vscode.WorkspaceFolder[],
  webview: vscode.Webview | undefined,
  seen: Set<string>,
  dependencies: Dependencies,
  resolutionScope: vscode.Uri,
): Promise<string | null> {
  const replacements: string[] = [];
  let replacementPrefix = "CANVASREPLACEMENT";
  while (text.includes(replacementPrefix)) replacementPrefix += "X";
  let transformed = "";
  let end = 0;
  const codeMask = markdownCodeMask(text);
  for (const match of text.matchAll(/(!?)\[\[([^\]]+)\]\]/g)) {
    if (codeMask[match.index!]) continue;
    let escapes = 0;
    for (
      let index = match.index! - 1;
      index >= 0 && text[index] === "\\";
      index--
    )
      escapes++;
    if (escapes % 2) continue;
    transformed += text.slice(end, match.index);
    end = match.index! + match[0].length;
    const [destination, label] = match[2].split("|");
    const hash = destination.indexOf("#");
    const reference = hash < 0 ? destination : destination.slice(0, hash);
    const subpath = hash < 0 ? "" : destination.slice(hash);
    const target = reference || [...seen].at(-1) || "";
    let resolved = await resolveFileUri(
      baseDir,
      target,
      folders,
      resolutionScope,
    );
    recordDependency(dependencies, resolved);
    if (!resolved.uri && !path.extname(target))
      resolved = await resolveFileUri(
        baseDir,
        target + ".md",
        folders,
        resolutionScope,
      );
    recordDependency(dependencies, resolved);
    if (!resolved.uri)
      for (const folder of folders) dependencies.roots.add(folder.uri.fsPath);
    let html: string;
    if (!resolved.uri)
      html = `<span class="canvas-missing-link" title="File not found">${escapeHtml(label || destination)}</span>`;
    else if (!match[1])
      html = `<a href="#" data-canvas-file="${escapeHtml(resolved.uri.fsPath)}" data-subpath="${escapeHtml(subpath)}">${escapeHtml(label || destination)}</a>`;
    else if (seen.has(resolved.uri.fsPath) || seen.size >= 5)
      html = `<a href="#" data-canvas-file="${escapeHtml(resolved.uri.fsPath)}">${escapeHtml(destination)} (recursive embed)</a>`;
    else {
      const kind = mediaKind(resolved.uri.fsPath);
      if (kind === "image") {
        const bytes = await vscode.workspace.fs.readFile(resolved.uri);
        const dims = /^(\d+)(?:x(\d+))?$/.exec(label || "");
        html = `<img alt="${escapeHtml(destination)}" src="data:${getImageMime(target)};base64,${Buffer.from(bytes).toString("base64")}"${dims ? ` width="${dims[1]}"${dims[2] ? ` height="${dims[2]}"` : ""}` : ""}>`;
      } else if (kind === "markdown" || kind === "text") {
        const source = await readTextFile(resolved.uri);
        const slice = sliceSubpath(source, subpath);
        const nested = await renderVaultMarkdown(
          slice.text,
          path.dirname(resolved.uri.fsPath),
          folders,
          webview,
          new Set([...seen, resolved.uri.fsPath]),
          dependencies,
          resolutionScope,
        );
        html = `<section class="canvas-transclusion">${nested || `<pre>${escapeHtml(slice.text)}</pre>`}</section>`;
      } else if (
        (kind === "audio" || kind === "video" || kind === "pdf") &&
        webview
      ) {
        const uri = webview.asWebviewUri(resolved.uri).toString();
        html =
          kind === "pdf"
            ? `<section class="canvas-inline-pdf" data-canvas-pdf="${escapeHtml(uri)}" data-subpath="${escapeHtml(subpath)}"></section>`
            : `<${kind} controls preload="metadata" class="canvas-rich-interactive canvas-inline-media" src="${escapeHtml(uri)}"></${kind}>`;
      } else
        html = `<a href="#" data-canvas-file="${escapeHtml(resolved.uri.fsPath)}" data-subpath="${escapeHtml(subpath)}">${escapeHtml(destination)}</a>`;
    }
    const token = `${replacementPrefix}${replacements.length}END`;
    replacements.push(html);
    transformed += token;
  }
  transformed += text.slice(end);
  const rendered = await renderMarkdownHtml(transformed);
  if (!rendered && !replacements.length) return null;
  let html =
    rendered ||
    `<div class="canvas-plain-markdown">${escapeHtml(transformed).replace(/\n/g, "<br>")}</div>`;
  replacements.forEach((value, index) => {
    html = html.replace(`${replacementPrefix}${index}END`, value);
  });
  return html;
}

async function buildBase(
  text: string,
  baseDir: string,
  folders: readonly vscode.WorkspaceFolder[],
  subpath: string | undefined,
  dependencies: Dependencies,
  resolutionScope: vscode.Uri,
): Promise<unknown> {
  try {
    const yaml = require("./vendor/yaml.cjs") as typeof import("yaml");
    const base = yaml.parse(text) || {};
    if (typeof base !== "object" || Array.isArray(base))
      throw new Error("Base must be a YAML object");
    if (base.views !== undefined && !Array.isArray(base.views))
      throw new Error("Base views must be a list");
    const originDir = path.dirname(resolutionScope.fsPath);
    let vaultRoot =
      folders
        .filter(
          (f) =>
            originDir === f.uri.fsPath ||
            originDir.startsWith(f.uri.fsPath + path.sep),
        )
        .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0]?.uri
        .fsPath || baseDir;
    const containingRoot = vaultRoot;
    try {
      const configured = vscode.workspace
        .getConfiguration("obsidianCanvas", resolutionScope)
        .get<string>("vaultRoot", "");
      if (configured)
        vaultRoot = path.isAbsolute(configured)
          ? configured
          : path.resolve(containingRoot, configured);
    } catch {
      /* Test hosts may omit configuration. */
    }
    const uris = await vscode.workspace.findFiles(
      new vscode.RelativePattern(vscode.Uri.file(vaultRoot), "**/*"),
      "**/{.git,node_modules,.obsidian}/**",
    );
    dependencies.roots.add(vaultRoot);
    const rows: BaseFile[] = [];
    const absolutePaths = new Map<string, string>();
    for (const uri of uris) {
      const relativeCheck = path.relative(vaultRoot, uri.fsPath);
      if (
        relativeCheck === ".." ||
        relativeCheck.startsWith(".." + path.sep) ||
        path.isAbsolute(relativeCheck)
      )
        continue;
      const root = vaultRoot;
      const relative = path
        .relative(root, uri.fsPath)
        .split(path.sep)
        .join("/");
      absolutePaths.set(relative, uri.fsPath);
      const bytes = await vscode.workspace.fs.stat(uri);
      let note = "";
      let properties: Record<string, unknown> = {};
      if (/\.md$/i.test(uri.fsPath)) {
        note = await readTextFile(uri);
        const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(note);
        if (frontmatter) {
          const parsed = yaml.parse(frontmatter[1]);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
            properties = parsed;
        }
      }
      const tags = [...note.matchAll(/(?:^|\s)#([\w/-]+)/g)].map((m) => m[1]);
      if (Array.isArray(properties.tags))
        tags.push(...properties.tags.map(String));
      if (typeof properties.tags === "string")
        tags.push(...properties.tags.split(/[,\s]+/));
      rows.push({
        path: relative,
        name: path.basename(relative),
        ext: path.extname(relative).slice(1),
        folder: path.posix.dirname(relative),
        size: bytes.size,
        ctime: bytes.ctime,
        mtime: bytes.mtime,
        tags,
        links: [...note.matchAll(/\[\[([^|#\]]+)/g)].map((m) => m[1]),
        properties,
      });
    }
    const formulas = base.formulas || {};
    const views = (
      Array.isArray(base.views) && base.views.length
        ? base.views
        : [{ type: "table", name: "Table" }]
    ).map((view: any) => {
      try {
        const filtered = rows.filter(
          (row) =>
            matchesFilter(base.filters, row, formulas) &&
            matchesFilter(view.filters, row, formulas),
        );
        const order: string[] = Array.isArray(view.order)
          ? view.order
          : ["file.name"];
        const values = (row: BaseFile, property: string) =>
          evaluateExpression(property, row, formulas);
        if (Array.isArray(view.sort))
          filtered.sort((a, b) => {
            for (const sort of view.sort) {
              const av = values(a, sort.property),
                bv = values(b, sort.property);
              const result =
                typeof av === "number" && typeof bv === "number"
                  ? av - bv
                  : String(av ?? "").localeCompare(String(bv ?? ""));
              if (result) return sort.direction === "DESC" ? -result : result;
            }
            return 0;
          });
        return {
          ...view,
          columns: order.map((key) => ({
            key,
            name: base.properties?.[key]?.displayName || key,
          })),
          rows: filtered
            .slice(0, Number(view.limit) || filtered.length)
            .map((row) => ({
              path: absolutePaths.get(row.path),
              groupValue: view.groupBy
                ? values(row, view.groupBy.property)
                : null,
              values: Object.fromEntries(
                order.map((key) => [key, values(row, key)]),
              ),
            })),
          summaries: Object.fromEntries(
            Object.entries(view.summaries || {}).map(([key, name]) => [
              key,
              summarizeValues(
                String(name),
                filtered.map((row) => values(row, key)),
                base.summaries || {},
              ),
            ]),
          ),
          total: filtered.length,
        };
      } catch (error) {
        return { ...view, error: String(error) };
      }
    });
    return { views, activeView: subpath?.replace(/^#/, "") };
  } catch (error) {
    return { error: String(error) };
  }
}
