/**
 * The demo data set (docs/development.md#demo-instance): a German two-person household with
 * about two and a half years of history, plus a small club budget. Pure and deterministic: the
 * same `today` gives the same data, and every date is relative to it, so a fresh seed always
 * looks current. `seed.ts` loads it through the API.
 *
 * Amounts are minor units (cents); negative = outflow.
 */

export type AccountType =
  | "checking"
  | "savings"
  | "credit_card"
  | "cash"
  | "loan"
  | "investment"
  | "other";

export interface DemoAccount {
  key: string;
  name: string;
  type: AccountType;
  /** Opening balance on the first day of the history; 0 = none. */
  startingBalance: number;
  /** Credit cards: use a payment category (ADR 0016). */
  paymentCategory?: boolean;
  /** Closed after the history has been entered (its balance must be 0 by then). */
  closed?: boolean;
  /** Loan terms (ADR 0029), stored once the schedules exist: repaid from the scheduled payments. */
  loan?: { interestRate: number };
  /** Investment terms (ADR 0031): the expected return and a plan target. */
  investment?: { expectedReturn: number; targetAmount: number };
}

export type DemoTarget =
  | { type: "balance"; amount: number }
  | { type: "balance_by_date"; amount: number; month: string }
  | {
      type: "set_aside" | "refill";
      amount: number;
      unit: "weeks" | "months" | "years";
      count: number;
      due: string;
    };

export interface DemoCategory {
  key: string;
  name: string;
  icon: string;
  target?: DemoTarget;
  /** Debt category of this tracking account (ADR 0020). */
  debtAccount?: string;
}

export interface DemoGroup {
  name: string;
  categories: DemoCategory[];
}

export interface DemoSplitLine {
  amount: number;
  category: string;
  memo?: string;
}

export interface DemoTransaction {
  account: string;
  date: string;
  amount: number;
  payee?: string;
  /** Category key; "income" is the budget's income category. */
  category?: string;
  /** The other account of a transfer. */
  transfer?: string;
  splits?: DemoSplitLine[];
  memo?: string;
  tags?: string[];
  /** Came in through the bank import and is not reviewed yet (shown under "to review"). */
  imported?: { remittance: string; iban: string };
}

export interface DemoSchedule {
  account: string;
  date: string;
  frequency: { unit: "once" | "day" | "week" | "month" | "year"; interval: number };
  amount: number;
  payee?: string;
  category?: string;
  transfer?: string;
  memo?: string;
}

export interface DemoRule {
  field: "payee" | "memo";
  operator: "contains" | "equals" | "starts_with";
  value: string;
  setPayeeName?: string;
  setCategory?: string;
}

export interface DemoBudget {
  name: string;
  /** First day of the history: the accounts' opening balances are booked on it. */
  start: string;
  accounts: DemoAccount[];
  groups: DemoGroup[];
  tags: { key: string; name: string; color: string }[];
  transactions: DemoTransaction[];
  /** Assigned amount per month ("YYYY-MM") and category key. */
  assignments: Record<string, Record<string, number>>;
  /**
   * After a month's assignments, what is left to assign beyond `keep[month]` (default 0) goes to
   * these categories in order, each up to its limit (total assigned over all months).
   */
  topUp: { category: string; limit: number }[];
  keep: Record<string, number>;
  schedules: DemoSchedule[];
  rules: DemoRule[];
  /** Accounts whose cleared transactions are reconciled at the end. */
  reconcile: string[];
}

export interface DemoPerson {
  name: string;
  email: string;
  password: string;
}

export interface DemoDataset {
  /** Owner of the instance and of both workspaces. */
  owner: DemoPerson;
  /** Joins the household budget as an editor. */
  partner: DemoPerson;
  /** An open invitation to the household budget. */
  invitation: { email: string; role: "viewer" };
  household: DemoBudget;
  club: DemoBudget;
}

export const DEMO_LOGIN = { email: "demo@example.com", password: "demo-demo-demo" } as const;

// --- Dates ("YYYY-MM-DD", UTC calendar arithmetic) ------------------------------------------

const parse = (date: string) => new Date(`${date}T00:00:00Z`);
const format = (date: Date) => date.toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, "0");

export function addDays(date: string, days: number): string {
  const d = parse(date);
  d.setUTCDate(d.getUTCDate() + days);
  return format(d);
}

export function addMonths(month: string, months: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const index = y * 12 + (m - 1) + months;
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
}

const daysInMonth = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** The given day of a month, clamped to its last day. */
const dayOf = (month: string, day: number) => `${month}-${pad(Math.min(day, daysInMonth(month)))}`;

