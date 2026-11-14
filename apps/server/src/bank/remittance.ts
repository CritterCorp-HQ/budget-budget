/**
 * Readable bank texts (docs/integrations/enable-banking.md#readable-bank-texts): splits the
 * remittance information of a bank transaction into a short human purpose (Verwendungszweck) and
 * the structured references that German SEPA transfers and direct debits bury in it
 * (`EREF+ … MREF+ … CRED+ … SVWZ+ …` or labelled `Mandatsreferenz: …`). Pure.
 *
 * Rules the parser follows:
 * - Nothing is lost. Everything that is not recognized as a reference stays in the purpose, in its
 *   original order. A marker whose value looks wrong stays in the purpose as written.
 * - Text without any recognized structure comes out unchanged (whitespace collapsed), so for
 *   plain texts the purpose equals the old memo.
 * - `TAG+` markers must not follow a letter; `TAG:` and labels must start a word.
 */

export const REMITTANCE_FIELDS = [
  "endToEndReference",
  "mandateReference",
  "creditorId",
  "customerReference",
  "debtorId",
  "originalAmount",
  "compensationAmount",
  "originator",
  "beneficiary",
  "iban",
  "bic",
] as const;
export type RemittanceField = (typeof REMITTANCE_FIELDS)[number];

export interface ParsedRemittance {
  /** The Verwendungszweck; null when nothing human-readable is left. */
  purpose: string | null;
  /** The recognized references, only the fields the text contains. */
  fields: Partial<Record<RemittanceField, string>>;
  /** Recognized noise that is neither purpose nor reference (card sequence number, timestamp …). */
  extra: string[];
}

export interface RemittanceSource {
  remittance_information?: readonly string[] | null | undefined;
  note?: string | null | undefined;
}

type Marker = RemittanceField | "purpose";

/** `KEY+` / `KEY:` tags of the DK "Strukturierter Verwendungszweck". */
const TAGS: Record<string, Marker> = {
  EREF: "endToEndReference",
  MREF: "mandateReference",
  CRED: "creditorId",
  KREF: "customerReference",
  DEBT: "debtorId",
  OAMT: "originalAmount",
  COAM: "compensationAmount",
  ABWA: "originator",
  ABWE: "beneficiary",
  IBAN: "iban",
  BIC: "bic",
  SVWZ: "purpose",
};

/** Spelled-out labels (always followed by a colon); case-insensitive. */
const LABELS: { marker: Marker; pattern: string }[] = [
  {
    marker: "endToEndReference",
    pattern: String.raw`End[- ]?to[- ]?End[- ]?(?:Ref(?:erenz|erence)?\.?|ID)|E2E[- ]?(?:Ref\.?|ID)`,
  },
  {
    marker: "mandateReference",
    pattern: String.raw`Mandat(?:s-?)?ref(?:erenz|\.)?|Mandate[ -]?ref(?:erence|\.)?|Mandat`,
  },
  {
    marker: "creditorId",
    pattern: String.raw`Gl(?:ä|ae)ubiger[- ]?(?:ID|Identifikationsnummer|Identnr\.?|kennung|Nr\.?)|Creditor[- ]?(?:ID|Identifier)`,
  },
  {
    marker: "customerReference",
    pattern: String.raw`Kundenref(?:erenz|\.)?|Customer[ -]?ref(?:erence|\.)?`,
  },
  { marker: "purpose", pattern: "Verwendungszweck" },
  { marker: "bic", pattern: "SWIFT" },
];

const TAG_NAMES = Object.keys(TAGS).join("|");
const LABEL_NAMES = LABELS.map((l) => `(?:${l.pattern})`).join("|");
// `TAG+` may follow a digit (values glued together by the bank); `TAG:` and labels start a word.
const MARKER = new RegExp(
  String.raw`(?<![\p{L}])(?<plus>${TAG_NAMES})\+\s*|(?<![^\s])(?:(?<colon>${TAG_NAMES})\s?:|(?<label>${LABEL_NAMES})\s?:)\s*`,
  "giu",
);

const LABEL_MATCHERS = LABELS.map(({ marker, pattern }) => ({
  marker,
  re: new RegExp(`^(?:${pattern})$`, "iu"),
}));

function markerOf(tag: string | undefined, label: string | undefined): Marker | null {
  if (tag) return TAGS[tag.toUpperCase()] ?? null;
  if (label) return LABEL_MATCHERS.find((m) => m.re.test(label))?.marker ?? null;
  return null;
}

/** Values that say "there is none". */
const PLACEHOLDERS = new Set(["NOTPROVIDED", "NONREF", "NOREF"]);

/** Fields whose value is one word (the rest of the segment is purpose); the others run to the next marker. */
const MULTI_WORD = new Set<Marker>(["purpose", "originator", "beneficiary"]);

const TAG_TEXT = [...Object.keys(TAGS)].map((t) => `${t}+`);

/**
 * Joins lines with a space — except where a `TAG+` is broken across the line break
 * (`…  ER` / `EF+ 4711`), which are glued back together.
 */
