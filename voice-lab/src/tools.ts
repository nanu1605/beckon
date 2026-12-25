import { toolName } from "./content/load.ts";
import type { ToolDefinition } from "./contract.ts";
import type { Catalogue } from "./content/types.ts";

/**
 * The tool list a model sees, generated from the catalogue (Appendix B). The voice test sends all
 * of it, because the model is charged for the whole list and has to choose from the whole list.
 */
export function toolDefinitions(catalogue: Catalogue): ToolDefinition[] {
  return catalogue.actions.map((a) => ({
    name: toolName(a.id),
    description: a.description,
    parameters: a.parameters,
  }));
}