/** The first date after `today` that falls on `day` of a month (clamped), at most `every` months apart. */
function nextMonthly(today: string, day: number, months: readonly number[] | null = null) {
  for (let i = 0; i < 24; i++) {
    const month = addMonths(today.slice(0, 7), i);
    const date = dayOf(month, day);
    const m = Number(month.slice(5, 7));
    if (date > today && (months === null || months.includes(m))) return date;
  }
  throw new Error("no next date");
}

// --- Randomness (seeded, so every seed gives the same data) ----------------------------------

function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    /** A whole number of cents in [min, max]; `step` rounds it (10 = to 10 cents). */
    cents: (min: number, max: number, step = 1) =>
      Math.round((min + next() * (max - min)) / step) * step,
    int: (min: number, max: number) => Math.floor(min + next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
    /** Roughly normal (sum of uniforms) with mean 0 and standard deviation 1. */
    normal: () => next() + next() + next() + next() + next() + next() - 3,
  };
}

// --- The household budget ---------------------------------------------------------------------

const HOUSEHOLD_ACCOUNTS: DemoAccount[] = [
  { key: "giro", name: "Girokonto", type: "checking", startingBalance: 215_000 },
  { key: "joint", name: "Gemeinschaftskonto", type: "checking", startingBalance: 90_000 },
  { key: "savings", name: "Tagesgeld", type: "savings", startingBalance: 650_000 },
  {
    key: "card",
    name: "Kreditkarte",
    type: "credit_card",
    startingBalance: 0,
    paymentCategory: true,
  },
  { key: "cash", name: "Bargeld", type: "cash", startingBalance: 8_000 },
  {
    key: "passbook",
    name: "Altes Sparbuch",
    type: "savings",
    startingBalance: 120_000,
    closed: true,
  },
  {
    key: "depot",
    name: "ETF-Depot",
    type: "investment",
    startingBalance: 420_000,
    // 6 % p.a. expected, 40.000 € as the plan target.
    investment: { expectedReturn: 6_000_000, targetAmount: 4_000_000 },
  },
  {
    key: "loan",
    name: "Autokredit",
    type: "loan",
    startingBalance: -1_480_000,
    // 4.9 % p.a., like the interest in the history below.
    loan: { interestRate: 4_900_000 },
  },
];

const GROCERS = ["REWE", "EDEKA", "ALDI SÜD", "Lidl", "Kaufland", "denn's Biomarkt"];
const CAFES = ["Café Extrablatt", "Coffee Fellows", "Bäckerei Schmitz", "Espresso Bar Nord"];
const RESTAURANTS = [
  "Trattoria Da Michele",
  "Sushi Ya",
  "Brauhaus Sünner",
  "Pho Saigon",
  "Burgerwerk",
  "Taverna Olympia",
];
const NIGHT_OUT = ["Cinedom", "Bar Centrale", "Gloria Theater", "Bowling Center", "E-Werk"];
const CLOTHING = ["H&M", "Zalando", "Decathlon", "C&A", "Uniqlo"];
const HOUSEHOLD_SHOPS = ["IKEA", "Bauhaus", "Amazon", "Tchibo", "Depot"];
const HOBBY_SHOPS = ["Thalia", "Steam", "Amazon", "Modulor", "Musikhaus Thomann"];
const FUEL = ["Aral", "Shell", "JET", "Esso"];
const VACATIONS = [
  {
    place: "Dänemark",
    stay: "Feriehus Lønstrup",
    shops: ["Netto Hjørring", "Rema 1000", "Fiskehuset Skagen", "Café Vesterhavet", "Lego House"],
  },
  {
    place: "Gardasee",
    stay: "Agriturismo Le Vigne",
    shops: ["Conad Malcesine", "Gelateria Riva", "Ristorante Al Porto", "Funivia Monte Baldo"],
  },
  {
    place: "Schottland",
    stay: "Cottage Isle of Skye",
    shops: ["Tesco Portree", "Talisker Distillery", "The Old Inn", "Co-op Broadford"],
  },
];

