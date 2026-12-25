/** The lab page: the password, the five tabs, and what they share. */
import type { SetupReply } from "../src/contract.ts";
import { api, onSignedOut, serverStore } from "./api.ts";
import type { Assets } from "./assets.ts";
import { h, showFaults, Status } from "./dom.ts";
import { RecordScreen } from "./record.ts";
import { ResultsTab } from "./results.ts";
import type { Shell, Tab } from "./shell.ts";
import { TalkTab } from "./talk.ts";
import { TestSetTab } from "./test-set.ts";
import { VoicesTab } from "./voices.ts";

const assets: Assets = {
  async bytes(name) {
    const reply = await fetch(name);
    if (!reply.ok) throw new Error(`${name} could not be loaded (${reply.status}).`);
    return new Uint8Array(await reply.arrayBuffer());
  },
  worklet: (name) => name,
};

const page = h("div", { className: "page" });
document.body.append(page);
showFaults(page);

let asking: Promise<void> | null = null;
onSignedOut(() => (asking ??= askPassword().finally(() => (asking = null))));

function askPassword(): Promise<void> {
  return new Promise((resolve) => {
    const password = h("input", { type: "password", id: "password", autocomplete: "current-password", required: true });
    const status = new Status();
    const screen = h("main", { className: "password" }, h("form", {
      onsubmit: async (event: SubmitEvent): Promise<void> => {
        event.preventDefault();
        try {
          await api.login(password.value);
          screen.remove();
          page.inert = false;
          resolve();
        } catch (error) {
          status.warn((error as Error).message);
          password.select();
        }
      },
    }, h("h1", {}, "Beckon voice lab"), h("label", { htmlFor: "password" }, "Password"), password, h("button", { type: "submit", className: "main" }, "Sign in"), status.element));
    // What is under it stays as it was, so that a run that is not saved yet is not lost.
    page.inert = true;
    document.body.append(screen);
    password.focus();
  });
}

function start(setup: SetupReply): void {
  let running = false;
  let unsaved = false;
  const shell: Shell = {
    setup,
    assets,
    unsaved: (waiting) => void (unsaved = waiting),
    busy: (on) => {
      running = on;
      for (const { button } of tabs) button.disabled = on && button.ariaSelected !== "true";
      out.disabled = on;
    },
  };
  const sentences = setup.commands.commands;
  const tabs = ([
    ["Talk", new TalkTab(shell)],
    ["Record", new RecordScreen({ sentences, store: serverStore, assets })],
    ["Test set", new TestSetTab(shell)],
    ["Voices", new VoicesTab(shell)],
    ["Results", new ResultsTab(shell)],
  ] as [string, Tab][]).map(([name, tab], i) => {
    const id = name.toLowerCase().replace(" ", "-");
    const button = h("button", { type: "button", role: "tab", id: `tab-${id}`, "aria-controls": id, onclick: (event: MouseEvent) => {
      choose(i);
      // After a click with the mouse, Space and the arrow keys belong to the tab and no longer to its button.
      if (event.detail > 0) button.blur();
    } }, name);
    const panel = h("div", { role: "tabpanel", id, "aria-labelledby": `tab-${id}`, hidden: true }, tab.element);
    return { id, tab, button, panel };
  });
  const out = h("button", { type: "button", className: "small", onclick: () => void api.logout().then(() => location.reload()) }, "Sign out");

  let chosen = -1;
  function choose(i: number): void {
    if (i === chosen) return;
    if (chosen >= 0) tabs[chosen]!.tab.hide?.();
    chosen = i;
    for (const [n, { button, panel }] of tabs.entries()) {
      button.ariaSelected = String(n === i);
      button.tabIndex = n === i ? 0 : -1;
      panel.hidden = n !== i;
    }
    history.replaceState(null, "", `#${tabs[i]!.id}`);
    void tabs[i]!.tab.show?.();
  }

  const bar = h("div", { className: "tabs", role: "tablist", "aria-label": "Voice lab" }, ...tabs.map((t) => t.button));
  bar.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step || running) return;
    const { button } = tabs[(chosen + step + tabs.length) % tabs.length]!;
    button.focus();
    button.click();
  });
  window.addEventListener("beforeunload", (event) => {
    if (running || unsaved) event.preventDefault();
  });
  page.append(h("header", {}, h("h1", {}, "Beckon voice lab"), bar, out), h("main", {}, ...tabs.map((t) => t.panel)));
  choose(Math.max(0, tabs.findIndex((t) => `#${t.id}` === location.hash)));
}

try {
  start(await api.setup());
} catch (error) {
  const status = new Status();
  status.warn((error as Error).message);
  page.append(h("main", { className: "password" }, h("h1", {}, "Beckon voice lab"), status.element, h("button", { type: "button", className: "main", onclick: () => location.reload() }, "Try again")));
}
