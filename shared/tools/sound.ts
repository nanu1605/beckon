import { pascal } from "./model.ts";

/** The layout of a piece of sound, from protocol/sound-frame.json. */
export interface SoundLayout {
  description: string;
  version: number;
  head_bytes: number;
  at: Record<"version" | "codec" | "flags" | "session_id" | "turn" | "number", number>;
  codecs: Record<string, number>;
  fields: Record<"session_id" | "turn" | "number" | "codec", string>;
  flags: Record<string, { bit: number; description: string }>;
}

const camel = (name: string): string => { const p = pascal(name); return p[0]!.toLowerCase() + p.slice(1); };

export const soundTypescript = (intro: string, { description, version, head_bytes: head, at, codecs, fields, flags }: SoundLayout): string => `// ${intro}

import type { Codec } from "./protocol.ts";

/** ${description} */
export interface SoundFrame {
  /** ${fields.session_id} */
  session_id: string;
  /** ${fields.turn} */
  turn: number;
  /** ${fields.number} */
  number: number;
  /** ${fields.codec} */
  codec: Codec;
${Object.entries(flags).map(([name, flag]) => `  /** ${flag.description} */\n  ${name}?: boolean;\n`).join("")}  sound: Uint8Array;
}

const CODECS: Record<Codec, number> = { ${Object.entries(codecs).map(([name, code]) => `${name}: ${code}`).join(", ")} };

/** Fails if the id of the conversation is no UUID. */
export const packSound = (frame: SoundFrame): Uint8Array => {
  const id = frame.session_id.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(id)) throw new Error("A conversation with sound needs a UUID as its id");
  const bytes = new Uint8Array(${head} + frame.sound.length);
  const view = new DataView(bytes.buffer);
  bytes[${at.version}] = ${version};
  bytes[${at.codec}] = CODECS[frame.codec];
  bytes[${at.flags}] = ${Object.entries(flags).map(([name, { bit }]) => `(frame.${name} ? ${1 << bit} : 0)`).join(" | ")};
  for (let i = 0; i < 16; i++) bytes[${at.session_id} + i] = Number.parseInt(id.slice(2 * i, 2 * i + 2), 16);
  view.setUint32(${at.turn}, frame.turn);
  view.setUint32(${at.number}, frame.number);
  bytes.set(frame.sound, ${head});
  return bytes;
};

/** Undefined if this is no piece of sound, or one of a kind that this version does not know. */
export const readSound = (bytes: Uint8Array): SoundFrame | undefined => {
  if (bytes.length <= ${head} || bytes[${at.version}] !== ${version}) return undefined;
  const codec = (Object.keys(CODECS) as Codec[]).find((name) => CODECS[name] === bytes[${at.codec}]);
  if (!codec) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const hex = Array.from(bytes.subarray(${at.session_id}, ${at.session_id + 16}), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const flags = bytes[${at.flags}]!;
  return {
    session_id: [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-"),
    turn: view.getUint32(${at.turn}), number: view.getUint32(${at.number}), codec,
${Object.entries(flags).map(([name, { bit }]) => `    ...(flags & ${1 << bit} ? { ${name}: true } : {}),\n`).join("")}    sound: bytes.subarray(${head}),
  };
};
`;

export const soundRust = (intro: string, { description, version, head_bytes: head, at, codecs, fields, flags }: SoundLayout): string => `// ${intro}

use crate::protocol::Codec;

/// ${description}
#[derive(Clone, PartialEq)]
pub struct SoundFrame {
    /// ${fields.session_id}
    pub session_id: String,
    /// ${fields.turn}
    pub turn: u32,
    /// ${fields.number}
    pub number: u32,
    /// ${fields.codec}
    pub codec: Codec,
${Object.entries(flags).map(([name, flag]) => `    /// ${flag.description}\n    pub ${name}: bool,\n`).join("")}    pub sound: Vec<u8>,
}

const HEAD: usize = ${head};

fn number_at(bytes: &[u8], at: usize) -> u32 {
    bytes[at..at + 4].iter().fold(0, |number, byte| number << 8 | u32::from(*byte))
}

impl SoundFrame {
    /// Nothing if the id of the conversation is no UUID, or if the codec is unknown.
    pub fn pack(&self) -> Option<Vec<u8>> {
        let id: Vec<u8> = self.session_id.bytes().filter(|c| *c != b'-').collect();
        if id.len() != 32 {
            return None;
        }
        let mut bytes = vec![0; HEAD];
        bytes[${at.version}] = ${version};
        bytes[${at.codec}] = match self.codec {
${Object.entries(codecs).map(([name, code]) => `            Codec::${pascal(name)} => ${code},\n`).join("")}            Codec::Unknown => return None,
        };
        bytes[${at.flags}] = ${Object.entries(flags).map(([name, { bit }]) => `u8::from(self.${name})${bit ? ` << ${bit}` : ""}`).join(" | ")};
        for (i, pair) in id.chunks(2).enumerate() {
            bytes[${at.session_id} + i] = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
        }
        bytes[${at.turn}..${at.turn + 4}].copy_from_slice(&self.turn.to_be_bytes());
        bytes[${at.number}..${at.number + 4}].copy_from_slice(&self.number.to_be_bytes());
        bytes.extend_from_slice(&self.sound);
        Some(bytes)
    }

