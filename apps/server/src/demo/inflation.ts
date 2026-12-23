/**
 * An invented price index for the demo, about 2 % a year for Germany: the demo fetches nothing,
 * and no IMF data belongs in the repository.
 */
import type { Database } from "../db/client.ts";
import { priceIndex, priceOverview, priceSeries } from "../db/schema.ts";

const YEARS = 15;

export async function seedPriceIndex(db: Database, today: string): Promise<void> {
  const [year = 0, month = 1] = today.split("-").map(Number);
  // The latest published month lies two months back, as usual.
  const last = year * 12 + month - 3;
  const values = Array.from({ length: YEARS * 12 }, (_, i) => {
    const n = last - (YEARS * 12 - 1 - i);
    return {
      code: "DEU",
      month: `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}-01`,
      // A little season on top of the trend, so the chart does not look ruled.
      value: Math.round(100_000 * 1.02 ** (i / 12) + 200 * Math.sin(i / 2)) / 1000,
    };
  });
  const latestMonth = values.at(-1)?.month ?? today;
  await db.insert(priceSeries).values({ code: "DEU", frequency: "M", fetchedAt: new Date() });
  await db.insert(priceIndex).values(values);
  await db
    .insert(priceOverview)
    .values(
      ["DEU", "AUT", "CHE", "FRA"].map((code) => ({ code, frequency: "M" as const, latestMonth })),
    );
}
