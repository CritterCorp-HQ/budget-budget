import { describe, expect, it } from "vitest";
import { isValidIban, parseRemittance, remittanceText } from "./remittance.ts";

const parse = (...lines: string[]) => parseRemittance({ remittance_information: lines });

describe("parseRemittance", () => {
  const cases: {
    name: string;
    lines: string[];
    purpose: string | null;
    fields?: Record<string, string>;
    extra?: string[];
  }[] = [
    {
      name: "SEPA direct debit, one line",
      lines: [
        "EREF+ 4711-ABC MREF+ M-2023-001 CRED+ DE98ZZZ09999999999 SVWZ+ Beitrag November Mitgl.-Nr. 123",
      ],
      purpose: "Beitrag November Mitgl.-Nr. 123",
      fields: {
        endToEndReference: "4711-ABC",
        mandateReference: "M-2023-001",
        creditorId: "DE98ZZZ09999999999",
      },
    },
    {
      name: "tags glued to the previous value (no spaces)",
      lines: ["EREF+4711MREF+M1", "CRED+DE98ZZZ09999999999SVWZ+Miete"],
      purpose: "Miete",
      fields: {
        endToEndReference: "4711",
        mandateReference: "M1",
        creditorId: "DE98ZZZ09999999999",
      },
    },
    {
      name: "tags without a space after +",
      lines: ["EREF+4711 MREF+M1 CRED+DE98ZZZ09999999999 SVWZ+Miete Oktober"],
      purpose: "Miete Oktober",
      fields: {
        endToEndReference: "4711",
        mandateReference: "M1",
        creditorId: "DE98ZZZ09999999999",
      },
    },
    {
      name: "NOTPROVIDED is dropped",
      lines: ["EREF+NOTPROVIDED SVWZ+Dauerauftrag Miete KREF+NONREF"],
      purpose: "Dauerauftrag Miete",
      fields: {},
    },
    {
      name: "standing order with reference",
      lines: ["EREF+DA-0815", "SVWZ+Miete Wohnung 3 Dezember"],
      purpose: "Miete Wohnung 3 Dezember",
      fields: { endToEndReference: "DA-0815" },
    },
    {
      name: "salary with deviating originator, IBAN and BIC",
      lines: [
        "SVWZ+Gehalt 11/2026 ABWA+Arbeitgeber GmbH IBAN+DE89370400440532013000 BIC+COBADEFFXXX",
      ],
      purpose: "Gehalt 11/2026",
      fields: {
        originator: "Arbeitgeber GmbH",
        iban: "DE89370400440532013000",
        bic: "COBADEFFXXX",
      },
    },
    {
      name: "ABWE and customer reference",
      lines: ["KREF+K-77 SVWZ+Rechnung 123 ABWE+Max Mustermann"],
      purpose: "Rechnung 123",
      fields: { customerReference: "K-77", beneficiary: "Max Mustermann" },
    },
    {
      name: "compensation and original amount, debtor",
      lines: ["SVWZ+Rueckgabe COAM+1,50 OAMT+25,00 DEBT+DE98ZZZ09999999999"],
      purpose: "Rueckgabe",
      fields: {
        compensationAmount: "1,50",
        originalAmount: "25,00",
        debtorId: "DE98ZZZ09999999999",
      },
    },
    {
      name: "labelled German variant",
      lines: [
        "End-to-End-Ref.: 4711-ABC",
        "Mandatsref: M-2023-001",
        "Gläubiger-ID: DE98ZZZ09999999999",
        "Beitrag November",
      ],
      purpose: "Beitrag November",
      fields: {
        endToEndReference: "4711-ABC",
        mandateReference: "M-2023-001",
        creditorId: "DE98ZZZ09999999999",
      },
    },
    {
      name: "labelled long German variant with ae",
      lines: [
        "Verwendungszweck: Strom Abschlag",
        "Mandatsreferenz: 0001234",
        "Glaeubiger-ID: DE12ZZZ00000012345",
        "End-to-End-Referenz: NOTPROVIDED",
      ],
      purpose: "Strom Abschlag",
      fields: { mandateReference: "0001234", creditorId: "DE12ZZZ00000012345" },
    },
    {
      name: "English labels",
      lines: [
        "Customer reference: C-9 Mandate Reference: MND-5 Creditor ID: DE98ZZZ09999999999 Subscription",
      ],
      purpose: "Subscription",
      fields: {
        customerReference: "C-9",
        mandateReference: "MND-5",
        creditorId: "DE98ZZZ09999999999",
      },
    },
    {
      name: "EREF: colon variant",
      lines: ["EREF: ABC123 Rechnung 55"],
      purpose: "Rechnung 55",
      fields: { endToEndReference: "ABC123" },
    },
    {
      name: "tag broken across lines",
      lines: ["EREF+ 4711 MREF+ M-1 CR", "ED+ DE98ZZZ09999999999 SVW", "Z+ Beitrag"],
      purpose: "Beitrag",
      fields: {
        endToEndReference: "4711",
        mandateReference: "M-1",
        creditorId: "DE98ZZZ09999999999",
      },
    },
    {
      name: "tag broken before the plus",
      lines: ["EREF+ 1 SVWZ", "+ Miete"],
      purpose: "Miete",
      fields: { endToEndReference: "1" },
    },
    {
      name: "a word ending like a tag prefix is not glued",
      lines: ["Bitte BIC", "danke"],
      purpose: "Bitte BIC danke",
    },
    {
      name: "plain text",
      lines: ["Rechnung 4711 vom 3.11.2026"],
      purpose: "Rechnung 4711 vom 3.11.2026",
    },
    {
      name: "already short text across lines",
      lines: ["Einkauf", "Karte 1234"],
      purpose: "Einkauf Karte 1234",
    },
    {
      name: "reference word without colon stays",
      lines: ["Bitte Mandatsreferenz beachten"],
      purpose: "Bitte Mandatsreferenz beachten",
    },
    {
      name: "PayPal stays readable",
      lines: [
        "1040123456789 PAYPAL (EUROPE) S.A.R.L. ET CIE S.C.A",
        "PP.1234.PP . Shop, Ihr Einkauf bei Shop",
      ],
      purpose:
        "1040123456789 PAYPAL (EUROPE) S.A.R.L. ET CIE S.C.A PP.1234.PP . Shop, Ihr Einkauf bei Shop",
    },
    {
      name: "card payment noise moves to extra",
      lines: [
        "REWE Markt 1234//Berlin/DE 2026-03-10T14:23:11 Kartenzahlung girocard Folgenr. 001 Verfalld. 2812",
      ],
      purpose: "REWE Markt 1234//Berlin/DE Kartenzahlung girocard",
      extra: ["Folgenr. 001", "Verfalld. 2812", "2026-03-10T14:23:11"],
    },
    {
      name: "only references: no purpose",
      lines: ["EREF+ 4711 MREF+ M-1 CRED+ DE98ZZZ09999999999"],
      purpose: null,
      fields: {
        endToEndReference: "4711",
        mandateReference: "M-1",
        creditorId: "DE98ZZZ09999999999",
      },
    },
    {
      name: "leftover words after a single-word value stay in the purpose",
      lines: ["MREF+ M-1 Beitrag Verein"],
      purpose: "Beitrag Verein",
      fields: { mandateReference: "M-1" },
    },
    {
      name: "text before the first tag stays",
      lines: ["Lastschrift EREF+ 1 SVWZ+ Zeitung"],
      purpose: "Lastschrift Zeitung",
      fields: { endToEndReference: "1" },
    },
    {
      name: "duplicate reference stays in the purpose",
      lines: ["EREF+ 1 EREF+ 2 SVWZ+ x"],
      purpose: "EREF+ 2 x",
      fields: { endToEndReference: "1" },
    },
    {
      name: "invalid BIC stays in the purpose",
      lines: ["SVWZ+ Test BIC+ hallo"],
      purpose: "Test BIC+ hallo",
    },
    {
      name: "IBAN with spaces",
      lines: ["IBAN: DE89 3704 0044 0532 0130 00 Rückzahlung"],
      purpose: "Rückzahlung",
      fields: { iban: "DE89370400440532013000" },
    },
    {
      name: "bare IBAN is a detail and stays in the text",
      lines: ["Rueckzahlung an DE89 3704 0044 0532 0130 00 danke"],
      purpose: "Rueckzahlung an DE89 3704 0044 0532 0130 00 danke",
      fields: { iban: "DE89370400440532013000" },
    },
    {
      name: "empty tag value is dropped",
      lines: ["EREF+ MREF+ M-1 SVWZ+ Spende"],
      purpose: "Spende",
      fields: { mandateReference: "M-1" },
    },
    {
      name: "tags are not recognized inside words",
      lines: ["XEREF+ 1 foo"],
      purpose: "XEREF+ 1 foo",
    },
    { name: "empty", lines: [], purpose: null },
    { name: "blank lines", lines: ["", "  "], purpose: null },
  ];

  it.each(cases)("$name", ({ lines, purpose, fields, extra }) => {
    const result = parse(...lines);
    expect(result.purpose).toBe(purpose);
    if (fields) expect(result.fields).toEqual(fields);
    if (extra) expect(result.extra).toEqual(extra);
  });

  it("falls back to the note", () => {
    const result = parseRemittance({ remittance_information: null, note: "EREF+ 1 SVWZ+ Miete" });
    expect(result).toMatchObject({ purpose: "Miete", fields: { endToEndReference: "1" } });
  });

  it("returns the old memo for text without structure", () => {
    const lines = ["Einkauf  bei", " Bäcker ", "Karte"];
    expect(parse(...lines).purpose).toBe(remittanceText({ remittance_information: lines }));
  });
});

describe("remittanceText", () => {
  it("joins lines, collapses whitespace and falls back to the note", () => {
    expect(remittanceText({ remittance_information: ["a  b", "c"] })).toBe("a b c");
    expect(remittanceText({ remittance_information: [], note: " x  y " })).toBe("x y");
    expect(remittanceText({ remittance_information: [" "], note: null })).toBeNull();
  });
});

describe("isValidIban", () => {
  it("checks the checksum", () => {
    expect(isValidIban("DE89370400440532013000")).toBe(true);
    expect(isValidIban("DE89370400440532013001")).toBe(false);
    expect(isValidIban("garbage")).toBe(false);
  });
});
