const fs = require("node:fs/promises");
const path = require("node:path");
const esbuild = require("esbuild");
const root = path.resolve(__dirname, "..");

(async () => {
  await fs.mkdir(path.join(root, "out/vendor"), { recursive: true });
  await esbuild.build({
    entryPoints: [require.resolve("yaml")],
    bundle: true,
    platform: "node",
    target: "node18",
    format: "cjs",
    outfile: path.join(root, "out/vendor/yaml.cjs"),
    legalComments: "inline",
  });
  const pdfRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const destination = path.join(root, "media/vendor/pdfjs");
  await fs.mkdir(destination, { recursive: true });
  for (const filename of ["pdf.mjs", "pdf.worker.mjs"]) {
    await fs.copyFile(
      path.join(pdfRoot, "legacy/build", filename),
      path.join(destination, filename),
    );
  }
  await fs.copyFile(
    path.join(pdfRoot, "LICENSE"),
    path.join(destination, "LICENSE"),
  );
  for (const directory of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    try {
      await fs.cp(
        path.join(pdfRoot, directory),
        path.join(destination, directory),
        { recursive: true },
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  await fs.copyFile(
    path.join(path.dirname(require.resolve("yaml/package.json")), "LICENSE"),
    path.join(root, "out/vendor/yaml-LICENSE"),
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