function joinLines(lines: readonly string[]): string {
  let text = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "") continue;
    if (text === "") {
      text = line;
      continue;
    }
    text += brokenTag(text, line) ? line : ` ${line}`;
  }
  return text;
}

function brokenTag(left: string, right: string): boolean {
  const upperLeft = left.toUpperCase();
  const upperRight = right.toUpperCase();
  for (const tag of TAG_TEXT) {
    for (let k = 1; k < tag.length; k++) {
      const head = tag.slice(0, k);
      if (!upperLeft.endsWith(head) || !upperRight.startsWith(tag.slice(k))) continue;
      const before = left.length > k ? left[left.length - k - 1] : undefined;
      if (before === undefined || /\s/.test(before)) return true;
    }
  }
  return false;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/;
const BIC_SHAPE = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/;

/** ISO 13616 checksum. */
export function isValidIban(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** Splits `text` into the leading word and the rest. */
function firstWord(text: string): [string, string] {
  const space = text.indexOf(" ");
  return space === -1 ? [text, ""] : [text.slice(0, space), text.slice(space + 1)];
}

/**
 * The IBAN at the start of `text`, written with or without the spaces in groups of four:
 * prefers the longest prefix that passes the checksum, else a single plausible token.
 */
function takeIban(text: string): { value: string; rest: string } | null {
  const words = text.split(" ");
  for (let n = Math.min(words.length, 9); n >= 1; n--) {
    const candidate = words.slice(0, n).join("").toUpperCase();
    if (isValidIban(candidate)) return { value: candidate, rest: words.slice(n).join(" ") };
  }
  const [word, rest] = firstWord(text);
  return IBAN_SHAPE.test(word.toUpperCase()) ? { value: word.toUpperCase(), rest } : null;
}

const NOISE: RegExp[] = [
  /\bFolgenr\.?\s*\d+/giu,
  /\bVerfalld\.?\s*\d{2,4}/giu,
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/gu,
];

/**
 * Parses remittance lines (or, if the bank sent none, the note). See the module comment for the
 * rules. If only references remain, `purpose` is null: the UI shows them as details.
 */
export function parseRemittance(source: RemittanceSource): ParsedRemittance {
  const lines = (source.remittance_information ?? []).filter((l) => l.trim() !== "");
  const text = collapse(lines.length > 0 ? joinLines(lines) : (source.note ?? ""));

  const fields: Partial<Record<RemittanceField, string>> = {};
  const pieces: string[] = [];

  const markers = [...text.matchAll(MARKER)];
  if (markers.length > 0) pieces.push(text.slice(0, markers[0]?.index ?? 0));
  else pieces.push(text);

  for (const [i, match] of markers.entries()) {
    const start = match.index + match[0].length;
    const end = markers[i + 1]?.index ?? text.length;
    const segment = text.slice(start, end).trim();
    const marker = markerOf(match.groups?.plus ?? match.groups?.colon, match.groups?.label);
    if (marker === null) {
      pieces.push(text.slice(match.index, end));
      continue;
    }
    /** The marker could not be interpreted: keep it verbatim. */
    const keep = () => pieces.push(text.slice(match.index, end).trim());

    if (marker === "purpose") {
      pieces.push(segment);
      continue;
    }
    if (segment === "") continue; // an empty tag carries nothing
    if (fields[marker] !== undefined) {
      keep();
      continue;
    }
    if (marker === "iban") {
      const iban = takeIban(segment);
      if (!iban) keep();
      else {
        fields.iban = iban.value;
        pieces.push(iban.rest);
      }
      continue;
    }
    if (MULTI_WORD.has(marker)) {
      fields[marker] = segment;
      continue;
    }
    const [word, rest] = firstWord(segment);
    if (marker === "bic" && !BIC_SHAPE.test(word.toUpperCase())) {
      keep();
      continue;
    }
    if (!PLACEHOLDERS.has(word.toUpperCase())) {
      fields[marker] = marker === "bic" ? word.toUpperCase() : word;
    }
    pieces.push(rest);
  }

  let purpose = collapse(pieces.join(" "));
  const extra: string[] = [];
  for (const noise of NOISE) {
    purpose = purpose.replace(noise, (hit) => {
      extra.push(collapse(hit));
      return " ";
    });
  }
  purpose = collapse(purpose);

  // A bare IBAN in free text is a detail too (it stays in the purpose; it may be part of the message).
  if (fields.iban === undefined) {
    for (const candidate of text.matchAll(
      /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
    )) {
      const iban = candidate[0].replaceAll(" ", "");
      if (isValidIban(iban)) {
        fields.iban = iban;
        break;
      }
    }
  }

  return { purpose: purpose === "" ? null : purpose, fields, extra };
}

/** The whole remittance text on one line, as banks deliver it: what rules match against. */
export function remittanceText(source: RemittanceSource): string | null {
  const joined = collapse((source.remittance_information ?? []).join(" "));
  if (joined !== "") return joined;
  const note = collapse(source.note ?? "");
  return note === "" ? null : note;
}
