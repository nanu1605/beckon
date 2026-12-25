/**
 * The stand-alone recorder: one file that the owner opens by double-click before there is a server.
 * Everything it needs is packed inside, because a page opened from the disk may not load other files.
 */
import { gunzipSync } from "fflate";
import { fromBase64 } from "../src/audio/pcm.ts";
import type { Assets } from "./assets.ts";
import { browserStore } from "./browser-store.ts";
import { h, showFaults } from "./dom.ts";
import { RecordScreen, type Sentence } from "./record.ts";

const part = (name: string): string => document.getElementById(name)!.textContent!;

const assets: Assets = {
  bytes: (name) => Promise.resolve(gunzipSync(fromBase64(part(name)))),
  // The audio thread refuses files and blobs that come from a page on the disk, but not this.
  worklet: (name) => `data:text/javascript;base64,${part(name)}`,
};

const page = h("div", { className: "page" });
document.body.append(page);
showFaults(page);
const screen = new RecordScreen({ sentences: JSON.parse(part("sentences")) as Sentence[], store: browserStore, assets });
page.append(
  h("header", {}, h("h1", {}, "Beckon recorder")),
  h("main", { className: "recorder" },
    h("p", { className: "quiet" }, "Your recordings stay in this browser on this PC until you download them. You can close the window at any time and carry on later: open this same file in the same browser."),
    screen.element),
);
void screen.show();
