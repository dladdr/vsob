#!/bin/bash
set -e
cd "$(dirname "$0")/.."

# Build TypeScript
npx tsc

# Package
npx vsce package --no-dependencies -o vsob.vsix 2>/dev/null

# Install
code --install-extension vsob.vsix --force 2>/dev/null

echo ""
echo "✓ Installed. Run 'Reload Window' (Cmd+Shift+P) in your target VS Code."
