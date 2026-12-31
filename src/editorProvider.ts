import * as path from 'path';
import * as vscode from 'vscode';
import { CanvasData, WebviewToExtensionMessage } from './types';
import { buildModel, canvasValidationError } from './modelBuilder';
import { getWebviewHtml } from './webviewHtml';
import { sliceSubpath } from './contentModel';
import { canvasSettings, workspaceAction, editEmbeddedFile, updateCanvasSettings, referenceRoot } from './workspaceFeatures';

export class ObsidianCanvasEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'obsidian.canvas';

  private readonly panels = new Map<vscode.WebviewPanel, vscode.Uri>();

  constructor(private readonly context: vscode.ExtensionContext) {}

  public activeResource(): vscode.Uri | undefined {
    return [...this.panels].find(([panel]) => panel.active)?.[1];
  }

  public async dispatchCommand(command: 'export' | 'jumpToGroup' | 'tools'): Promise<void> {
    const panel = [...this.panels.keys()].find(panel => panel.active);
    if (!panel) { void vscode.window.showInformationMessage('Open and focus a canvas first.'); return; }
    await panel.webview.postMessage({ type: 'canvasCommand', command });
  }

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    this.panels.set(webviewPanel, document.uri);
    const sync = require('../media/canvas-sync.js') as { equal(a: unknown, b: unknown): boolean; merge(base: CanvasData, local: CanvasData, remote: CanvasData): { data: CanvasData; conflicts: string[] } };
    const snapshots = new Map<number, CanvasData>();
    let disposed = false;
    let expectedContent: string | undefined;
    let saveQueue = Promise.resolve();
    let internalDocumentSave = false;
    type SaveRequest = { type: 'updateCanvas' | 'saveDocument'; requestId: number; data: CanvasData; baseVersion: number };
    let nativeSave: { done: Promise<boolean>; resolve: (success: boolean) => void; requests: SaveRequest[]; timer: ReturnType<typeof setTimeout> } | undefined;
    let renderSequence = 0;
    let flushSequence = 0;
    const flushWaiters = new Map<number, () => void>();
    const referencedPaths = new Set<string>();
    const referencedBasenames = new Set<string>();
    const watchRoots = new Set<string>();

    const remember = (version: number, data: CanvasData): void => {
      snapshots.set(version, data);
      while (snapshots.size > 100) snapshots.delete(snapshots.keys().next().value!);
    };

    // Moving, resizing or raising existing cards does not change their
    // previews. Avoid blocking the next save on Markdown, media or vault I/O.
    const geometryOnly = (base: CanvasData, data: CanvasData): boolean => {
      const { nodes: before = [], ...oldGraph } = base;
      const { nodes: after = [], ...newGraph } = data;
      if (before.length !== after.length || !sync.equal(oldGraph, newGraph)) return false;
      const byId = new Map(before.map(node => [node.id, node]));
      return after.every(node => {
        const previous = byId.get(node.id);
        const { x, y, width, height } = node;
        return previous && sync.equal({ ...previous, x, y, width, height }, node);
      });
    };

    const updateWebview = async (type = 'render', requestId?: number, reason?: string): Promise<void> => {
      const sequence = ++renderSequence;
      const version = document.version;
      const text = document.getText();
      // buildModel must read the captured source, never a later document revision.
      const snapshot = { uri: document.uri, getText: () => text } as vscode.TextDocument;
      const model = await buildModel(snapshot, webviewPanel.webview);
      if (disposed) return;
      if (document.version !== version) { if (type !== 'render') await updateWebview(type, requestId, reason); return; }
      if (type === 'render' && sequence !== renderSequence) return;
      if (model.data) {
        referencedPaths.clear(); referencedBasenames.clear(); watchRoots.clear();
        for (const dependency of model.dependencies || []) referencedPaths.add(dependency);
        for (const root of model.watchRoots || []) watchRoots.add(root);
        for (const node of model.data.nodes || []) {
          if (typeof node._filePath === 'string') referencedPaths.add(node._filePath);
          if (Array.isArray(node._debugSearch)) for (const candidate of node._debugSearch) referencedPaths.add(candidate);
          if (typeof node.file === 'string') referencedBasenames.add(path.basename(node.file));
        }
      }
      if (model.sourceData) remember(version, model.sourceData);
      await webviewPanel.webview.postMessage({ type, model, version, requestId, reason });
    };

    const finishNativeSave = async (success: boolean, reason?: string): Promise<void> => {
      const state = nativeSave;
      if (!state) return;
      nativeSave = undefined;
      clearTimeout(state.timer);
      state.resolve(success);
      if (success && document.isDirty && state.requests.length) {
        // An older native write finished after the participant's deadline.
        // Persist the still-dirty canvas before acknowledging its explicit Save.
        for (const request of state.requests) enqueueSave(request);
        return;
      }
      await Promise.all(state.requests.map(request => updateWebview(success ? 'saved' : 'saveRejected', request.requestId, reason)));
    };

    const beginNativeSave = () => {
      if (!nativeSave) {
        let resolve = (_success: boolean): void => {};
        const done = new Promise<boolean>(complete => { resolve = complete; });
        const timer = setTimeout(() => { void finishNativeSave(false, 'Document save did not complete'); }, 30000);
        timer.unref?.();
        nativeSave = { done, resolve, timer, requests: [] };
      }
      return nativeSave;
    };

    const enqueueSave = (message: SaveRequest): void => {
      saveQueue = saveQueue.then(() => saveCanvas(message)).catch(error =>
        updateWebview('saveRejected', message.requestId, error instanceof Error ? error.message : String(error)));
    };

    const saveCanvas = async (message: SaveRequest): Promise<void> => {
      if (disposed) return;
      if (vscode.workspace.getConfiguration('obsidianCanvas', document.uri).get('readOnly', false)) { await updateWebview('saveRejected', message.requestId, 'Canvas is read-only'); return; }
      const base = snapshots.get(message.baseVersion);
      let remote: CanvasData;
      try { remote = JSON.parse(document.getText().trim() || '{}'); } catch { await updateWebview('saveRejected', message.requestId); return; }
      if (!base || !remote || typeof remote !== 'object' || Array.isArray(remote)) {
        await updateWebview('saveRejected', message.requestId, 'Unknown or invalid document revision');
        return;
      }
      const merged = sync.merge(base, message.data, remote);
      if (merged.conflicts.length) {
        await updateWebview('saveRejected', message.requestId, merged.conflicts.join(', '));
        return;
      }
      const content = JSON.stringify(merged.data, null, '\t');
      const validationError = canvasValidationError(merged.data);
      if (validationError) { await updateWebview('saveRejected', message.requestId, validationError); return; }
      if (!sync.equal(merged.data, remote)) {
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), content);
        expectedContent = content;
        let success: boolean;
        try { success = await vscode.workspace.applyEdit(edit); } finally { expectedContent = undefined; }
        if (!success) { await updateWebview('saveRejected', message.requestId, 'Workspace edit failed'); return; }
      }
      if (message.type === 'saveDocument') {
        if (nativeSave) {
          // A native Save is already waiting for this canvas flush. Starting
          // another document.save() here would recursively wait for itself.
          nativeSave.requests.push(message);
          // The webview waits for this very save before replying to a flush.
          // Its complete snapshot is already applied, so release the participant.
          flushWaiters.forEach(resolve => resolve());
          return; // Acknowledge from onDidSave, after the existing write finishes.
        }
        // This request already contains the flushed canvas snapshot. Its own
        // will-save hook must not wait for the queue currently executing it.
        internalDocumentSave = true;
        try {
          // Save may return false for an already-clean document, including
          // when a concurrent native save has just completed.
          if (document.isDirty) {
            // Register before the RPC: a concurrent native shortcut can make
            // save() return false before even onWillSave reaches this process.
            const pending = beginNativeSave();
            try {
              const saved = await document.save();
              if (!saved && document.isDirty) {
                const completed = await pending.done;
                if (!completed || document.isDirty) throw new Error('Document save failed');
              }
              if (nativeSave === pending) await finishNativeSave(true);
            } catch (error) {
              if (nativeSave === pending) await finishNativeSave(false, 'Document save failed');
              throw error;
            }
          }
        } finally { internalDocumentSave = false; }
      }
      // Only acknowledge the exact submitted snapshot without a fresh model.
      // A concurrent edit or a save participant may have changed the document.
      if (geometryOnly(base, message.data) && sync.equal(message.data, JSON.parse(document.getText().trim() || '{}'))) {
        remember(document.version, message.data);
        await webviewPanel.webview.postMessage({ type: 'saved', requestId: message.requestId, version: document.version, geometryOnly: true });
      } else {
        await updateWebview('saved', message.requestId);
      }
    };

    // Configure webview resource roots
    const baseDirUri = vscode.Uri.file(path.dirname(document.uri.fsPath));
    const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri);

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'media'),
        baseDirUri,
        ...workspaceRoots,
        vscode.Uri.file(referenceRoot(document)),
      ],
    };

    // Handle messages from the webview
    webviewPanel.webview.onDidReceiveMessage(
      async (message: any) => {
        if (message.type === 'updateSettings') {
          try { await updateCanvasSettings(document, message.settings); }
          catch (error) { await webviewPanel.webview.postMessage({ type: 'workspaceResult', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) }); }
          return;
        }
        if (message.type === 'workspaceRequest' || message.type === 'editEmbeddedFile') {
          try {
            const result = message.type === 'editEmbeddedFile'
              ? await editEmbeddedFile(document, message, referencedPaths)
              : await workspaceAction(document, message);
            await webviewPanel.webview.postMessage({ type: 'workspaceResult', requestId: message.requestId, action: message.action, ok: true, ...result });
            if (message.type === 'editEmbeddedFile' || result.refresh) await updateWebview();
          } catch (error) {
            await webviewPanel.webview.postMessage({ type: 'workspaceResult', requestId: message.requestId, action: message.action, ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (message.type === 'history') {
          await nativeSave?.done;
          saveQueue = saveQueue.then(async () => {
            if (disposed) return;
            // VS Code's undo/redo commands target the currently focused editor.
            if (webviewPanel.active === false) {
              await updateWebview('historyApplied', message.requestId, 'Focus this canvas to undo or redo.');
              return;
            }
            if (!vscode.workspace.getConfiguration('obsidianCanvas', document.uri).get('readOnly', false)) {
              await vscode.commands.executeCommand(message.direction === 'redo' ? 'redo' : 'undo');
            }
            await updateWebview('historyApplied', message.requestId);
          }).catch(() => updateWebview('historyApplied', message.requestId, 'Unable to undo/redo'));
          await saveQueue;
          return;
        }
        if (message.type === 'flushComplete') { flushWaiters.get(message.requestId)?.(); return; }
        if (message.type === 'ready') {
          await webviewPanel.webview.postMessage({ type: 'settingsChanged', settings: canvasSettings(document.uri) });
          await webviewPanel.webview.postMessage({
            type: 'snappingChanged',
            enabled: vscode.workspace.getConfiguration('obsidianCanvas', document.uri).get<boolean>('snapping', true),
          });
          updateWebview();
          return;
        }
        if (message.type === 'updateCanvas' || message.type === 'saveDocument') {
          enqueueSave(message);
          return;
        }
        if (message.type === 'clipboardCopy') {
          await vscode.env.clipboard.writeText(message.text);
          return;
        }
        if (message.type === 'clipboardPasteRequest') {
          const text = await vscode.env.clipboard.readText();
          await webviewPanel.webview.postMessage({ type: 'clipboardContent', text });
          return;
        }
        this.handleMessage(message as WebviewToExtensionMessage);
      },
    );

    const affectsPreview = (uri: vscode.Uri): boolean => {
      if (uri.toString() === document.uri.toString()) return false;
      if (referencedPaths.has(uri.fsPath) || referencedBasenames.has(path.basename(uri.fsPath))) return true;
      return [...watchRoots].some(root => {
        const relative = path.relative(root, uri.fsPath);
        return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
      });
    };

    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== document.uri.toString()) {
        if (affectsPreview(e.document.uri)) void updateWebview();
        return;
      }
      // Saving also fires a dirty-state-only event, with no content changes.
      if (e.contentChanges?.length === 0) return;
      if (expectedContent !== undefined && document.getText().replace(/\r\n/g, '\n') === expectedContent) return;
      void updateWebview();
    });

    const saveSub = vscode.workspace.onWillSaveTextDocument?.((event) => {
      if (event.document.uri.toString() !== document.uri.toString()) return;
      beginNativeSave();
      // Even an internally requested save needs completion tracking. Only the
      // extra webview flush is skipped to avoid recursively waiting on saveQueue.
      if (internalDocumentSave) return;
      const requestId = ++flushSequence;
      const flushed = new Promise<void>((resolve) => {
        const timeout = setTimeout(() => { flushWaiters.delete(requestId); resolve(); }, 1000);
        flushWaiters.set(requestId, () => { clearTimeout(timeout); flushWaiters.delete(requestId); resolve(); });
      });
      void webviewPanel.webview.postMessage({ type: 'flushRequest', requestId });
      event.waitUntil(flushed.then(() => saveQueue).then(() => []));
    });
    const didSaveSub = vscode.workspace.onDidSaveTextDocument?.(saved => {
      if (saved.uri.toString() === document.uri.toString()) void finishNativeSave(true);
    });

    const createWatchers = () => vscode.workspace.createFileSystemWatcher ? [...new Map([baseDirUri, ...workspaceRoots, vscode.Uri.file(referenceRoot(document))].map(root => [root.fsPath, root])).values()].map((root) => {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*'));
      const refresh = (uri: vscode.Uri): void => { if (affectsPreview(uri)) void updateWebview(); };
      watcher.onDidChange(refresh); watcher.onDidCreate(refresh); watcher.onDidDelete(refresh);
      return watcher;
    }) : [];

    let watchers = createWatchers();

    const configSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('obsidianCanvas')) {
        void webviewPanel.webview.postMessage({ type: 'settingsChanged', settings: canvasSettings(document.uri) });
      }
      if (e.affectsConfiguration('obsidianCanvas.vaultRoot')) {
        webviewPanel.webview.options = { ...webviewPanel.webview.options, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media'), baseDirUri, ...workspaceRoots, vscode.Uri.file(referenceRoot(document))] };
        watchers.forEach(watcher => watcher.dispose());
        watchers = createWatchers();
        void updateWebview();
      }
      if (e.affectsConfiguration('obsidianCanvas.snapping')) {
        void webviewPanel.webview.postMessage({
          type: 'snappingChanged',
          enabled: vscode.workspace.getConfiguration('obsidianCanvas', document.uri).get<boolean>('snapping', true),
        });
      }
    });

    webviewPanel.onDidDispose(() => {
      disposed = true;
      this.panels.delete(webviewPanel);
      changeSub.dispose();
      configSub.dispose();
      saveSub?.dispose();
      didSaveSub?.dispose();
      void finishNativeSave(false, 'Editor closed before save completed');
      watchers.forEach((watcher) => watcher.dispose());
      flushWaiters.forEach((resolve) => resolve());
    });

    // Set HTML last — the webview script sends a 'ready' message
    // which triggers the initial render via the message handler above
    webviewPanel.webview.html = getWebviewHtml(webviewPanel.webview, this.context.extensionUri);
  }

  private async handleMessage(message: WebviewToExtensionMessage): Promise<void> {
    switch (message.type) {
      case 'openCanvas':
        await this.openCanvas(message.path);
        break;
      case 'openFile':
        await this.openFile(message.path, message.subpath);
        break;
      case 'openExternal':
        await this.openExternal(message.href);
        break;
    }
  }

  private async openCanvas(filePath: string): Promise<void> {
    const uri = vscode.Uri.file(filePath);
    try {
      await vscode.commands.executeCommand(
        'vscode.openWith',
        uri,
        ObsidianCanvasEditorProvider.viewType,
        { preview: false, viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      );
    } catch {
      try {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, {
          preview: false,
          viewColumn: vscode.ViewColumn.Active,
        });
        await vscode.commands.executeCommand(
          'workbench.action.reopenWithEditor',
          ObsidianCanvasEditorProvider.viewType,
        );
      } catch {
        vscode.window.showErrorMessage('Failed to open canvas. See the extension log.');
      }
    }
  }

  private async openFile(filePath: string, subpath?: string): Promise<void> {
    try {
      const uri = vscode.Uri.file(filePath);
      const doc = await vscode.workspace.openTextDocument(uri);
      const section = subpath ? sliceSubpath(doc.getText(), subpath) : undefined;
      const position = section?.found ? doc.positionAt(section.start) : undefined;
      const editor = await vscode.window.showTextDocument(doc, {
        preview: false,
        viewColumn: vscode.ViewColumn.Active,
        selection: position ? new vscode.Range(position, position) : undefined,
      });
      if (position) editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      if (section && !section.found) void vscode.window.showInformationMessage(`Section ${subpath} was not found in ${path.basename(filePath)}.`);
    } catch {
      vscode.window.showErrorMessage('Failed to open file from canvas.');
    }
  }

  private async openExternal(href: string): Promise<void> {
    try {
      const uri = vscode.Uri.parse(href);
      await vscode.env.openExternal(uri);
    } catch {
      vscode.window.showErrorMessage('Failed to open external link.');
    }
  }
}
