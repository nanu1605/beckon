import { type Action, type Definition, type Field, type Model, type Type, pascal } from "./model.ts";

const RESERVED = new Set(["abstract", "as", "assert", "async", "await", "break", "case", "catch", "class", "const", "continue", "covariant", "default", "deferred", "do", "dynamic",
  "else", "enum", "export", "extends", "extension", "external", "factory", "false", "final", "finally", "for", "get", "if", "implements", "import", "in", "interface", "is", "late",
  "library", "mixin", "new", "null", "on", "operator", "part", "rethrow", "return", "sealed", "set", "show", "static", "super", "switch", "sync", "this", "throw", "true", "try",
  "typedef", "var", "void", "when", "while", "with", "yield", "index", "values", "name", "wire", "unknown"]);

const camel = (name: string): string => {
  const p = pascal(name);
  const c = p[0]!.toLowerCase() + p.slice(1);
  return RESERVED.has(c) ? `${c}_` : c;
};

const doc = (text: string, indent = ""): string => (text ? `${indent}/// ${text}\n` : "");

export const dart = (intro: string, model: Model, actions: Action[], version: number): string => {
  const byName = new Map(model.definitions.map((d) => [d.name, d]));

  const type = (t: Type): string => {
    switch (t.kind) {
      case "string": case "const": return "String";
      case "integer": return "int";
      case "number": return "double";
      case "boolean": return "bool";
      case "anything": return "Object?";
      case "list": return `List<${type(t.of)}>`;
      case "map": return `Map<String, ${type(t.of)}>`;
      case "name": {
        const d = byName.get(t.name)!;
        return d.kind === "alias" ? type(d.type) : d.name;
      }
    }
  };

  /** Dart code that turns the JSON value `v` into the type, and back. */
  const read = (t: Type, v: string): string => {
    switch (t.kind) {
      case "string": case "const": return `${v} as String`;
      case "integer": return `${v} as int`;
      case "number": return `(${v} as num).toDouble()`;
      case "boolean": return `${v} as bool`;
      case "anything": return v;
      case "list": return `[for (final e in ${v} as List<Object?>) ${read(t.of, "e")}]`;
      case "map": return t.of.kind === "anything" ? `${v} as Map<String, Object?>` : `{for (final e in (${v} as Map<String, Object?>).entries) e.key: ${read(t.of, "e.value")}}`;
      case "name": {
        const d = byName.get(t.name)!;
        if (d.kind === "alias") return read(d.type, v);
        return d.kind === "choice" ? `${d.name}.fromWire(${v} as String)` : `${d.name}.fromJson(${v} as Map<String, Object?>)`;
      }
    }
  };
  const write = (t: Type, v: string): string => {
    switch (t.kind) {
      case "list": return plain(t.of) ? v : `[for (final e in ${v}) ${write(t.of, "e")}]`;
      case "map": return plain(t.of) ? v : `{for (final e in ${v}.entries) e.key: ${write(t.of, "e.value")}}`;
      case "name": {
        const d = byName.get(t.name)!;
        if (d.kind === "alias") return write(d.type, v);
        return d.kind === "choice" ? `${v}.wire` : `${v}.toJson()`;
      }
      default: return v;
    }
  };
  const plain = (t: Type): boolean => (t.kind === "name" ? byName.get(t.name)!.kind === "alias" && plain((byName.get(t.name) as Extract<Definition, { kind: "alias" }>).type)
    : t.kind === "list" || t.kind === "map" ? plain(t.of) : true);

  const unions = model.definitions.filter((d) => d.kind === "union");

  const record = (d: Extract<Definition, { kind: "record" }>): string => {
    const tag = d.fields.find((f) => f.type.kind === "const");
    const fields = d.fields.filter((f) => f !== tag);
    const maybe = (f: Field): boolean => !f.required || f.nullable;
    const homes = unions.filter((u) => u.members.some((m) => m.record === d.name)).map((u) => u.name);
    const key = (f: Field): string => `json['${f.name}']`;
    const fromField = (f: Field): string => `        ${camel(f.name)}: ${maybe(f) ? `${key(f)} == null ? null : ${read(f.type, key(f))}` : read(f.type, key(f))},\n`;
    const toField = (f: Field): string => {
      const name = camel(f.name);
      if (!maybe(f)) return `        '${f.name}': ${write(f.type, name)},\n`;
      const value = plain(f.type) ? name : `${name} == null ? null : ${write(f.type, `${name}!`)}`;
      return f.required ? `        '${f.name}': ${value},\n` : `        if (${name} != null) '${f.name}': ${plain(f.type) ? name : write(f.type, `${name}!`)},\n`;
    };
    return `${doc(d.doc)}final class ${d.name}${homes.length ? ` implements ${homes.join(", ")}` : ""} {
  const ${d.name}(${fields.length ? `{${fields.map((f) => `${f.required ? "required " : ""}this.${camel(f.name)}`).join(", ")}}` : ""});

  factory ${d.name}.fromJson(Map<String, Object?> json) => ${d.name}(
${fields.map(fromField).join("")}      );

${fields.map((f) => `${doc(f.doc, "  ")}  final ${type(f.type)}${maybe(f) ? "?" : ""} ${camel(f.name)};\n`).join("")}
${homes.length ? "  @override\n" : ""}  Map<String, Object?> toJson() => {
${tag?.type.kind === "const" ? `        'type': '${tag.type.value}',\n` : ""}${fields.map(toField).join("")}      };
}
`;
  };

  const definition = (d: Definition): string => {
    switch (d.kind) {
      case "alias": return "";
      case "choice": return `${doc(d.doc)}enum ${d.name} {
${d.values.map((v) => `  ${camel(v)}('${v}'),\n`).join("")}
  /// A value that this version does not know yet.
  unknown('unknown');

  const ${d.name}(this.wire);

  final String wire;

  static ${d.name} fromWire(String wire) => values.firstWhere((v) => v.wire == wire, orElse: () => unknown);
}
`;
      case "record": return record(d);
      case "union": return `${doc(d.doc)}sealed class ${d.name} {
  /// Throws a [FormatException] if the content does not fit the kind of message.
  static ${d.name} fromJson(Map<String, Object?> json) {
    try {
      return switch (json['${d.tag}']) {
${d.members.map((m) => `        '${m.value}' => ${m.record}.fromJson(json),\n`).join("")}        _ => Unknown${d.name}(json),
      };
    } on TypeError {
      throw const FormatException('The content of this message does not fit its kind');
    }
  }

  Map<String, Object?> toJson();
}

/// A kind of message that this version does not know yet.
final class Unknown${d.name} implements ${d.name} {
  const Unknown${d.name}(this.json);

  final Map<String, Object?> json;

  @override
  Map<String, Object?> toJson() => json;
}
`;
    }
  };

  return `// ${intro}

import 'dart:typed_data';

${model.definitions.map(definition).filter(Boolean).join("\n")}
/// Version of the action list, which the app names in its first message.
const int catalogueVersion = ${version};

/// The ids of all actions. The phone never carries one out itself, so it needs no more than this.
const List<String> actionIds = [
${actions.map((a) => `  '${a.id}',\n`).join("")}];
`;
};
