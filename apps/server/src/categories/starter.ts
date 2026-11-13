/** Starter categories offered for a budget that has none yet, per language. */
export const starterSet = {
  de: [
    {
      name: "Fixkosten",
      categories: ["Miete", "Strom", "Internet & Handy", "Versicherungen", "Abos"],
    },
    { name: "Alltag", categories: ["Lebensmittel", "Drogerie", "Mobilität", "Restaurant & Café"] },
    { name: "Rücklagen", categories: ["Notgroschen", "Urlaub", "Anschaffungen", "Geschenke"] },
    { name: "Spaß", categories: ["Freizeit", "Hobbys"] },
  ],
  en: [
    {
      name: "Fixed costs",
      categories: ["Rent", "Electricity", "Internet & phone", "Insurance", "Subscriptions"],
    },
    { name: "Everyday", categories: ["Groceries", "Drugstore", "Transport", "Eating out"] },
    { name: "Savings", categories: ["Emergency fund", "Vacation", "Big purchases", "Gifts"] },
    { name: "Fun", categories: ["Leisure", "Hobbies"] },
  ],
} as const;
