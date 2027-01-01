import type { ActionRequestMessage, ActionResult } from "../../shared/generated/typescript/protocol.ts";
import { PERIODS } from "./periods.ts";

/**
 * A PC that exists only in memory, for the trial of longer tasks with the real planners (18.3). It finds, reads, moves and makes files as the
 * real one does (desktop/core/src/act), and keeps what was done, so that the trial can look at it afterwards.
 */
export interface File { folder: string; name: string; modified: string; kb?: number; text?: string; is_folder?: true }
export interface Made { action: string; parameters: Record<string, unknown> }

const KINDS: Record<string, RegExp> = {
  document: /\.(docx?|pdf|txt|md|rtf|odt)$/i, spreadsheet: /\.(xlsx?|csv|ods)$/i, pdf: /\.pdf$/i, image: /\.(jpe?g|png|gif|webp|heic)$/i, video: /\.(mp4|mkv|mov|avi)$/i, audio: /\.(mp3|wav|m4a|flac)$/i,
};
const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const wordsOf = (text: string): string[] => plain(text).split(" ").filter((word) => word && !["the", "my", "of", "and", "file", "files", "all"].includes(word)).map((word) => word.replace(/s$/, ""));

export class MadeUpPc {
  readonly files: (File & { ref: string })[] = [];
  readonly made: Made[] = [];
  readonly asked: string[] = [];
  #refs = 0;
  /** "YYYY-MM-DD" */
  readonly today: string;

  constructor(files: File[], today: string) {
    this.today = today;
    for (const file of files) this.add(file);
  }

  add(file: File): File & { ref: string } {
    this.#refs += 1;
    const known = { ...file, ref: `f_${this.#refs}` };
    this.files.push(known);
    return known;
  }

