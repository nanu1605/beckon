/**
 * Builds the lab page into dist/web and the stand-alone recorder into dist/recorder.html.
 * Run it with `node scripts/build-web.ts`. Nothing that comes out loads anything from the internet.
 */
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { loadCommands } from "../src/content/load.ts";
import type { Sentence } from "../web/record.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WEB = join(ROOT, "web");
/** The speech detection model, and the runtime that works it out. */
const SPEECH = [
  join(WEB, "models/silero_vad_16k_op15.onnx"),
  join(ROOT, "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm"),
];
const WORKLETS = ["mic-worklet", "player-worklet"];

/** `dist` is the folder that gets `web/` and `recorder.html`. */
export async function buildWeb(dist: string = join(ROOT, "dist")): Promise<void> {
  const out = join(dist, "web");
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const bundled = await build({
    entryPoints: [...["app.ts", "recorder.ts", "style.css"].map((name) => join(WEB, name)), ...WORKLETS.map((name) => join(WEB, "audio", `${name}.ts`))],
    bundle: true,
    format: "esm",
    target: "chrome120",
    minify: true,
    // Names come out flat, although the worklets live one folder deeper.
    entryNames: "[name]",
    outdir: out,
    write: false,
  });
  const text = (name: string): string => bundled.outputFiles.find((file) => basename(file.path) === name)!.text;

  for (const name of ["app.js", "style.css", ...WORKLETS.map((worklet) => `${worklet}.js`)]) await writeFile(join(out, name), text(name));
  await copyFile(join(WEB, "index.html"), join(out, "index.html"));
  for (const path of [...SPEECH, join(WEB, "models/silero_vad.LICENSE")]) await copyFile(path, join(out, basename(path)));
  await writeFile(join(dist, "recorder.html"), await recorder(text));
}

/** One file with everything inside, because a page opened from the disk may not load others. */
async function recorder(text: (name: string) => string): Promise<string> {
  const part = (name: string, content: string): string => `<script type="text/plain" id="${name}">${content}</script>`;
  const sentences: Sentence[] = loadCommands().commands.map(({ id, say, lang, noise }) => ({ id, say, lang, ...(noise ? { noise } : {}) }));
  const parts = [
    part("sentences", JSON.stringify(sentences).replaceAll("<", "\\u003c")),
    ...WORKLETS.map((name) => part(`${name}.js`, Buffer.from(text(`${name}.js`)).toString("base64"))),
    ...(await Promise.all(SPEECH.map(async (path) => part(basename(path), gzipSync(await readFile(path), { level: 9 }).toString("base64"))))),
  ];
  const fill: Record<string, string> = {
    STYLE: `<style>${text("style.css")}</style>`,
    PARTS: parts.join("\n"),
    SCRIPT: `<script type="module">${text("recorder.js")}</script>`,
  };
  const page = await readFile(join(WEB, "recorder.html"), "utf8");
  return page.replace(/<!-- (STYLE|PARTS|SCRIPT) -->/g, (_, name: string) => fill[name]!);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildWeb();
  console.log("Built dist/web and dist/recorder.html.");
}