function householdGroups(today: string): DemoGroup[] {
  const month = today.slice(0, 7);
  return [
    {
      name: "Fixkosten",
      categories: [
        {
          key: "rent",
          name: "Miete",
          icon: "🏠",
          target: {
            type: "set_aside",
            amount: 115_000,
            unit: "months",
            count: 1,
            due: nextMonthly(today, 1),
          },
        },
        {
          key: "power",
          name: "Strom",
          icon: "⚡",
          target: {
            type: "set_aside",
            amount: 7_800,
            unit: "months",
            count: 1,
            due: nextMonthly(today, 15),
          },
        },
        { key: "internet", name: "Internet & Handy", icon: "📱" },
        {
          key: "broadcast",
          name: "Rundfunkbeitrag",
          icon: "📺",
          target: {
            type: "set_aside",
            amount: 5_508,
            unit: "months",
            count: 3,
            due: nextMonthly(today, 15, [2, 5, 8, 11]),
          },
        },
        {
          key: "insurance",
          name: "Versicherungen",
          icon: "🛡️",
          target: {
            type: "set_aside",
            amount: 41_920,
            unit: "years",
            count: 1,
            due: nextMonthly(today, 1, [3]),
          },
        },
        {
          key: "ticket",
          name: "Deutschlandticket",
          icon: "🚆",
          target: {
            type: "set_aside",
            amount: 12_600,
            unit: "months",
            count: 1,
            due: nextMonthly(today, 1),
          },
        },
      ],
    },
    {
      name: "Alltag",
      categories: [
        {
          key: "groceries",
          name: "Lebensmittel",
          icon: "🛒",
          target: { type: "refill", amount: 68_000, unit: "months", count: 1, due: `${month}-01` },
        },
        { key: "drugstore", name: "Drogerie", icon: "🧴" },
        {
          key: "restaurants",
          name: "Restaurants & Café",
          icon: "🍝",
          target: { type: "refill", amount: 15_000, unit: "months", count: 1, due: `${month}-01` },
        },
        { key: "clothing", name: "Kleidung", icon: "👕" },
        { key: "household", name: "Haushalt", icon: "🧹" },
        { key: "health", name: "Arzt & Apotheke", icon: "💊" },
      ],
    },
    {
      name: "Mobilität",
      categories: [
        { key: "fuel", name: "Tanken", icon: "⛽" },
        {
          key: "carInsurance",
          name: "Kfz-Versicherung",
          icon: "🚗",
          target: {
            type: "set_aside",
            amount: 53_820,
            unit: "years",
            count: 1,
            due: nextMonthly(today, 2, [1]),
          },
        },
        { key: "workshop", name: "Werkstatt & TÜV", icon: "🔧" },
      ],
    },
    {
      name: "Freizeit",
      categories: [
        {
          key: "streaming",
          name: "Streaming",
          icon: "🎬",
          target: { type: "refill", amount: 3_200, unit: "months", count: 1, due: `${month}-01` },
        },
        { key: "fitness", name: "Fitnessstudio", icon: "🏋️" },
        { key: "hobbies", name: "Hobbys & Bücher", icon: "📚" },
        { key: "nightOut", name: "Ausgehen", icon: "🍻" },
      ],
    },
    {
      name: "Sparziele",
      categories: [
        {
          key: "emergency",
          name: "Notgroschen",
          icon: "🛟",
          target: { type: "balance", amount: 1_000_000 },
        },
        {
          key: "vacation",
          name: "Urlaub",
          icon: "✈️",
          target: {
            type: "balance_by_date",
            amount: 300_000,
            month: nextMonthly(today, 1, [7]).slice(0, 7),
          },
        },
        {
          key: "christmas",
          name: "Weihnachten",
          icon: "🎄",
          target: {
            type: "set_aside",
            amount: 72_000,
            unit: "years",
            count: 1,
            due: nextMonthly(today, 1, [12]),
          },
        },
        { key: "gifts", name: "Geschenke", icon: "🎁" },
        {
          key: "bike",
          name: "Neues Fahrrad",
          icon: "🚲",
          target: { type: "balance_by_date", amount: 180_000, month: addMonths(month, 5) },
        },
        {
          key: "nextCar",
          name: "Nächstes Auto",
          icon: "🚙",
          target: { type: "balance", amount: 1_500_000 },
        },
        { key: "reserve", name: "Rücklage Anschaffungen", icon: "🛋️" },
        { key: "etf", name: "ETF-Sparplan", icon: "📈" },
      ],
    },
    {
      name: "Kredite",
      categories: [{ key: "loan", name: "Autokredit", icon: "🏦", debtAccount: "loan" }],
    },
  ];
}