    /// Nothing if this is no piece of sound, or one of a kind that this version does not know.
    pub fn read(bytes: &[u8]) -> Option<Self> {
        if bytes.len() <= HEAD || bytes[${at.version}] != ${version} {
            return None;
        }
        let codec = match bytes[${at.codec}] {
${Object.entries(codecs).map(([name, code]) => `            ${code} => Codec::${pascal(name)},\n`).join("")}            _ => return None,
        };
        let hex: String = bytes[${at.session_id}..${at.session_id + 16}].iter().map(|byte| format!("{byte:02x}")).collect();
        let flags = bytes[${at.flags}];
        Some(Self {
            session_id: [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-"),
            turn: number_at(bytes, ${at.turn}),
            number: number_at(bytes, ${at.number}),
            codec,
${Object.entries(flags).map(([name, { bit }]) => `            ${name}: flags & ${1 << bit} != 0,\n`).join("")}            sound: bytes[HEAD..].to_vec(),
        })
    }
}

impl std::fmt::Debug for SoundFrame {
    /// Shows where it belongs, and never what can be heard in it (5.5).
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "SoundFrame({}, {})", self.turn, self.number)
    }
}
`;

export const soundDart = ({ description, version, head_bytes: head, at, codecs, fields, flags }: SoundLayout): string => `/// ${description}
final class SoundFrame {
  const SoundFrame({required this.sessionId, required this.turn, required this.number, required this.codec, ${Object.keys(flags).map((name) => `this.${camel(name)} = false`).join(", ")}, required this.sound});

  /// ${fields.session_id}
  final String sessionId;
  /// ${fields.turn}
  final int turn;
  /// ${fields.number}
  final int number;
  /// ${fields.codec}
  final Codec codec;
${Object.entries(flags).map(([name, flag]) => `  /// ${flag.description}\n  final bool ${camel(name)};\n`).join("")}  final Uint8List sound;

  /// Throws a [FormatException] if the id of the conversation is no UUID, or if the codec is unknown.
  Uint8List pack() {
    final id = sessionId.replaceAll('-', '');
    if (id.length != 32) throw const FormatException('A conversation with sound needs a UUID as its id');
    final bytes = Uint8List(${head} + sound.length);
    final view = ByteData.sublistView(bytes);
    bytes[${at.version}] = ${version};
    bytes[${at.codec}] = switch (codec) {
${Object.entries(codecs).map(([name, code]) => `      Codec.${camel(name)} => ${code},\n`).join("")}      Codec.unknown => throw const FormatException('This codec cannot be sent'),
    };
    bytes[${at.flags}] = ${Object.entries(flags).map(([name, { bit }]) => `(${camel(name)} ? ${1 << bit} : 0)`).join(" | ")};
    for (var i = 0; i < 16; i++) {
      bytes[${at.session_id} + i] = int.parse(id.substring(2 * i, 2 * i + 2), radix: 16);
    }
    view.setUint32(${at.turn}, turn);
    view.setUint32(${at.number}, number);
    bytes.setAll(${head}, sound);
    return bytes;
  }

  /// Null if this is no piece of sound, or one of a kind that this version does not know.
  static SoundFrame? read(Uint8List bytes) {
    if (bytes.length <= ${head} || bytes[${at.version}] != ${version}) return null;
    final codec = switch (bytes[${at.codec}]) {
${Object.entries(codecs).map(([name, code]) => `      ${code} => Codec.${camel(name)},\n`).join("")}      _ => null,
    };
    if (codec == null) return null;
    final view = ByteData.sublistView(bytes);
    final hex = [for (final byte in bytes.sublist(${at.session_id}, ${at.session_id + 16})) byte.toRadixString(16).padLeft(2, '0')].join();
    final flags = bytes[${at.flags}];
    return SoundFrame(
      sessionId: [hex.substring(0, 8), hex.substring(8, 12), hex.substring(12, 16), hex.substring(16, 20), hex.substring(20)].join('-'),
      turn: view.getUint32(${at.turn}),
      number: view.getUint32(${at.number}),
      codec: codec,
${Object.entries(flags).map(([name, { bit }]) => `      ${camel(name)}: flags & ${1 << bit} != 0,\n`).join("")}      sound: Uint8List.sublistView(bytes, ${head}),
    );
  }
}
`;
