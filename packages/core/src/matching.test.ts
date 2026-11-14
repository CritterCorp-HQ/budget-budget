import { describe, expect, it } from "vitest";
import { addDays, daysBetween, findMatch, isPendingOccurrence } from "./matching.ts";

const imported = { date: "2026-03-15", amount: -1250 };

describe("findMatch", () => {
  it("matches the only candidate with the same amount on the same day", () => {
    expect(findMatch(imported, [{ id: "a", date: "2026-03-15", amount: -1250 }])).toBe("a");
  });

  it("accepts dates up to 10 days apart, in both directions", () => {
    expect(findMatch(imported, [{ id: "early", date: "2026-03-05", amount: -1250 }])).toBe("early");
    expect(findMatch(imported, [{ id: "late", date: "2026-03-25", amount: -1250 }])).toBe("late");
  });

  it("rejects dates 11 days apart", () => {
    expect(findMatch(imported, [{ id: "a", date: "2026-03-04", amount: -1250 }])).toBeNull();
    expect(findMatch(imported, [{ id: "a", date: "2026-03-26", amount: -1250 }])).toBeNull();
  });

  it("requires the same amount including the sign", () => {
    expect(findMatch(imported, [{ id: "a", date: "2026-03-15", amount: -1251 }])).toBeNull();
    expect(findMatch(imported, [{ id: "a", date: "2026-03-15", amount: 1250 }])).toBeNull();
  });

  it("returns null when two candidates fit", () => {
    expect(
      findMatch(imported, [
        { id: "a", date: "2026-03-14", amount: -1250 },
        { id: "b", date: "2026-03-16", amount: -1250 },
      ]),
    ).toBeNull();
  });

  it("ignores non-fitting candidates when counting", () => {
    expect(
      findMatch(imported, [
        { id: "a", date: "2026-03-14", amount: -1250 },
        { id: "b", date: "2026-02-01", amount: -1250 },
        { id: "c", date: "2026-03-14", amount: -999 },
      ]),
    ).toBe("a");
  });

  it("returns null without candidates", () => {
    expect(findMatch(imported, [])).toBeNull();
  });

  it("works across month and year boundaries", () => {
    expect(
      findMatch({ date: "2027-01-03", amount: 100 }, [
        { id: "a", date: "2026-12-25", amount: 100 },
      ]),
    ).toBe("a");
  });
});

describe("date helpers", () => {
  it("computes day differences and shifts", () => {
    expect(daysBetween("2026-02-27", "2026-03-02")).toBe(3);
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("findMatch with scheduled occurrences among the candidates", () => {
  type Ref = { kind: "transaction"; id: string } | { kind: "occurrence"; schedule: string };
  const entered: Ref = { kind: "transaction", id: "t1" };
  const pending: Ref = { kind: "occurrence", schedule: "s1" };

  it("matches a pending occurrence when it is the only candidate", () => {
    expect(findMatch<Ref>(imported, [{ id: pending, date: "2026-03-18", amount: -1250 }])).toBe(
      pending,
    );
  });

  it("is ambiguous when a transaction and a pending occurrence both fit", () => {
    expect(
      findMatch<Ref>(imported, [
        { id: entered, date: "2026-03-15", amount: -1250 },
        { id: pending, date: "2026-03-18", amount: -1250 },
      ]),
    ).toBeNull();
  });

  it("still finds the transaction when the occurrence does not fit", () => {
    expect(
      findMatch<Ref>(imported, [
        { id: pending, date: "2026-03-30", amount: -1250 },
        { id: entered, date: "2026-03-15", amount: -1250 },
      ]),
    ).toBe(entered);
  });
});

describe("isPendingOccurrence", () => {
  it("covers the days after today up to the match window", () => {
    expect(isPendingOccurrence("2026-03-15", "2026-03-15")).toBe(false);
    expect(isPendingOccurrence("2026-03-16", "2026-03-15")).toBe(true);
    expect(isPendingOccurrence("2026-03-25", "2026-03-15")).toBe(true);
    expect(isPendingOccurrence("2026-03-26", "2026-03-15")).toBe(false);
  });
});
