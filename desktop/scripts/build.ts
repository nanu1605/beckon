/**
 * Builds the windows into dist/: one page, one script and one style for each, and nothing that has to be loaded from the
 * internet (spec 15.3, 17.5).
 *
 *   node scripts/build.ts
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { SHORT_NAME } from "../../shared/generated/typescript/identity.ts";

const HERE = join(import.meta.dirname, "..");
const OUT = join(HERE, "dist");
const WINDOWS = { orb: SHORT_NAME, nudge: SHORT_NAME, card: SHORT_NAME, chip: SHORT_NAME, "quick-bar": `${SHORT_NAME} quick bar`, main: SHORT_NAME };
const FONTS = ["latin-400", "latin-500", "latin-ext-400", "latin-ext-500"];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "fonts"), { recursive: true });
await build({
  entryPoints: Object.fromEntries(Object.keys(WINDOWS).map((name) => [name, join(HERE, "src/windows", `${name}.tsx`)])),
  outdir: OUT, bundle: true, minify: true, format: "esm", target: "chrome120", jsx: "automatic", jsxImportSource: "preact", legalComments: "eof", logLevel: "warning",
});
await build({ entryPoints: [join(HERE, "src/style.css")], outdir: OUT, bundle: true, minify: true, external: ["fonts/*"], logLevel: "warning" });
for (const [name, title] of Object.entries(WINDOWS)) {
  writeFileSync(join(OUT, `${name}.html`), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<link rel="stylesheet" href="style.css">
<script type="module" src="${name}.js"></script>
</head>
<body><div id="root"></div></body>
</html>
`);
}
for (const font of FONTS) copyFileSync(join(HERE, "node_modules/@fontsource/outfit/files", `outfit-${font}-normal.woff2`), join(OUT, "fonts", `outfit-${font}-normal.woff2`));
copyFileSync(join(HERE, "../brand/wordmark/beckon-wordmark-for-dark-background.svg"), join(OUT, "wordmark.svg"));
