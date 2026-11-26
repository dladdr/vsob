import * as vscode from 'vscode';
import { ObsidianCanvasEditorProvider } from './editorProvider';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ObsidianCanvasEditorProvider(context);

  context.subscriptions.push(
    vscode.commands.registerCommand('obsidianCanvas.toggleSnapping', async () => {
      const config = vscode.workspace.getConfiguration('obsidianCanvas');
      const enabled = !config.get<boolean>('snapping', true);
      const scope = config.inspect<boolean>('snapping');
      const target = scope?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      await config.update('snapping', enabled, target);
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
