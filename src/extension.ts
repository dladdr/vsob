import * as vscode from 'vscode';
import { ObsidianCanvasEditorProvider } from './editorProvider';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ObsidianCanvasEditorProvider(context);

  context.subscriptions.push(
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
