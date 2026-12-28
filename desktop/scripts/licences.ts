/**
 * Collects the licence texts of everything that is in the app into dist-licences/licences.txt, which the installer puts beside
 * the program (spec 15.3, 17.9). It fails if something has a licence that a paid product cannot use.
 *
 *   node scripts/licences.ts
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SHORT_NAME } from "../../shared/generated/typescript/identity.ts";

const HERE = join(import.meta.dirname, "..");
/**
 * Licences that allow a paid product without giving away its own source. With MPL-2.0, everybody who gets the product has to be
 * told where the source of these parts is, and nothing in them may be changed without publishing it.
 */
const ALLOWED = new Set(["MIT", "MIT-0", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Zlib", "0BSD", "Unlicense", "CC0-1.0", "BSL-1.0", "Unicode-3.0", "MPL-2.0", "OFL-1.1", "blessing"]);

interface Part { name: string; version: string; licence: string; texts: string[]; source: string }

const LICENCE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense)/i;
const textsIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).filter((file) => file.isFile() && LICENCE_FILE.test(file.name)).map((file) => readFileSync(join(folder, file.name), "utf8").replaceAll("\r\n", "\n").trim());

/** Whether one of the ways that a package offers itself can be used: "MIT OR Apache-2.0", "(A OR B) AND C". */
const allowed = (licence: string): boolean => {
  const words = licence.replaceAll("/", " OR ").replace(/([()])/g, " $1 ").replace(/ WITH /g, "_WITH_").trim().split(/\s+/);
  let at = 0;
  const one = (): boolean => { if (words[at] === "(") { at += 1; const inside = any(); at += 1; return inside; } at += 1; return ALLOWED.has(words[at - 1]!.replace("_WITH_", " WITH ")); };
  const all = (): boolean => { let ok = one(); while (words[at] === "AND") { at += 1; ok = one() && ok; } return ok; };
  const any = (): boolean => { let ok = all(); while (words[at] === "OR") { at += 1; ok = all() || ok; } return ok; };
  return any();
};

// The Rust packages that end up in the program for Windows.
interface Metadata {
  packages: { id: string; name: string; version: string; license: string | null; manifest_path: string; repository: string | null; source: string | null }[];
  resolve: { nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[] };
}
const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc"], { cwd: HERE, maxBuffer: 1 << 28, encoding: "utf8" })) as Metadata;
const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
const packages = new Map(metadata.packages.map((pack) => [pack.id, pack]));
const inside = new Set<string>();
const visit = (id: string): void => {
  if (inside.has(id)) return;
  inside.add(id);
  for (const { pkg, dep_kinds } of nodes.get(id)!.deps) if (dep_kinds.some(({ kind }) => kind === null)) visit(pkg);
};
visit(metadata.packages.find((pack) => pack.name === "beckon" && !pack.source)!.id);

const parts: Part[] = [...inside].map((id) => packages.get(id)!).filter((pack) => pack.source).map(({ name, version, license, manifest_path, repository }) =>
  ({ name, version, licence: license ?? "none", texts: textsIn(dirname(manifest_path)), source: repository ?? "" }));

// What is in the pages, and what is no package.
for (const name of ["preact", "@tauri-apps/api", "@fontsource/outfit"]) {
  const folder = join(HERE, "node_modules", name);
  const { version, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { version: string; license: string };
  parts.push({ name: name === "@fontsource/outfit" ? "Outfit (font)" : name, version, licence: license.replace(" or ", " OR "), texts: textsIn(folder), source: "" });
}
const own = (name: string, licence: string, file: string): Part => ({ name, version: "", licence, texts: [readFileSync(join(HERE, file), "utf8").replaceAll("\r\n", "\n").trim()], source: "" });
parts.push(
  own("Lucide (icons)", "ISC", "licences/lucide.txt"), own("Silero VAD (the model that notices speech)", "MIT", "licences/silero-vad.txt"),
  own("WebRTC (the echo canceller in sonora-aec3)", "BSD-3-Clause", "licences/webrtc.txt"), own("PowerToys (list of known shortcuts)", "MIT", "licences/powertoys.txt"),
  own("Microsoft WebView2 SDK (loader)", "BSD-3-Clause", "licences/webview2-sdk.txt"), own("Mukta (font of the PDFs)", "OFL-1.1", "documents/fonts/OFL.txt"),
);

const wrong = parts.filter(({ licence }) => !allowed(licence));
if (wrong.length) throw new Error(`These licences have to be looked at first: ${wrong.map(({ name, licence }) => `${name} (${licence})`).join(", ")}`);

// The same text stands only once, with all the packages that it belongs to.
const byText = new Map<string, string[]>();
const label = ({ name, version, licence }: Part): string => `${name} ${version} (${licence})`.replace("  ", " ");
const without: Part[] = [];
for (const part of parts) {
  if (!part.texts.length) without.push(part);
  for (const text of part.texts) byText.set(text, [...(byText.get(text) ?? []), label(part)]);
}
const open = parts.filter(({ licence }) => licence.includes("MPL")).map((part) => `${label(part)}: https://crates.io/crates/${part.name}/${part.version}, ${part.source}`);
const line = "-".repeat(80);
const text = `${SHORT_NAME} contains the work of many others, who allow everybody to use it. These are their terms.
The program also contains the standard library of Rust (MIT OR Apache-2.0).

The source of these parts is open under the Mozilla Public License 2.0. They are used unchanged, and anybody can fetch them here:

${open.sort().join("\n")}

${[...byText].map(([terms, names]) => `${line}\n${names.sort().join("\n")}\n${line}\n\n${terms}\n`).join("\n")}
${line}
These packages name their licence, but bring no text of their own. The usual text of the licence applies to them.
${line}

${without.map((part) => `${label(part)} ${part.source}`).sort().join("\n")}
`;
mkdirSync(join(HERE, "dist-licences"), { recursive: true });
writeFileSync(join(HERE, "dist-licences", "licences.txt"), text);
const counts = new Map<string, number>();
for (const { licence } of parts) counts.set(licence, (counts.get(licence) ?? 0) + 1);
console.log(`${parts.length} parts, ${without.length} of them without a text of their own, ${(text.length / 1024).toFixed(0)} KB`);
if (process.argv.includes("--list")) console.log([...counts].sort((a, b) => b[1] - a[1]).map(([licence, count]) => `${count}  ${licence}`).join("\n"));
