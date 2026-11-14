/** Today's calendar date ("YYYY-MM-DD"). Injected so tests can pin it. */
export type Today = () => string;

/** Today in the container's time zone (`TZ`), the same zone the pg-boss schedules use. */
export const localToday: Today = () =>
  new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(),
  );
