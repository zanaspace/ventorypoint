/**
 * GS1-128 / GS1 DataMatrix Application Identifier parser (Sprint 6 §3.2).
 * Handles the Application Identifiers floor scans need: 01 GTIN, 10 Lot,
 * 11 Production (mfg) date, 17 Expiry date, 21 Serial. Unknown/unsupported
 * AIs are skipped rather than rejecting the whole barcode.
 */

/** The separator a GS1-128 scanner sends for a variable-length field (FNC1). */
const GROUP_SEPARATOR = "\x1d";

export interface GS1Fields {
  gtin?: string;
  lot?: string;
  mfgDate?: string; // YYYY-MM-DD
  expiryDate?: string; // YYYY-MM-DD
  serial?: string;
}

interface AiSpec {
  /** Fixed length including the AI digits (variable-length AIs are listed separately below). */
  length: number;
  field: keyof GS1Fields;
  /** Converts the raw digits into the field's value (e.g. YYMMDD -> YYYY-MM-DD). */
  parse?: (raw: string) => string;
}

function parseYYMMDD(raw: string): string {
  if (raw.length !== 6 || !/^\d{6}$/.test(raw)) return raw;
  const yy = parseInt(raw.slice(0, 2), 10);
  // GS1 century window: 00-49 -> 2000s, 50-99 -> 1900s (standard GS1 rule).
  const year = yy < 50 ? 2000 + yy : 1900 + yy;
  const month = raw.slice(2, 4);
  const day = raw.slice(4, 6) === "00" ? "01" : raw.slice(4, 6); // GS1 allows DD=00 (end of month); approximate to the 1st.
  return `${year}-${month}-${day}`;
}

// Fixed-length AIs are matched by their 2-4 digit prefix; AI 01 is a 14-digit GTIN (AI 01 + 14 digits = 16 total).
const FIXED_LENGTH_AIS: Record<string, AiSpec> = {
  "01": { length: 16, field: "gtin" },
  "11": { length: 8, field: "mfgDate", parse: parseYYMMDD },
  "17": { length: 8, field: "expiryDate", parse: parseYYMMDD },
};

// Variable-length AIs run until the next FNC1 separator or the end of the string.
const VARIABLE_LENGTH_AIS: Record<string, keyof GS1Fields> = {
  "10": "lot",
  "21": "serial",
};

/**
 * Parses a raw GS1-128/DataMatrix scan into structured fields.
 * Returns null if no recognized Application Identifier is found at all
 * (the caller should then try classifying the raw string as something else).
 */
export function parseGS1(raw: string): GS1Fields | null {
  if (!raw) return null;
  // Scanners sometimes emit "]C1" (Code 128) or "]d2" (DataMatrix) symbology
  // identifiers before the data; strip them if present.
  let s = raw.replace(/^\][A-Za-z0-9]{2}/, "");
  // A leading FNC1 (some scanners emit it, some configs strip it) is not data.
  if (s.startsWith(GROUP_SEPARATOR)) s = s.slice(1);

  const fields: GS1Fields = {};
  let found = false;
  let i = 0;

  while (i < s.length) {
    const two = s.slice(i, i + 2);
    const fixed = FIXED_LENGTH_AIS[two];
    if (fixed) {
      const segment = s.slice(i, i + fixed.length);
      if (segment.length < fixed.length) break; // truncated scan
      const value = segment.slice(2);
      fields[fixed.field] = fixed.parse ? fixed.parse(value) : value;
      found = true;
      i += fixed.length;
      if (s[i] === GROUP_SEPARATOR) i += 1;
      continue;
    }

    const varField = VARIABLE_LENGTH_AIS[two];
    if (varField) {
      let end = s.indexOf(GROUP_SEPARATOR, i + 2);
      if (end === -1) end = s.length;
      fields[varField] = s.slice(i + 2, end);
      found = true;
      i = end + 1;
      continue;
    }

    // Unrecognized AI: we don't know its length, so we can't safely skip past
    // it without risking misreading the rest of the barcode. Stop here with
    // whatever we've already parsed.
    break;
  }

  return found ? fields : null;
}

/** True if the raw scan looks like it starts with a GS1 Application Identifier we recognize. */
export function looksLikeGS1(raw: string): boolean {
  const stripped = raw.replace(/^\][A-Za-z0-9]{2}/, "").replace(/^\x1d/, "");
  const ai = stripped.slice(0, 2);
  return ai in FIXED_LENGTH_AIS || ai in VARIABLE_LENGTH_AIS;
}