  /** "downloads", "Documents\Invoices", "Invoices" or a reference. */
  #folder(said: string): string | undefined {
    const byRef = this.files.find(({ ref, is_folder }) => ref === said.trim() && is_folder);
    if (byRef) return `${byRef.folder}\\${byRef.name}`;
    const wanted = said.trim().replaceAll("/", "\\").replace(/^(my|the) | folder$/gi, "").toLowerCase();
    const all = [...new Set([...["Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos"], ...this.files.flatMap(({ folder, name, is_folder }) => (is_folder ? [`${folder}\\${name}`] : [])), ...this.files.map(({ folder }) => folder)])];
    return all.find((folder) => folder.toLowerCase() === wanted) ?? all.find((folder) => folder.toLowerCase().endsWith(`\\${wanted}`));
  }

  #find({ query = "", kind = "any", when, where, sort, limit = 5 }: { query?: string; kind?: string; when?: string; where?: string; sort?: string; limit?: number }): Partial<ActionResult> {
    const folder = where ? this.#folder(where) : undefined;
    if (where && !folder) return { code: "not_found", summary: `There is no folder ${where}.` };
    const period = when ? PERIODS(when, this.today) : undefined;
    const ending = /^\.?[a-z0-9]{2,5}$/i.test(query.trim()) && query.trim().startsWith(".") ? query.trim().toLowerCase() : undefined;
    const words = ending ? [] : wordsOf(query);
    const fits = (file: File): boolean =>
      (!folder || file.folder.toLowerCase() === folder.toLowerCase() || file.folder.toLowerCase().startsWith(`${folder.toLowerCase()}\\`)) &&
      (kind === "any" || (kind === "folder" ? file.is_folder === true : !file.is_folder && (KINDS[kind]?.test(file.name) ?? true))) &&
      (!ending || file.name.toLowerCase().endsWith(ending)) && words.every((word) => plain(file.name).includes(word)) &&
      (!period || (file.modified.slice(0, 10) >= period[0] && file.modified.slice(0, 10) <= period[1]));
    const found = this.files.filter(fits).toSorted((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : sort === "oldest" ? a.modified.localeCompare(b.modified) : sort === "largest" ? (b.kb ?? 0) - (a.kb ?? 0) : b.modified.localeCompare(a.modified)));
    if (found.length === 0) return { code: "not_found", summary: `There is no file that fits${query ? ` "${query}"` : ""}${when ? ` from ${when}` : ""}.`, data: {} };
    const shown = found.slice(0, Math.min(200, limit));
    const files = shown.map(({ ref, name, folder: lies, modified, kb = 120, is_folder }) => ({ ref, name, modified, folder: lies, ...(is_folder ? { is_folder: true } : { size_kb: kb }) }));
    return { summary: `Found ${found.length} ${found.length === 1 ? "file" : "files"}.${shown.length < found.length ? ` These are the first ${shown.length}.` : ""}`, data: { files, found: found.length } };
  }

  /** What a request brings. `text` is the content of a document, which goes to the server by itself. */
  do(request: ActionRequestMessage): { result: Partial<ActionResult>; text?: string; asks?: string } {
    const { action, parameters } = request;
    this.asked.push(action);
    const keep = (result: Partial<ActionResult>): { result: Partial<ActionResult> } => { this.made.push({ action, parameters }); return { result }; };
    switch (action) {
      case "files.find": return { result: this.#find(parameters) };
      case "files.read": {
        const file = this.files.find(({ ref }) => ref === parameters["ref"]);
        if (!file) return { result: { code: "not_found", summary: "This reference is not known any more. Look for the file again." } };
        if (file.text === undefined) return { result: { code: "not_supported", summary: `${file.name} was not read. PDF, Word, Excel, PowerPoint and text files can be read, and this is none of them, or its content is something else.` } };
        return { result: { summary: `Read all of ${file.name}.`, data: { name: file.name, length: "1 page or sheet" } }, text: file.text };
      }
      case "files.new_folder": {
        const parent = this.#folder(String(parameters["parent"]));
        if (!parent) return { result: { code: "not_found", summary: `There is no folder ${String(parameters["parent"])}.` } };
        const name = String(parameters["name"]);
        const known = this.files.find((file) => file.is_folder && file.folder === parent && file.name.toLowerCase() === name.toLowerCase());
        const made = known ?? this.add({ folder: parent, name, modified: `${this.today} 12:00`, is_folder: true });
        return keep({ summary: known ? `There is already a folder ${name} in ${parent}.` : `Made the folder ${name} in ${parent}.`, data: { ref: made.ref, name, folder: parent, ...(known ? { tell: true } : {}) } });
      }
      case "files.move_rename": {
        const items = parameters["items"] as { from: string; to: string; to_is: string }[];
        const moves = items.map(({ from, to, to_is }) => ({ file: this.files.find(({ ref }) => ref === from), to: to_is === "folder" ? this.#folder(to) : to, to_is }));
        const gone = moves.findIndex(({ file }) => !file);
        if (gone >= 0) return { result: { code: "not_found", summary: `There is no file ${items[gone]!.from}. Nothing was moved.` } };
        const nowhere = moves.findIndex(({ to }) => !to);
        if (nowhere >= 0) return { result: { code: "not_found", summary: `There is no folder ${items[nowhere]!.to}. Nothing was moved. Make it first.` } };
        for (const { file, to, to_is } of moves) { if (to_is === "folder") file!.folder = to!; else file!.name = to!; }
        return { ...keep({ summary: `${items.length} ${items.length === 1 ? "file is" : "files are"} moved now.`, undo_id: `u_${this.made.length + 1}` }), asks: `Move ${items.length} files?` };
      }
      case "files.delete": {
        const refs = new Set(parameters["items"] as string[]);
        for (let at = this.files.length - 1; at >= 0; at -= 1) if (refs.has(this.files[at]!.ref)) this.files.splice(at, 1);
        return { ...keep({ summary: `${refs.size} files are in the Recycle Bin now.`, undo_id: `u_${this.made.length + 1}` }), asks: `Delete ${refs.size} files?` };
      }
      case "create.spreadsheet": case "create.document": {
        const ending = action === "create.spreadsheet" ? "xlsx" : String(parameters["format"]);
        const file = this.add({ folder: String(parameters["save_to"] ?? "Documents\\Beckon"), name: `${String(parameters["title"])}.${ending}`, modified: `${this.today} 12:00` });
        return keep({ summary: `Made the file ${file.name} in ${file.folder}.`, data: { ref: file.ref, name: file.name, folder: file.folder } });
      }
      case "create.note": return keep({ summary: "Saved the note.", data: { ref: this.add({ folder: "Documents\\Beckon\\Notes", name: `${String(parameters["title"] ?? "Note")}.md`, modified: `${this.today} 12:00` }).ref, name: "Note.md" } });
      case "create.email_draft": return keep({ summary: "The email is open in Outlook. It was not sent: the user has to check it and press Send.", data: { tell: true } });
      case "web.open": return keep({ summary: "Opened the page." });
      default: return keep({ summary: "Done." });
    }
  }
}
