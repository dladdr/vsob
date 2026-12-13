import * as vscode from 'vscode';
import * as path from 'path';
import { ObsidianCanvasEditorProvider } from './editorProvider';
import { referenceRoot } from './workspaceFeatures';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ObsidianCanvasEditorProvider(context);

  const toggle = async (key: string, fallback: boolean): Promise<void> => {
    const resource = provider.activeResource() || vscode.window.activeTextEditor?.document.uri;
    const config = vscode.workspace.getConfiguration('obsidianCanvas', resource);
    const scope = config.inspect<boolean>(key);
    await config.update(key, !config.get(key, fallback), scope?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder : scope?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('obsidianCanvas.createCanvas', async (resource?: vscode.Uri) => {
      const active = provider.activeResource() || vscode.window.activeTextEditor?.document.uri;
      let directory = active ? vscode.Uri.file(path.dirname(active.fsPath)) : vscode.workspace.workspaceFolders?.[0]?.uri;
      if (resource?.scheme === 'file') {
        try { directory = (await vscode.workspace.fs.stat(resource)).type === vscode.FileType.Directory ? resource : vscode.Uri.file(path.dirname(resource.fsPath)); } catch { /* Default to workspace. */ }
      }
      if (!resource && directory) {
        const configured = vscode.workspace.getConfiguration('obsidianCanvas', directory).get<string>('newCanvasLocation', '');
        if (configured) directory = vscode.Uri.file(path.resolve(active ? referenceRoot({ uri: active } as vscode.TextDocument) : directory.fsPath, configured));
      }
      const target = await vscode.window.showSaveDialog({ defaultUri: directory ? vscode.Uri.joinPath(directory, 'Untitled.canvas') : undefined, filters: { Canvas: ['canvas'] }, saveLabel: 'Create canvas' });
      if (!target) return;
      const edit = new vscode.WorkspaceEdit(); edit.createFile(target, { overwrite: false }); edit.insert(target, new vscode.Position(0, 0), '{\n\t"nodes": [],\n\t"edges": []\n}\n');
      if (!await vscode.workspace.applyEdit(edit)) { void vscode.window.showErrorMessage('Unable to create canvas. Choose a new filename.'); return; }
      const doc = await vscode.workspace.openTextDocument(target); await doc.save();
      await vscode.commands.executeCommand('vscode.openWith', target, ObsidianCanvasEditorProvider.viewType);
    }),
    vscode.commands.registerCommand('obsidianCanvas.toggleReadOnly', () => toggle('readOnly', false)),
    vscode.commands.registerCommand('obsidianCanvas.toggleGrid', () => toggle('grid', false)),
    vscode.commands.registerCommand('obsidianCanvas.toggleLabels', () => toggle('showLabels', true)),
    vscode.commands.registerCommand('obsidianCanvas.openTools', () => provider.dispatchCommand('tools')),
    vscode.commands.registerCommand('obsidianCanvas.exportPNG', () => provider.dispatchCommand('export')),
    vscode.commands.registerCommand('obsidianCanvas.jumpToGroup', () => provider.dispatchCommand('jumpToGroup')),
    vscode.commands.registerCommand('obsidianCanvas.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', '@ext:dladdr.vsob')),

    vscode.commands.registerCommand('obsidianCanvas.toggleSnapping', async () => {
      await toggle('snapping', true);
      const resource = provider.activeResource() || vscode.window.activeTextEditor?.document.uri;
      const enabled = vscode.workspace.getConfiguration('obsidianCanvas', resource).get<boolean>('snapping', true);
      vscode.window.setStatusBarMessage(`Canvas snapping ${enabled ? 'enabled' : 'disabled'}`, 2500);
    }),
    vscode.window.registerCustomEditorProvider(
      ObsidianCanvasEditorProvider.viewType,
      provider,
      {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false,
      },
    ),
  );
}

export function deactivate(): void {
  // nothing to clean up
}
