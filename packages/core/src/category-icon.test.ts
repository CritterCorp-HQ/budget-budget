import { describe, expect, it } from "vitest";
import {
  categoryLabel,
  iconsFromNames,
  isCategoryIcon,
  splitLeadingEmoji,
} from "./category-icon.ts";

describe("isCategoryIcon", () => {
  it.each(["🏠", "❤️", "☀️", "👍🏽", "👨‍👩‍👧", "🇩🇪", "1️⃣", "🏳️‍🌈"])("accepts %s", (value) =>
    expect(isCategoryIcon(value)).toBe(true),
  );

  it.each(["", " ", "a", "1", "©", "™", "🏠🚗", "🏠 ", "🏠a", "ab", "🇩", "x".repeat(40)])(
    "rejects %j",
    (value) => expect(isCategoryIcon(value)).toBe(false),
  );
});

describe("splitLeadingEmoji", () => {
  it("moves a leading emoji out of the name", () => {
    expect(splitLeadingEmoji("🏠 Miete")).toEqual({ icon: "🏠", name: "Miete" });
    expect(splitLeadingEmoji("🏠Miete")).toEqual({ icon: "🏠", name: "Miete" });
    expect(splitLeadingEmoji("  🛒   Lebensmittel ")).toEqual({ icon: "🛒", name: "Lebensmittel" });
  });

  it("keeps composed emoji together", () => {
    expect(splitLeadingEmoji("👨‍👩‍👧 Kinder")).toEqual({ icon: "👨‍👩‍👧", name: "Kinder" });
    expect(splitLeadingEmoji("🇩🇪 Steuern")).toEqual({ icon: "🇩🇪", name: "Steuern" });
    expect(splitLeadingEmoji("❤️ Geschenke")).toEqual({ icon: "❤️", name: "Geschenke" });
  });

  it("leaves other names alone", () => {
    expect(splitLeadingEmoji("Miete")).toBeNull();
    expect(splitLeadingEmoji("Miete 🏠")).toBeNull();
    expect(splitLeadingEmoji("© Lizenzen")).toBeNull();
    expect(splitLeadingEmoji("2024 Steuer")).toBeNull();
    expect(splitLeadingEmoji("")).toBeNull();
  });

  it("does not empty a name that is only an emoji", () => {
    expect(splitLeadingEmoji("🏠")).toBeNull();
    expect(splitLeadingEmoji("🏠  ")).toBeNull();
  });
});

describe("categoryLabel", () => {
  it("puts the icon in front of the name", () => {
    expect(categoryLabel({ name: "Miete", icon: "🏠" })).toBe("🏠 Miete");
    expect(categoryLabel({ name: "Miete", icon: null })).toBe("Miete");
    expect(categoryLabel({ name: "Miete" })).toBe("Miete");
  });
});

describe("iconsFromNames", () => {
  it("lists categories with a leading emoji and no icon", () => {
    expect(
      iconsFromNames([
        { id: "a", name: "🏠 Miete", icon: null },
        { id: "b", name: "Strom", icon: null },
        { id: "c", name: "🚗 Auto", icon: "🚙" },
        { id: "d", name: "🛒 Lebensmittel" },
        { id: "e", name: "🏠" },
      ]),
    ).toEqual([
      { id: "a", icon: "🏠", name: "Miete" },
      { id: "d", icon: "🛒", name: "Lebensmittel" },
    ]);
  });
});
