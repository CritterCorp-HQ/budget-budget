/** Minor units as plain editable text in the currency's precision, without grouping. */
export function plain(amount: number, currency: string) {
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits as number;
  return (amount / 10 ** digits).toFixed(digits).replace(".", decimalSeparator());
}

/** What the locale types as decimal separator; `parseMoney` reads it back. */
function decimalSeparator() {
  const lang = document.documentElement.lang || "de";
  return new Intl.NumberFormat(lang).format(1.1).includes(",") ? "," : ".";
}
