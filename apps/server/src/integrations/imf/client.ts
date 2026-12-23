/**
 * The IMF's consumer price indexes over its SDMX 2.1 API, without a key
 * (docs/integrations/imf.md). Only the requested region goes out; an unknown series answers
 * HTTP 200 without values.
 */
const BASE = "https://api.imf.org/external/sdmx/2.1/data";
const CSV = "application/vnd.sdmx.data+csv;version=1.0.0";
const TIMEOUT_MS = 90_000;

export type Frequency = "M" | "Q";

export interface Observation {
  code: string;
  /** "2026-10"; a quarter is its middle month. */
  month: string;
  value: number;
}

/** RFC 4180: quoted fields may contain commas, quotes (doubled) and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length > 0) rows.push([...row, field]);
  return rows;
}

/** "2026-M09" → "2026-09", "2026-Q3" → "2026-08". */
export function periodMonth(period: string): string | null {
  const match = /^(\d{4})-(M(0[1-9]|1[0-2])|Q([1-4]))$/.exec(period);
  if (!match) return null;
  const month = match[3] ?? String(Number(match[4]) * 3 - 1).padStart(2, "0");
  return `${match[1]}-${month}`;
}

async function observations(fetch: typeof globalThis.fetch, path: string): Promise<Observation[]> {
  const res = await fetch(`${BASE}/${path}`, {
    headers: { accept: CSV },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`IMF answered HTTP ${res.status}`);
  const [header, ...rows] = parseCsv(await res.text());
  const column = (name: string) => header?.indexOf(name) ?? -1;
  const [code, period, value] = ["COUNTRY", "TIME_PERIOD", "OBS_VALUE"].map(column) as [
    number,
    number,
    number,
  ];
  if (code < 0 || period < 0 || value < 0) throw new Error("IMF answered something else than CSV");
  return rows.flatMap((row) => {
    const month = periodMonth(row[period] ?? "");
    const number = Number(row[value]);
    const found = row[code];
    // Zero stands for "no value" in old parts of some series: a gap, not a price level.
    return month && found && Number.isFinite(number) && number > 0
      ? [{ code: found, month, value: number }]
      : [];
  });
}

/** Where a region's series lives: the dataflow and the key without the frequency. */
function seriesPath(region: string, frequency: Frequency): string {
  if (region === "G163") return `CPI/G163.HICP._T.IX.${frequency}`;
  if (region === "G001" || /^U\d{3}$/.test(region)) return `CPI_WCA/${region}.CPI._T.IX.M`;
  return `CPI/${region}.CPI._T.IX.${frequency}`;
}

/** The whole series of one region. */
export async function fetchSeries(
  fetch: typeof globalThis.fetch,
  region: string,
  frequency: Frequency,
): Promise<Observation[]> {
  const rows = await observations(fetch, seriesPath(region, frequency));
  return rows.filter((row) => row.code === region);
}

/** The latest value of every country's series of one frequency. */
export async function fetchOverview(
  fetch: typeof globalThis.fetch,
  frequency: Frequency,
): Promise<Observation[]> {
  const rows = await observations(fetch, `CPI/.CPI._T.IX.${frequency}?lastNObservations=1`);
  return rows.filter((row) => /^[A-Z]{3}$/.test(row.code));
}
