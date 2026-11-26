import * as path from 'path';
import * as vscode from 'vscode';
import { CanvasData, WebviewToExtensionMessage } from './types';
import { buildModel } from './modelBuilder';
import { getWebviewHtml } from './webviewHtml';

export class ObsidianCanvasEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'obsidian.canvas';

  constructor(private readonly context: vscode.ExtensionContext) {}

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    // Save-loop prevention state
    let isSaving = false;
    let lastSaveTime = 0;
    const SAVE_COOLDOWN_MS = 300;

    const updateWebview = async (): Promise<void> => {
      const model = await buildModel(document, webviewPanel.webview);
      await webviewPanel.webview.postMessage({ type: 'render', model });
    };

    const saveCanvas = async (data: CanvasData): Promise<void> => {
      isSaving = true;
      try {
        const content = JSON.stringify(data, null, '\t');
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
          document.uri,
          new vscode.Range(0, 0, document.lineCount, 0),
          content,
        );
        await vscode.workspace.applyEdit(edit);
        lastSaveTime = Date.now();
      } finally {
        // Reset after cooldown so external changes can still trigger re-render
        setTimeout(() => { isSaving = false; }, SAVE_COOLDOWN_MS);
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
      ],
    };

    // Handle messages from the webview
    webviewPanel.webview.onDidReceiveMessage(
      async (message: any) => {
        if (message.type === 'ready') {
          await webviewPanel.webview.postMessage({
            type: 'snappingChanged',
            enabled: vscode.workspace.getConfiguration('obsidianCanvas').get<boolean>('snapping', true),
          });
          updateWebview();
          return;
        }
        if (message.type === 'updateCanvas') {
          saveCanvas(message.data);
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

    // Re-render on document changes (but not our own saves)
    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== document.uri.toString()) return;
      if (isSaving || Date.now() - lastSaveTime < SAVE_COOLDOWN_MS) return;
      updateWebview();
    });

    const configSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('obsidianCanvas.snapping')) {
        void webviewPanel.webview.postMessage({
          type: 'snappingChanged',
          enabled: vscode.workspace.getConfiguration('obsidianCanvas').get<boolean>('snapping', true),
        });
      }
    });

    webviewPanel.onDidDispose(() => {
      changeSub.dispose();
      configSub.dispose();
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
        await this.openFile(message.path);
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

  private async openFile(filePath: string): Promise<void> {
    try {
      const uri = vscode.Uri.file(filePath);
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, {
        preview: false,
        viewColumn: vscode.ViewColumn.Active,
      });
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
