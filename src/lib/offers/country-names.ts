/**
 * English country name -> ISO 3166-1 alpha-2, for feeds that send names instead of codes
 * (AdswedMedia sends lowercase names like "rwanda", "saint pierre and miquelon").
 *
 * Built once from Intl.DisplayNames (full ICU ships with Node), so every ISO region is covered
 * without a hand-written list, plus aliases for names feeds use that differ from ICU's wording.
 */

/** lowercase, no accents, "&" -> "and", "st." -> "saint", punctuation removed, single spaces. */
export function normalizeCountryName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\bst\.?\s/g, "saint ")
    .replace(/[’'`.,()\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Names feeds use that differ from ICU's English display names. Keys are normalized. */
const ALIASES: Record<string, string> = {
  "usa": "US",
  "united states of america": "US",
  "uk": "GB",
  "great britain": "GB",
  "england": "GB",
  "uae": "AE",
  "the netherlands": "NL",
  "holland": "NL",
  "czech republic": "CZ",
  "russian federation": "RU",
  "korea": "KR",
  "republic of korea": "KR",
  "korea republic of": "KR",
  "democratic people s republic of korea": "KP",
  "viet nam": "VN",
  "lao people s democratic republic": "LA",
  "iran islamic republic of": "IR",
  "syrian arab republic": "SY",
  "moldova republic of": "MD",
  "tanzania united republic of": "TZ",
  "bolivia plurinational state of": "BO",
  "venezuela bolivarian republic of": "VE",
  "ivory coast": "CI",
  "cote d ivoire": "CI",
  "macedonia": "MK",
  "republic of north macedonia": "MK",
  "swaziland": "SZ",
  "burma": "MM",
  "myanmar": "MM",
  "cabo verde": "CV",
  "congo": "CG",
  "republic of the congo": "CG",
  "democratic republic of the congo": "CD",
  "congo the democratic republic of the": "CD",
  "dr congo": "CD",
  "palestine": "PS",
  "palestine state of": "PS",
  "hong kong": "HK",
  "macau": "MO",
  "macao": "MO",
  "taiwan province of china": "TW",
  "pitcairn": "PN",
  "saint martin": "MF",
  "saint martin french part": "MF",
  "sint maarten dutch part": "SX",
  "reunion": "RE",
  "curacao": "CW",
  "turkiye": "TR",
  "vatican": "VA",
  "holy see": "VA",
  "micronesia federated states of": "FM",
  "virgin islands british": "VG",
  "virgin islands u s": "VI",
  "east timor": "TL",
  "falkland islands malvinas": "FK",
  "bosnia": "BA",
  "brunei darussalam": "BN",
  // Seen in the AdswedMedia feed (2026-12-21)
  "americansamoa": "AS",
  "federated states of micronesia": "FM",
  "holy see vatican city state": "VA",
  "iran islamic republic of persian gulf": "IR",
  "libyan arab jamahiriya": "LY",
  "palestinian territory": "PS",
  "plurinational state of bolivia": "BO",
  "republic of south korea": "KR",
  "saint vincent and the grenadines": "VC",
  "south georgia and the south sandwich islands": "GS",
  "suricountry": "SR", // feed typo for "suriname"
  "the democratic republic of the congo": "CD",
  "netherlands antilles": "CW", // dissolved 2010; Curacao is its main successor
};

/**
 * Codes ICU names that are not current countries: withdrawn codes (CS "Serbia and Montenegro" would
 * otherwise win over RS "Serbia"), exceptionally reserved ones and groupings. Q[M-Z]/X* (user
 * assigned, except XK Kosovo) are skipped by pattern.
 */
const NOT_COUNTRIES = new Set([
  "AA", "AC", "AN", "BU", "CP", "CQ", "CS", "DD", "DG", "DY", "EA", "EU", "EZ", "FX", "HV", "IC",
  "NH", "NT", "QO", "RH", "SU", "TA", "TP", "UK", "UN", "VD", "YD", "YU", "ZR", "ZZ",
]);

let _map: Map<string, string> | null = null;

function buildMap(): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
    const A = "A".charCodeAt(0);
    for (let i = 0; i < 26; i++) {
      for (let j = 0; j < 26; j++) {
        const code = String.fromCharCode(A + i) + String.fromCharCode(A + j);
        if (NOT_COUNTRIES.has(code) || /^(Q[M-Z]|X[A-JL-Z])$/.test(code)) continue;
        const name = names.of(code);
        if (!name || name === code) continue;
        const key = normalizeCountryName(name);
        if (!map.has(key)) map.set(key, code);
        // "Myanmar (Burma)", "Congo - Kinshasa", "Hong Kong SAR China": also register the part
        // before the bracket / dash / "SAR".
        const short = normalizeCountryName(name.split(/\s[(\-]|\sSAR\b/)[0] ?? "");
        if (short && !map.has(short)) map.set(short, code);
      }
    }
  } catch {
    // No ICU data: aliases below still work.
  }
  for (const [alias, code] of Object.entries(ALIASES)) map.set(normalizeCountryName(alias), code);
  // These short forms are ambiguous across ICU entries; pin the common meaning.
  map.set("congo", "CG");
  map.set("korea", "KR");
  return map;
}

let _codes: Set<string> | null = null;

/** ISO code for an English country name (or an already-valid 2-letter code), or null. */
export function countryNameToIso(name: string): string | null {
  if (!_map) _map = buildMap();
  const trimmed = name.trim();
  const byName = _map.get(normalizeCountryName(trimmed));
  if (byName) return byName; // includes aliases like "uk"
  if (/^[A-Za-z]{2}$/.test(trimmed)) {
    // Feeds sometimes send codes ("de", "us"). Accept real country codes only (not "eu", "zz").
    if (!_codes) _codes = new Set(_map.values());
    const code = trimmed.toUpperCase();
    return _codes.has(code) ? code : null;
  }
  return null;
}
