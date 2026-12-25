import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { ActionDef, Catalogue, CommandSet } from "./types.ts";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export const CATALOGUE_PATH = here("../../../shared/actions/catalogue.json");
export const COMMANDS_PATH = here("../../commands.yaml");
export const PROMPTS_DIR = here("../../prompts/");

export function loadCatalogue(path: string = CATALOGUE_PATH): Catalogue {
  return JSON.parse(readFileSync(path, "utf8")) as Catalogue;
}

export function loadCommands(path: string = COMMANDS_PATH): CommandSet {
  return parse(readFileSync(path, "utf8")) as CommandSet;
}

/** Some providers do not allow dots in tool names (Appendix B). */
export const toolName = (actionId: string): string => actionId.replaceAll(".", "_");

/** The way back from the name a model used to the action id. */
export function actionByToolName(catalogue: Catalogue): Map<string, ActionDef> {
  return new Map(catalogue.actions.map((a) => [toolName(a.id), a]));
}
