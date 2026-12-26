import { type Action, type Definition, type Field, type Model, type Type, pascal } from "./model.ts";

const RESERVED = new Set(["abstract", "as", "async", "await", "become", "box", "break", "const", "continue", "crate", "do", "dyn", "else", "enum", "extern", "false", "final",
  "fn", "for", "gen", "if", "impl", "in", "let", "loop", "macro", "match", "mod", "move", "mut", "override", "priv", "pub", "ref", "return", "self", "static", "struct", "super",
  "trait", "true", "try", "type", "typeof", "unsafe", "unsized", "use", "virtual", "where", "while", "yield"]);

const type = (t: Type): string => {
  switch (t.kind) {
    case "string": case "const": return "String";
    case "integer": return "i64";
    case "number": return "f64";
    case "boolean": return "bool";
    case "anything": return "serde_json::Value";
    case "list": return `Vec<${type(t.of)}>`;
    case "map": return t.of.kind === "anything" ? "serde_json::Map<String, serde_json::Value>" : `std::collections::BTreeMap<String, ${type(t.of)}>`;
    case "name": return t.name;
  }
};

const doc = (text: string, indent = ""): string => (text ? `${indent}/// ${text}\n` : "");

const field = (f: Field): string => {
  const optional = f.required ? "" : '    #[serde(default, skip_serializing_if = "Option::is_none")]\n';
  return `${doc(f.doc, "    ")}${optional}    pub ${RESERVED.has(f.name) ? "r#" : ""}${f.name}: ${f.required && !f.nullable ? type(f.type) : `Option<${type(f.type)}>`},\n`;
};

/** A name for a program's log. It shows which kind of thing it is, and never what is in it (5.5). */
const debug = (name: string): string =>
  `impl std::fmt::Debug for ${name} {\n    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {\n        f.write_str("${name}")\n    }\n}\n`;

const choice = (d: Extract<Definition, { kind: "choice" }>, strict: boolean): string => {
  const variants = d.values.map((v) => `    #[serde(rename = "${v}")]\n    ${pascal(v)},\n`).join("");
  const unknown = strict ? "" : "    /// A value that this version does not know yet. It can be read, but never sent.\n    #[serde(other, skip_serializing)]\n    Unknown,\n";
  return `${doc(d.doc)}#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]\npub enum ${d.name} {\n${variants}${unknown}}\n`;
};

const definition = (d: Definition, strict: boolean, withId: (record: string) => boolean): string => {
  switch (d.kind) {
    case "alias": return `${doc(d.doc)}pub type ${d.name} = ${type(d.type)};\n`;
    case "choice": return choice(d, strict);
    case "record": {
      // The fixed "type" of a message is written by the enum that holds it.
      const fields = d.fields.filter((f) => f.type.kind !== "const").map(field).join("");
      return `${doc(d.doc)}#[derive(Clone, PartialEq, Serialize, Deserialize)]\n${strict ? "#[serde(deny_unknown_fields)]\n" : ""}pub struct ${d.name} ${fields ? `{\n${fields}}` : "{}"}\n\n${debug(d.name)}`;
    }
    case "union": {
      const name = (record: string): string => record.replace(/Message$/, "");
      const ids = d.members.every((m) => withId(m.record));
      const members = d.members.map((m) => `    #[serde(rename = "${m.value}")]\n    ${name(m.record)}(${m.record}),\n`).join("");
      return `${doc(d.doc)}#[derive(Clone, PartialEq, Serialize, Deserialize)]\n#[serde(tag = "${d.tag}")]\n#[allow(clippy::large_enum_variant)]\npub enum ${d.name} {\n${members}    /// A kind of message that this version does not know yet. It can be read, but never sent.\n    #[serde(other, skip_serializing)]\n    Unknown,\n}\n
impl ${d.name} {
    /// The "${d.tag}" of the message.
    pub fn kind(&self) -> &'static str {
        match self {
${d.members.map((m) => `            Self::${name(m.record)}(_) => "${m.value}",\n`).join("")}            Self::Unknown => "unknown",
        }
    }
${ids ? `
    /// The id of the message.
    pub fn id(&self) -> Option<&str> {
        match self {
${d.members.map((m) => `            Self::${name(m.record)}(m) => Some(&m.id),\n`).join("")}            Self::Unknown => None,
        }
    }
` : ""}}

impl std::fmt::Debug for ${d.name} {
    /// Shows the kind${ids ? " and the id" : ""}, and never the content (5.5).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        ${ids ? 'write!(f, "{}({})", self.kind(), self.id().unwrap_or("?"))' : "f.write_str(self.kind())"}
    }
}
`;
    }
  }
};

export const rust = (intro: string, model: Model, strict = false): string =>
  `// ${intro}\n\nuse serde::{Deserialize, Serialize};\n\n${model.definitions.map((d) => definition(d, strict, (name) => model.definitions.some((r) => r.kind === "record" && r.name === name && r.fields.some((f) => f.name === "id")))).join("\n")}`;

export const rustActions = (intro: string, model: Model, actions: Action[], version: number): string =>
  `${rust(intro, model, true)}
/// Version of the action list, which the app names in its first message.
pub const CATALOGUE_VERSION: i64 = ${version};

/// How careful an action has to be (10.4). An action can turn out to be more dangerous than its tier says, and never less.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ActionTier {
    Everyday,
    Risky,
    Dangerous,
}

/// A request for an action, read from the "action" and the "parameters" of a message. An unknown action and unknown
/// parameters are errors.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", content = "parameters")]
pub enum ActionCall {
${actions.map((a) => `    #[serde(rename = "${a.id}")]\n    ${pascal(a.id)}(${pascal(a.id)}Parameters),\n`).join("")}}

impl ActionCall {
    /// The id of the action.
    pub fn action(&self) -> &'static str {
        match self {
${actions.map((a) => `            Self::${pascal(a.id)}(_) => "${a.id}",\n`).join("")}        }
    }

    /// The tier that the list gives this action.
    pub fn tier(&self) -> ActionTier {
        match self {
${actions.map((a) => `            Self::${pascal(a.id)}(_) => ActionTier::${pascal(a.tier)},\n`).join("")}        }
    }
}

impl std::fmt::Debug for ActionCall {
    /// Shows which action it is, and never its parameters (5.5).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.action())
    }
}

pub const ACTION_IDS: [&str; ${actions.length}] = [
${actions.map((a) => `    "${a.id}",\n`).join("")}];
`;