/** What is assigned every month to a category that has no other plan. */
const MONTHLY_PLAN: Record<string, number> = {
  rent: 115_000,
  power: 7_800,
  internet: 6_500,
  broadcast: 1_836,
  insurance: 3_500,
  ticket: 12_600,
  groceries: 68_000,
  drugstore: 7_000,
  restaurants: 15_000,
  clothing: 7_000,
  household: 5_000,
  health: 3_000,
  fuel: 16_500,
  carInsurance: 4_500,
  workshop: 8_500,
  streaming: 3_200,
  fitness: 5_000,
  hobbies: 4_000,
  nightOut: 6_000,
  vacation: 25_000,
  christmas: 6_000,
  gifts: 2_000,
  etf: 30_000,
  loan: 28_900,
};

function household(today: string, months: number): DemoBudget {
  const rng = random(20261127);
  const currentMonth = today.slice(0, 7);
  const firstMonth = addMonths(currentMonth, -months);
  const start = `${firstMonth}-01`;
  const transactions: DemoTransaction[] = [];
  const balance: Record<string, number> = Object.fromEntries(
    HOUSEHOLD_ACCOUNTS.map((a) => [a.key, a.startingBalance]),
  );
  const cardCharges: Record<string, number> = {};

  function add(t: DemoTransaction) {
    if (t.date > today || t.date < start) return;
    transactions.push(t);
    balance[t.account] = (balance[t.account] ?? 0) + t.amount;
    if (t.transfer) balance[t.transfer] = (balance[t.transfer] ?? 0) - t.amount;
    if (t.account === "card" && !t.transfer) {
      const month = t.date.slice(0, 7);
      cardCharges[month] = (cardCharges[month] ?? 0) + t.amount;
    }
  }
  const spend = (
    date: string,
    account: string,
    amount: number,
    payee: string,
    category: string,
    extra: Partial<DemoTransaction> = {},
  ) => add({ account, date, amount: -amount, payee, category, ...extra });
  const transfer = (date: string, from: string, to: string, amount: number, memo?: string) =>
    add({ account: from, date, amount: -amount, transfer: to, ...(memo && { memo }) });

  let nextFuel = addDays(start, 4);
  const birthdays = ["03-09", "05-21", "07-03", "09-28", "12-02"];

  for (let date = start; date <= today; date = addDays(date, 1)) {
    const month = date.slice(0, 7);
    const year = Number(date.slice(0, 4));
    const m = Number(date.slice(5, 7));
    const d = Number(date.slice(8, 10));
    const weekday = parse(date).getUTCDay(); // 0 = Sunday
    const lastDay = d === daysInMonth(month);
    const vacation = VACATIONS[year % VACATIONS.length] as (typeof VACATIONS)[number];

    // Fixed monthly payments.
    if (d === 1) {
      spend(date, "joint", 115_000, "Hausverwaltung Kramer", "rent", {
        memo: "Miete inkl. Nebenkosten",
      });
      spend(date, "giro", 12_600, "DB Vertrieb GmbH", "ticket", { memo: "Deutschlandticket ×2" });
      spend(date, "giro", 4_980, "FitX", "fitness", { memo: "Mitgliedsbeitrag 2 Personen" });
      add({ account: "giro", date, amount: -28_900, transfer: "loan", memo: "Rate Autokredit" });
    }
    if (d === 2) {
      add({
        account: "giro",
        date,
        amount: -30_000,
        transfer: "depot",
        category: "etf",
        memo: "Sparplan MSCI World",
      });
    }
    if (d === 3)
      spend(date, "joint", 4_495, "Telekom Deutschland", "internet", { memo: "MagentaZuhause L" });
    if (d === 5) spend(date, "card", 1_399, "Netflix", "streaming");
    if (d === 7) spend(date, "giro", 2_000, "congstar", "internet", { memo: "2 Handyverträge" });
    if (d === 12) spend(date, "giro", 1_799, "Spotify", "streaming", { memo: "Premium Duo" });
    if (d === 15)
      spend(date, "joint", 7_800, "Stadtwerke Köln", "power", { memo: "Abschlag Strom" });
    if (d === 15 && [2, 5, 8, 11].includes(m)) {
      spend(date, "joint", 5_508, "Rundfunk ARD ZDF DRadio", "broadcast");
    }
    if (d === 22) {
      const due = -(cardCharges[addMonths(month, -1)] ?? 0);
      if (due > 0) transfer(date, "giro", "card", due, "Kreditkartenabrechnung");
    }
    if (d === 27) {
      add({
        account: "giro",
        date,
        amount: m === 11 ? 289_000 + 145_000 : 289_000,
        payee: "Nordlicht Software GmbH",
        category: "income",
        memo: m === 11 ? "Gehalt inkl. Weihnachtsgeld" : "Gehalt",
      });
    }
    if (d === 28) {
      add({
        account: "joint",
        date,
        amount: 164_000,
        payee: "Kita Sonnenschein gGmbH",
        category: "income",
        memo: "Gehalt",
      });
      transfer(date, "giro", "savings", 90_000, "Sparrate");
    }
    if (lastDay) {
      const interest = Math.round(((balance.savings ?? 0) * 0.0225) / 12);
      if (interest > 0) {
        add({
          account: "savings",
          date,
          amount: interest,
          payee: "Tagesgeld Zinsen",
          category: "income",
        });
      }
      const market = Math.round((balance.depot ?? 0) * (0.006 + 0.03 * rng.normal()));
      add({ account: "depot", date, amount: market, payee: "Wertentwicklung" });
      add({
        account: "loan",
        date,
        amount: Math.round(((balance.loan ?? 0) * 0.049) / 12),
        payee: "Santander Consumer Bank",
        memo: "Zinsen",
      });
    }

    // Yearly payments.
    if (m === 1 && d === 2)
      spend(date, "giro", 53_820, "HUK-COBURG", "carInsurance", {
        memo: "Kfz-Haftpflicht & Teilkasko",
      });
    if (m === 3 && d === 1) {
      spend(date, "giro", 6_840, "Haftpflichtkasse", "insurance", { memo: "Privathaftpflicht" });
      spend(date, "giro", 11_280, "Allianz", "insurance", { memo: "Hausratversicherung" });
    }
    if (m === 10 && d === 1)
      spend(date, "giro", 23_800, "ARAG", "insurance", { memo: "Rechtsschutz" });
    if (m === 6 && d === 14) {
      add({
        account: "giro",
        date,
        amount: rng.cents(38_000, 92_000),
        payee: "Finanzamt Köln-Mitte",
        category: "income",
        memo: `Einkommensteuer ${year - 1}`,
        tags: ["tax"],
      });
    }
    if (m === 4 && d === 11)
      spend(date, "giro", 38_940, "A.T.U", "workshop", { memo: "Reifenwechsel & Bremsen" });
    if (m === 10 && d === 18)
      spend(date, "giro", 61_200, "Autohaus Becker", "workshop", { memo: "Inspektion & TÜV" });
    if (m === 9 && d === 9)
      spend(date, "giro", 18_000, "Zahnarztpraxis Dr. Yilmaz", "health", {
        memo: "Professionelle Zahnreinigung ×2",
      });

    // Cash: withdraw before it runs out.
    if ((balance.cash ?? 0) < 3_000) transfer(date, "giro", "cash", 10_000, "Geldautomat");

    // Everyday spending.
    if (weekday !== 0 && rng.chance(0.5)) {
      spend(
        date,
        rng.chance(0.5) ? "joint" : "giro",
        rng.cents(800, 7_400),
        rng.pick(GROCERS),
        "groceries",
      );
    }
    if (weekday !== 0 && rng.chance(0.3)) {
      spend(date, "cash", rng.cents(260, 920, 10), "Bäckerei Schmitz", "groceries");
    }
    if (weekday === 6 && rng.chance(0.6)) {
      spend(date, "cash", rng.cents(800, 2_600, 10), "Wochenmarkt", "groceries");
    }
    if (rng.chance(0.12)) {
      const amount = rng.cents(450, 3_800);
      const payee = rng.pick(["dm-drogerie markt", "Rossmann"]);
      if (rng.chance(0.3)) {
        const food = rng.cents(200, Math.max(300, Math.floor(amount / 2)));
        add({
          account: "giro",
          date,
          amount: -amount,
          payee,
          splits: [
            { amount: -(amount - food), category: "drugstore" },
            { amount: -food, category: "groceries", memo: "Babynahrung & Snacks" },
          ],
        });
      } else spend(date, "giro", amount, payee, "drugstore");
    }
    if (rng.chance(0.14)) {
      spend(
        date,
        rng.chance(0.5) ? "cash" : "giro",
        rng.cents(320, 890, 10),
        rng.pick(CAFES),
        "restaurants",
      );
    }
    if ((weekday === 5 || weekday === 6) && rng.chance(0.25)) {
      spend(
        date,
        rng.chance(0.5) ? "card" : "giro",
        rng.cents(2_200, 6_800, 10),
        rng.pick(RESTAURANTS),
        "restaurants",
      );
    }
    if (rng.chance(0.03)) spend(date, "card", rng.cents(2_400, 4_100), "Lieferando", "restaurants");
    if ((weekday === 5 || weekday === 6) && rng.chance(0.2)) {
      spend(date, "giro", rng.cents(1_800, 4_600, 10), rng.pick(NIGHT_OUT), "nightOut");
    }
    if (rng.chance(0.03)) {
      const shop = rng.pick(CLOTHING);
      spend(date, shop === "Zalando" ? "card" : "giro", rng.cents(1_999, 12_900), shop, "clothing");
    }
    if (rng.chance(0.035)) {
      const shop = rng.pick(HOUSEHOLD_SHOPS);
      const amount = rng.cents(899, 8_900);
      if (shop === "Amazon" && rng.chance(0.5)) {
        const hobby = rng.cents(500, Math.max(600, Math.floor(amount / 2)));
        add({
          account: "card",
          date,
          amount: -amount,
          payee: shop,
          splits: [
            { amount: -(amount - hobby), category: "household", memo: "Küchenkram" },
            { amount: -hobby, category: "hobbies", memo: "Buch" },
          ],
        });
      } else spend(date, shop === "Amazon" ? "card" : "giro", amount, shop, "household");
    }
    if (rng.chance(0.045)) {
      const shop = rng.pick(HOBBY_SHOPS);
      const work = shop === "Thalia" && rng.chance(0.3);
      spend(
        date,
        shop === "Amazon" || shop === "Steam" ? "card" : "giro",
        rng.cents(799, 4_500),
        shop,
        "hobbies",
        {
          ...(work && { memo: "Fachbuch", tags: ["tax", "work"] }),
        },
      );
    }
    if (rng.chance(0.025)) {
      spend(
        date,
        "giro",
        rng.cents(450, 3_500),
        rng.pick(["Apotheke am Dom", "Hausarztpraxis Neumann"]),
        "health",
      );
    }
    if (date >= nextFuel) {
      spend(date, "giro", rng.cents(5_200, 7_800), rng.pick(FUEL), "fuel");
      nextFuel = addDays(date, rng.int(10, 14));
    }
    if (birthdays.includes(date.slice(5))) {
      spend(
        date,
        rng.chance(0.5) ? "card" : "giro",
        rng.cents(2_500, 7_000),
        rng.pick(["Amazon", "Thalia", "Blumen Rosenrot", "Tchibo"]),
        "gifts",
        {
          memo: "Geburtstagsgeschenk",
        },
      );
    }
    if (((m === 11 && d >= 15) || (m === 12 && d <= 22)) && rng.chance(0.18)) {
      spend(
        date,
        rng.chance(0.6) ? "card" : "giro",
        rng.cents(1_500, 9_000),
        rng.pick(["Amazon", "Thalia", "Spielwaren Kaufhold", "Galeria", "Manufactum"]),
        "christmas",
      );
    }
    if (m === 12 && d === 10)
      spend(date, "cash", 3_850, "Weihnachtsmarkt", "christmas", { memo: "Glühwein & Mandeln" });

    // Vacation: booked in spring, two weeks in August, all on the credit card.
    if (m === 3 && d === 20) {
      spend(date, "card", rng.cents(110_000, 140_000, 100), vacation.stay, "vacation", {
        memo: `Unterkunft ${vacation.place}`,
        tags: ["vacation"],
      });
    }
    if (m === 5 && d === 6) {
      spend(date, "card", rng.cents(32_000, 52_000), "DB Fernverkehr", "vacation", {
        memo: `Anreise ${vacation.place}`,
        tags: ["vacation"],
      });
    }
    if (m === 8 && d >= 4 && d <= 17 && rng.chance(0.8)) {
      spend(date, "card", rng.cents(1_200, 9_500), rng.pick(vacation.shops), "vacation", {
        tags: ["vacation"],
      });
    }
  }

  // The old passbook was emptied into the savings account early on, then closed.
  transfer(addDays(start, 40), "passbook", "savings", 120_000, "Sparbuch aufgelöst");

  // A big purchase a few days ago overspends the household category (shown as overspent).
  spend(addDays(today, -3), "giro", 54_900, "MediaMarkt", "household", { memo: "Waschmaschine" });

  markImports(transactions, today);
  transactions.push({
    account: "giro",
    date: addDays(today, -1),
    amount: -2_500,
    payee: "PayPal",
    memo: "Kleinanzeigen Kinderwagen",
    imported: {
      remittance:
        "EREF+1038273645 MREF+5PLK224J9XYZ CRED+LU96ZZZ0000000000000000058 SVWZ+Kleinanzeigen Kinderwagen",
      iban: "LU89751000135104200E",
    },
  });

  // Assignments: the plan, the savings goals only since they exist, a gap in the current month.
  const assignments: Record<string, Record<string, number>> = {};
  for (let month = firstMonth; month <= currentMonth; month = addMonths(month, 1)) {
    const plan = { ...MONTHLY_PLAN };
    if (month >= addMonths(currentMonth, -6)) plan.bike = 15_000;
    if (month === currentMonth) {
      plan.bike = 0;
      plan.clothing = 0;
      plan.gifts = 0;
      plan.restaurants = 10_000;
    }
    assignments[month] = plan;
  }

  return {
    name: "Haushalt",
    accounts: HOUSEHOLD_ACCOUNTS,
    start,
    groups: householdGroups(today),
    tags: [
      { key: "vacation", name: "Urlaub", color: "#1c7ed6" },
      { key: "tax", name: "Steuer", color: "#e8590c" },
      { key: "work", name: "Arbeit", color: "#7048e8" },
    ],
    transactions,
    assignments,
    topUp: [
      { category: "emergency", limit: 1_000_000 },
      { category: "nextCar", limit: 1_500_000 },
      { category: "reserve", limit: Number.MAX_SAFE_INTEGER },
    ],
    keep: { [currentMonth]: 38_000 },
    schedules: [
      {
        account: "joint",
        date: nextMonthly(today, 1),
        frequency: { unit: "month", interval: 1 },
        amount: -115_000,
        payee: "Hausverwaltung Kramer",
        category: "rent",
        memo: "Miete inkl. Nebenkosten",
      },
      {
        account: "giro",
        date: nextMonthly(today, 27),
        frequency: { unit: "month", interval: 1 },
        amount: 289_000,
        payee: "Nordlicht Software GmbH",
        category: "income",
        memo: "Gehalt",
      },
      {
        account: "joint",
        date: nextMonthly(today, 28),
        frequency: { unit: "month", interval: 1 },
        amount: 164_000,
        payee: "Kita Sonnenschein gGmbH",
        category: "income",
        memo: "Gehalt",
      },
      {
        account: "giro",
        date: nextMonthly(today, 1),
        frequency: { unit: "month", interval: 1 },
        amount: -28_900,
        transfer: "loan",
        memo: "Rate Autokredit",
      },
      {
        account: "giro",
        date: nextMonthly(today, 28),
        frequency: { unit: "month", interval: 1 },
        amount: -90_000,
        transfer: "savings",
        memo: "Sparrate",
      },
      {
        account: "card",
        date: nextMonthly(today, 5),
        frequency: { unit: "month", interval: 1 },
        amount: -1_399,
        payee: "Netflix",
        category: "streaming",
      },
      {
        account: "giro",
        date: nextMonthly(today, 12),
        frequency: { unit: "month", interval: 1 },
        amount: -1_799,
        payee: "Spotify",
        category: "streaming",
        memo: "Premium Duo",
      },
      {
        account: "joint",
        date: nextMonthly(today, 15),
        frequency: { unit: "month", interval: 1 },
        amount: -7_800,
        payee: "Stadtwerke Köln",
        category: "power",
        memo: "Abschlag Strom",
      },
      {
        account: "joint",
        date: nextMonthly(today, 15, [2, 5, 8, 11]),
        frequency: { unit: "month", interval: 3 },
        amount: -5_508,
        payee: "Rundfunk ARD ZDF DRadio",
        category: "broadcast",
      },
      {
        account: "giro",
        date: nextMonthly(today, 2, [1]),
        frequency: { unit: "year", interval: 1 },
        amount: -53_820,
        payee: "HUK-COBURG",
        category: "carInsurance",
        memo: "Kfz-Haftpflicht & Teilkasko",
      },
    ],
    rules: [
      { field: "payee", operator: "contains", value: "REWE", setCategory: "groceries" },
      { field: "payee", operator: "starts_with", value: "AMZN", setPayeeName: "Amazon" },
      { field: "payee", operator: "starts_with", value: "PAYPAL", setPayeeName: "PayPal" },
      { field: "memo", operator: "contains", value: "Deutschlandticket", setCategory: "ticket" },
      {
        field: "payee",
        operator: "contains",
        value: "Stadtwerke",
        setPayeeName: "Stadtwerke Köln",
        setCategory: "power",
      },
    ],
    reconcile: ["giro", "joint"],
  };
}

