const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { runTests } = require('@vscode/test-electron');

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'vsob-extension-tests-'));
  const workspace = path.join(temp, 'workspace');
  await fs.mkdir(workspace);
  try {
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH || undefined,
      version: process.env.VSCODE_TEST_VERSION || 'stable',
      extensionDevelopmentPath: path.resolve(__dirname, '../..'),
      extensionTestsPath: path.join(__dirname, 'suite.cjs'),
      extensionTestsEnv: { VSOB_TEST_WORKSPACE: workspace },
      launchArgs: [
        workspace, '--disable-extensions', '--disable-workspace-trust',
        '--skip-welcome', '--skip-release-notes', '--no-sandbox',
        '--user-data-dir=' + path.join(temp, 'user-data'),
        '--extensions-dir=' + path.join(temp, 'extensions'),
      ],
    });
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
