import { describe, it, expect } from "vitest";
import { countryNameToIso, normalizeCountryName } from "../country-names";
import { adswedCountryNameToIso } from "../adapters/adswedmedia.server";

describe("countryNameToIso", () => {
  // Names taken from the production AdswedMedia "Unknown country name" warnings.
  const fromLogs: Record<string, string> = {
    "saint martin": "MF",
    rwanda: "RW",
    serbia: "RS",
    reunion: "RE",
    seychelles: "SC",
    palau: "PW",
    "puerto rico": "PR",
    pitcairn: "PN",
    "saint pierre and miquelon": "PM",
    "papua new guinea": "PG",
    "french polynesia": "PF",
    panama: "PA",
    oman: "OM",
    niue: "NU",
    nauru: "NR",
    nepal: "NP",
  };
  for (const [name, code] of Object.entries(fromLogs)) {
    it(`${name} -> ${code}`, () => expect(countryNameToIso(name)).toBe(code));
  }

  it("handles accents, case, '&', 'St.' and ICU wording", () => {
    expect(countryNameToIso("Réunion")).toBe("RE");
    expect(countryNameToIso("St. Kitts & Nevis")).toBe("KN");
    expect(countryNameToIso("bosnia and herzegovina")).toBe("BA");
    expect(countryNameToIso("Côte d’Ivoire")).toBe("CI");
    expect(countryNameToIso("myanmar")).toBe("MM");
    expect(countryNameToIso("democratic republic of the congo")).toBe("CD");
    expect(countryNameToIso("congo")).toBe("CG");
    expect(countryNameToIso("not a country")).toBeNull();
    expect(normalizeCountryName("  St. Pierre & Miquelon ")).toBe("saint pierre and miquelon");
  });

  it("accepts real 2-letter codes and aliases, rejects non-countries", () => {
    expect(countryNameToIso("de")).toBe("DE");
    expect(countryNameToIso("us")).toBe("US");
    expect(countryNameToIso("uk")).toBe("GB");
    expect(countryNameToIso("xk")).toBe("XK");
    expect(countryNameToIso("eu")).toBeNull();
    expect(countryNameToIso("zz")).toBeNull();
    expect(countryNameToIso("ap")).toBeNull();
    expect(countryNameToIso("suricountry")).toBe("SR");
    expect(countryNameToIso("americansamoa")).toBe("AS");
  });

  it("AdswedMedia keeps its existing hand-written names and adds the rest", () => {
    expect(adswedCountryNameToIso("united states")).toBe("US");
    expect(adswedCountryNameToIso("the netherlands")).toBe("NL");
    expect(adswedCountryNameToIso("rwanda")).toBe("RW");
  });
});