/**
 * The last days of the checking account came in through the bank import and wait for review,
 * like a sync this morning.
 */
function markImports(transactions: DemoTransaction[], today: string) {
  const since = addDays(today, -5);
  let n = 0;
  for (const t of transactions) {
    if (t.account !== "giro" || t.date < since || t.transfer) continue;
    n += 1;
    const ref = String(4_000_000_000 + n * 7_919);
    const [y, m, d] = t.date.split("-");
    const text = t.memo ?? `${t.payee ?? ""} Kartenzahlung girocard ${d}.${m}.${y}`;
    t.imported = {
      remittance: `EREF+${ref} SVWZ+${text}`,
      iban: `DE${String(10 + n).padStart(2, "0")}370400440532013${String(n).padStart(3, "0")}`,
    };
  }
}

// --- The club budget --------------------------------------------------------------------------

function club(today: string, months: number): DemoBudget {
  const rng = random(1897);
  const currentMonth = today.slice(0, 7);
  const firstMonth = addMonths(currentMonth, -Math.min(months, 12));
  const start = `${firstMonth}-01`;
  const transactions: DemoTransaction[] = [];
  const add = (t: DemoTransaction) => {
    if (t.date >= start && t.date <= today) transactions.push(t);
  };
  const assignments: Record<string, Record<string, number>> = {};

  for (let month = firstMonth; month <= currentMonth; month = addMonths(month, 1)) {
    const m = Number(month.slice(5, 7));
    const winter = m >= 10 || m <= 3;
    add({
      account: "bank",
      date: `${month}-03`,
      amount: 16_800,
      payee: "Mitglieder",
      category: "income",
      memo: "Beiträge (Sammellastschrift)",
    });
    if (winter)
      add({
        account: "bank",
        date: `${month}-05`,
        amount: -9_000,
        payee: "Sportamt der Stadt",
        category: "hall",
        memo: "Hallenzeit Ergometertraining",
      });
    if (rng.chance(0.4))
      add({
        account: "bank",
        date: `${month}-${pad(rng.int(8, 25))}`,
        amount: -rng.cents(1_500, 14_000),
        payee: rng.pick(["Bootsbau Wintersberger", "Bauhaus", "Rudershop Concept2"]),
        category: "boats",
      });
    if (rng.chance(0.5))
      add({
        account: "cash",
        date: `${month}-${pad(rng.int(8, 25))}`,
        amount: -rng.cents(500, 3_000),
        payee: "Getränke Hoffmann",
        category: "events",
        memo: "Getränke Clubabend",
      });
    if (m === 6)
      add({
        account: "bank",
        date: `${month}-20`,
        amount: -rng.cents(18_000, 26_000),
        payee: "Regattaverein",
        category: "regatta",
        memo: "Meldegelder Frühjahrsregatta",
      });
    if (m === 2)
      add({
        account: "bank",
        date: `${month}-01`,
        amount: -24_600,
        payee: "ARAG Sportversicherung",
        category: "clubInsurance",
      });
    assignments[month] = {
      hall: winter ? 9_000 : 0,
      boats: 4_500,
      events: 1_500,
      regatta: 2_000,
      clubInsurance: 2_050,
    };
  }

  return {
    name: "Ruderclub Kasse",
    start,
    accounts: [
      { key: "bank", name: "Vereinskonto", type: "checking", startingBalance: 184_000 },
      { key: "cash", name: "Barkasse", type: "cash", startingBalance: 12_000 },
    ],
    groups: [
      {
        name: "Laufende Kosten",
        categories: [
          { key: "hall", name: "Hallenmiete", icon: "🏟️" },
          { key: "boats", name: "Bootswartung", icon: "🚣" },
          {
            key: "clubInsurance",
            name: "Versicherung",
            icon: "🛡️",
            target: {
              type: "set_aside",
              amount: 24_600,
              unit: "years",
              count: 1,
              due: nextMonthly(today, 1, [2]),
            },
          },
        ],
      },
      {
        name: "Veranstaltungen",
        categories: [
          { key: "events", name: "Clubabende", icon: "🎉" },
          { key: "regatta", name: "Regatta-Meldegelder", icon: "🏁" },
        ],
      },
    ],
    tags: [],
    transactions,
    assignments,
    topUp: [],
    keep: {},
    schedules: [],
    rules: [],
    reconcile: [],
  };
}

/** The whole data set for `today` with `months` full months of history before the current one. */
export function demoDataset({
  today,
  months = 30,
}: {
  today: string;
  months?: number;
}): DemoDataset {
  return {
    owner: { name: "Alex", ...DEMO_LOGIN },
    partner: { name: "Sam", email: "sam@example.com", password: DEMO_LOGIN.password },
    invitation: { email: "oma.ilse@example.com", role: "viewer" },
    household: household(today, months),
    club: club(today, months),
  };
}
