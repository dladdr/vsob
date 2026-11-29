/**
 * Type definitions for the Obsidian Canvas format and internal enriched model.
 */

// ---------------------------------------------------------------------------
// Obsidian Canvas JSON format
// ---------------------------------------------------------------------------

export type NodeType = 'text' | 'file' | 'link' | 'group';

export type Side = 'left' | 'right' | 'top' | 'bottom';

export type ArrowEnd = 'none' | 'arrow';

/** Obsidian color value – either a palette index ("1"-"6") or a CSS color. */
export type CanvasColor = string;

export interface CanvasNode {
  /** Other JSON Canvas consumers may attach extension properties. */
  [key: string]: unknown;
  id: string;
  type: NodeType;
  x: number;
  y: number;
  width: number;
  height: number;

  /** Text node content */
  text?: string;

  /** File node – workspace-relative path */
  file?: string;

  /** Optional heading/block reference within a file. */
  subpath?: string;

  /** Link node URL */
  url?: string;

  /** Group label */
  label?: string;

  background?: string;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat';

  /** Obsidian color (palette index or CSS) */
  color?: CanvasColor;
}

export interface CanvasEdge {
  [key: string]: unknown;
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  fromEnd?: ArrowEnd;
  toEnd?: ArrowEnd;
  color?: CanvasColor;
  label?: string;
  text?: string;
}

export interface CanvasData {
  [key: string]: unknown;
  nodes?: CanvasNode[];
  edges?: CanvasEdge[];
}

// ---------------------------------------------------------------------------
// Enriched model (extension → webview)
// ---------------------------------------------------------------------------

export interface EnrichedNode extends CanvasNode {
  _mediaKind?: string;
  _mediaUri?: string;
  _backgroundUri?: string;
  _baseData?: unknown;
  _originalFileText?: string;
  _subpathFound?: boolean;
  _fileVersion?: number;
  _filePath?: string;
  _fileUri?: string;
  _fileText?: string;
  _fileHtml?: string | null;
  _fileError?: string;

  _isImage?: boolean;
  _imageDataUri?: string;
  _imageMeta?: { mime: string; bytes: number };

  _isCanvas?: boolean;
  _canvasData?: CanvasData;
  _canvasError?: string;

  _debugSearch?: string[];
}

export interface CanvasModel {
  /** Preview dependencies, kept out of the serializable canvas graph. */
  dependencies?: string[];
  watchRoots?: string[];
  data?: CanvasData & { nodes?: EnrichedNode[] };
  /** Untouched JSON values for lossless round trips of third-party properties. */
  sourceData?: CanvasData;
  error?: string;
  raw?: string;
}

// ---------------------------------------------------------------------------
// Messages between extension host and webview
// ---------------------------------------------------------------------------

export interface RenderMessage {
  type: 'render';
  model: CanvasModel;
}

export interface OpenCanvasMessage {
  type: 'openCanvas';
  path: string;
}

export interface OpenFileMessage {
  type: 'openFile';
  path: string;
  subpath?: string;
}

export interface OpenExternalMessage {
  type: 'openExternal';
  href: string;
}

export interface UpdateCanvasMessage {
  type: 'updateCanvas';
  data: CanvasData;
}

export interface ClipboardCopyMessage {
  type: 'clipboardCopy';
  text: string;
}

export interface ClipboardPasteMessage {
  type: 'clipboardPaste';
}

export interface ClipboardContentMessage {
  type: 'clipboardContent';
  text: string;
}

export type WebviewToExtensionMessage =
  | OpenCanvasMessage
  | OpenFileMessage
  | OpenExternalMessage
  | UpdateCanvasMessage
  | ClipboardCopyMessage
  | ClipboardPasteMessage;
