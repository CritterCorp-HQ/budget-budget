# Budgeting

## Zero-based envelope budgeting (default)

The model follows YNAB's four rules: every euro gets a job, embrace true expenses, roll with the
punches, age your money. In practice:

- Money that arrives in an **on-budget account** and is categorized as income — the built-in
  category "Ready to Assign" ([data model](data-model.md#categories)) — lands in
  **Ready to Assign** (RTA).
- The user **assigns** money from RTA to **categories** (envelopes) per month.
  RTA should reach exactly zero — that's the "zero-based" part.
- Spending is a transaction categorized into a category; it reduces that category's
  **available** amount.
- Whatever is left in a category **rolls over** into the next month — including a negative
  balance (see [overspending](#overspending)).
- Moving money between categories is just changing assignments.
- Money can be assigned to **any month**, including future ones: income is assigned when it
  arrives, often one or two months ahead.

These rules are recorded in [ADR 0010](../adr/0010-budget-rules.md).

**Scheduled transactions** ([ADR 0013](../adr/0013-scheduled-transactions.md)) don't touch the
budget: balances, activity, available and Ready to Assign only change when an occurrence has been
entered as a real transaction on its due date. A schedule whose date lies ahead is a forecast, not
spending.

### Definitions

For a category `c` and month `m` (all amounts in minor units):

```
assigned(c, m)   = category_months.assigned
activity(c, m)   = Σ amount of transactions in on-budget accounts with category c, dated in m
                   + Σ amount of split lines with category c of such transactions dated in m
available(c, m)  = available(c, m - 1) + assigned(c, m) + activity(c, m)
                 = Σ over all months k ≤ m of (assigned(c, k) + activity(c, k))
```

```
income(m)          = Σ amount of transactions in on-budget accounts in the income category, dated in m
ready_to_assign(m) = Σ income up to and including m
                   − Σ assigned over all categories and all months, including months after m
```

- **Assigning ahead** reduces Ready to Assign right away, in every month's view: money assigned
  to January is no longer available in November.
- **Future-dated income** only counts from its month on. Assigning it earlier makes Ready to
  Assign of the earlier months negative — shown as a warning, not prevented.
- Ready to Assign can be negative (more assigned than received). The budget screen shows that
  prominently; it's fixed by assigning less or receiving more.
- **Uncategorized** transactions in on-budget accounts are neither income nor activity until they
  are categorized. The UI lists them as "to review", together with unapproved (imported) ones.

A **split** transaction ([ADR 0014](../adr/0014-split-transactions.md)) has no category of its
own; each of its lines counts like a transaction of that line's category (including the income
category, and the uncategorized count/sum for lines without one).

Transfers between two on-budget accounts are not income or spending and carry no category.
Transfers between an on-budget and a tracking account are spending (or income): the on-budget half
takes a category (optional at entry; without one it is "to review"), the tracking half none. The
activity query needs no special case: it sums categorized transactions of on-budget accounts, so
only that half counts ([ADR 0012](../adr/0012-transfers.md)).

The engine is `summarizeMonth` in [`packages/core/src/budget.ts`](../../packages/core/src/budget.ts).
It takes per-month sums (the server aggregates transactions in SQL; the income category's sums
go into `income`, all others into `activity`) and returns what the budget
screen shows for one month: per category assigned, activity and available, plus income, totals,
overspending and Ready to Assign.

### Overspending

An overspent category **stays negative** and carries the negative balance into the next month.
Unlike YNAB it is not deducted from next month's Ready to Assign. The overspending is visible
where it happened, and it's fixed by assigning (or moving) money to that category — in this
month or a later one.

### Credit cards

By default a credit card account is an on-budget account like a checking account: spending
reduces the category, the account balance goes negative, paying the card is a transfer.

**Payment category (opt-in per card, [ADR 0016](../adr/0016-credit-card-payment-categories.md)).**
In the account dialog of an on-budget credit card, "Zahlungskategorie verwenden" creates a category
linked to the card (named after it, in the group "Kreditkartenzahlungen"). It is assigned to and
targeted like any other category. For a card A with payment category P, per month:

- every categorized transaction or split line in A into a regular category C counts for C as
  always (spending −50) **and −amount for P** (+50). Refunds work the same way, mirrored.
  Income-category lines and uncategorized transactions don't touch P.
- a transfer between A and an on-budget account is P activity of **minus the card-side amount**:
  paying 100 into the card → P −100; a transfer out of the card → P +. A transfer between A and a
  tracking account that has a category behaves like a categorized transaction.
- Ready to Assign is unaffected: everything moves within categories. If all of the card's
  transactions are categorized and no assignments to P are made, `available(P) = −(card balance)`
  (debt shows as a positive, "ready to pay" amount); assigning to P adds to it. Total available
  rises by what P holds compared with the card being a plain account.

Because the math is a plain sum, it is order independent and applies to the card's **whole
history** from the moment it is enabled, not from the day of enabling. A card that already carries
debt (opening balance, uncategorized or earlier transactions that went against other categories)
therefore starts with P possibly negative: the debt is under-funded until money is assigned to P.
The account dialog and the register ("Zahlung bereit: X") say so.

Differences to YNAB: overspending on the card stays negative in its category (see
[Overspending](#overspending)); there is no "credit card overspending" debt that YNAB creates
when a category is overspent with a card. Disabling removes the link; the category is deleted
unless it holds assignments, transactions or other references, in which case it stays as a
regular category.

### Debt categories

A **debt category** ([ADR 0020](../adr/0020-debt-categories.md)) is a regular category linked to a
tracking account such as a loan (category menu: "Mit Konto verknüpfen (Kredit)"). It is YNAB's way
of budgeting for a loan payment, with one rule added: **every transaction in the category is a
transfer to the linked account, and every transfer from an on-budget account to it is in the
category.** So the payment lowers the loan balance and the category's available amount together
and can't be forgotten on either side.

- Entering a transaction in the category makes it a transfer to the loan (a matching opposite
  booking in the loan account is linked, else the counterpart is created; a payee is dropped).
  Entering a transfer to the loan puts it in the category; another category is refused, so is the
  debt category together with another transfer target.
- Turning the transfer back into a transaction (or retargeting it) takes the category away.
- The category can't be part of a split and can't be deleted while linked; removing the link
  leaves the transactions as they are.
- Linking an existing category converts its transactions into transfers, in one step, and says
  how many; it is refused while split lines use the category.
- Only tracking accounts can be linked, one category per account. Budget math is the ordinary one
  (ADR 0012): the on-budget half is categorized spending, the loan half never counts.
- The category's **target** is the monthly payment: an ordinary monthly set-aside
  (`needed = payment − assigned this month`), as YNAB's debt goal. The YNAB import maps `DEBT`
  goals to it.

### Targets

Targets (goals) are optional, one per category. They only compute how much **still needs to be
assigned in a month** (`needed(c, m)`) and the progress shown next to the category. They never
move money by themselves; the budget screen offers "assign what's needed" for one category or all
of them.

Notation: `start(c, m) = available(c, m − 1)` is the balance a category enters the month with.

- **Balance** — "have X" (YNAB: _have a balance of X_). A savings pot without a deadline.
  No monthly need; progress = `available / X`.
- **Balance by date** — "have X by month D" (YNAB: _have a balance of X by date_).
  `needed = (X − start) ÷ months left until D, including m`.
- **Set aside** — "X every N weeks / months / years, next due on date D" (YNAB: _set aside
  another X each …_, Firefly III: subscriptions). For exactly predictable recurring costs.
  Progress counts what was **assigned** since the last due date, so spending doesn't undo it.
  - Weekly and monthly: `needed = X × due dates in m`.
  - Longer periods: the rest of X is spread evenly over the months up to D,
    `needed = (X − assigned since last due date, before m) ÷ months left until D, including m`.
  - After D, the next period starts (D moves by N periods).
- **Refill** — "top up to X every N weeks/months/years" (YNAB: _refill up to X each …_). For pots that
  variable spending is paid from (groceries, fuel).
  - Every 1 month: `needed = X − start` each month.
  - Every N > 1 months and years: the stored date's month is the **due month F**, and X is
    spread over the N months (12 × N for years) ending with F, F included:
    `needed = ceil((X − start) ÷ months left until F, including m) − assigned in m`. Leftovers
    reduce it, spending and overspending raise the remaining installments. 400 € over 3 months
    asks 133.34, 133.33, 133.33. Months outside the window (before the first one) need nothing;
    the previous due month belongs to its own window. Progress is `(available + spent) ÷ X`,
    funded once the month's installment is assigned.
  - Weeks: the category must hold X for every refill date (D, D ± N weeks, …) in m, so
    `needed = X × refill dates in m − start` (counted like the due dates of a weekly set-aside;
    a month without a refill date needs nothing). Progress is `(available + spent) ÷ (X × refill dates)`.
  - A negative `start` (overspending) raises the need in both variants.
  - Spending from the pot is its purpose, so progress counts **available plus what was spent in
    m** (net negative activity) against the level: assigning X and paying X out still shows a
    full bar. If the level was reached and available is exactly 0 again, the target is _used_
    (`used: true`): done, nothing more to do this month. The UI shows it as the full bar faded to 30 % opacity, without extra text, so it stops drawing the eye.

For all types:

- `needed` is reduced by what's already assigned in month `m` and is never negative.
- Divisions round **up** to the minor unit, so following the targets never ends a cent short.

Details the rules leave open ([ADR 0015](../adr/0015-category-targets.md)):

- "Weekly and monthly" means every weekly target (every N weeks) and a set-aside every 1 month.
  Every N > 1 months and every yearly set-aside spread the rest over the months up to D.
- "Assigned since the last due date" counts the months after the previous due date's month up to
  the month before `m`. Until the first due date the first period applies.
- The last month of balance-by-date is D itself; for months after D the whole difference is needed
  at once. Balance targets have no monthly need; they are _funded_ when the balance is reached.
- A monthly or yearly refill's due month is the month of the stored date and repeats every N
  months/years (also backwards); its window is the N months (12 × N) ending with it. A weekly refill counts its dates from the stored date every N weeks (also backwards).

**Storage.** `category_targets` holds one current definition per category, no history: changing a
target recomputes `needed` for past months too (advisory only, nothing moves). Computation is
`packages/core/src/targets.ts`; the month summary contains per category `target` (the definition
plus `needed`, `progress` 0..1 or null, `funded`, `used`) or `null`, and `neededTotal` for the month.

| Route                                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT categories/:categoryId/target`    | Editor. Sets the target: `{ type: "balance", amount }`, `{ type: "balance_by_date", amount, month }`, `{ type: "set_aside", amount, unit: "weeks"\|"months"\|"years", count, due }`, `{ type: "refill", amount, unit: "weeks"\|"months"\|"years" (default months), count, due }`; income category → 404                                                                                                         |
| `DELETE categories/:categoryId/target` | Editor. Removes it (204; 404 if there is none)                                                                                                                                                                                                                                                                                                                                                                  |
| `POST months/:month/assign-needed`     | Editor. `{ categoryIds?, withinAvailable? }` (all with a target if omitted): adds `needed` to the month's assigned, one transaction; with `withinAvailable` only Ready to Assign is handed out, top to bottom in display order (the category where it runs out gets the rest, those below nothing, so Ready to Assign never goes negative), answers with the new summary; foreign ids → 400 `invalid_reference` |

On the budget screen each category with a target shows a one-line **summary** of it, a thin
progress bar and "benötigt: X"; the category menu has "Ziel festlegen/ändern" and "Benötigtes
zuweisen (X)", the group menu "Benötigtes zuweisen (X)" for the group's categories that are not
hidden and have a target, the month header a split button for the whole budget: "Benötigtes zuweisen (X)" distributes only
what is available (`withinAvailable`), the dropdown "Alles Benötigte zuweisen, unabhängig vom
Verfügbaren" fulfils every target regardless. All of them call `assign-needed`, with the category
id, the group's ids or none; category and group menus ignore the available budget.

The summary replaces what used to be written into the category name ("Grundsteuer -
150,31€/Quartal"). It is formatted in the web app
(`apps/web/src/budget-screen/target-summary.ts`, localized): balance "Guthaben 5.000,00 €",
balance by date "1.200,00 € bis Juni 2027", set aside "150,31 € / Quartal" or "50,00 € alle 2
Wochen", refill "auffüllen auf 400,00 € / Monat". Periods with a name use it: every 1 week =
Woche, 1 month = Monat, 3 months = Quartal, 6 months = Halbjahr, 12 months or 1 year = Jahr;
every other period reads "alle N Wochen/Monate/Jahre". Edit mode hides targets and with them the
summary.

### Quick budgeting by history

"Schnell zuweisen" sets the assigned amount of a category, of a group's categories or of the whole
budget to what was assigned or spent on average before the shown month (YNAB's Quick Budget).
Four options: **average assigned** or **average spent**, each over the **last 3 months** or **all
time**. The menu shows the resulting amount per option (the sum for a group or the budget) before
it is clicked.

- Only full months **before** the shown month count. "Last 3 months" are the three months right
  before it; "all time" starts with the budget's **first month**, the earliest month with a
  transaction in an on-budget account (any category, uncategorized too) or a non-zero
  assignment. With less history the average is over the months there are (a budget whose first
  month is last month averages over one month); months without data inside that span count as
  zero. Without any month before the shown one there is no history: the options are disabled and
  the server answers 409 `no_history`.
- **Assigned** is `category_months.assigned` of those months. **Spent** is the category's outflow
  as the budget screen shows it, `−activity` (refunds net out), including the credit card payment
  mapping ([ADR 0016](../adr/0016-credit-card-payment-categories.md), `categoryActivities`). The
  sum over the months is clamped at 0: a category with net-positive activity counts as 0 spent,
  and a negative total never becomes an assignment.
- The average is `sum ÷ months`, rounded **up** to the minor unit (like targets), in integer minor
  units. `averageUp` and `historyAverages` are in
  [`packages/core/src/averages.ts`](../../packages/core/src/averages.ts); the server only
  aggregates the per-month sums in SQL (the same ones as the month summary).
- The action **sets** (not adds) the assigned amount of every affected category in the month, also
  to 0 when the average is 0, in one database transaction (serialized per budget like
  `assign-needed`). The income category is never touched. Without `categoryIds` the affected
  categories are the regular ones that are not hidden and whose group is not hidden; given ids
  must be regular categories of the budget (400 `invalid_reference` otherwise). The UI sends the
  category, or the group's non-hidden categories; for the budget it sends no ids.
- Assigning more than Ready to Assign is allowed as everywhere (the screen shows it as a warning).

| Route                               | What it does                                                                                                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET months/:month/averages`        | Viewer. `{ months: { last3, all }, categories: { [id]: { last3, all } } }` with `{ assigned, spent }` per period for every regular category; `months` is the number of months averaged over (0 = no history)                         |
| `POST months/:month/assign-average` | Editor. `{ source: "assigned"\|"spent", period: "last3"\|"all", categoryIds? }`: sets the month's assigned amounts as above, answers with the new month summary; 409 `no_history`, 400 `invalid_reference` for foreign or income ids |

### Category icons

A category may have an **icon**: one emoji (`categories.icon`, nullable) shown in front of its name
everywhere category names appear (budget screen, category pickers of transactions, splits, rules,
scheduled transactions and reports, the move and assign dialogs). The shared helper is
`categoryLabel` in `packages/core/src/category-icon.ts`; lists that carry names from the server
(rules, scheduled transactions, spending report, rule preview) also carry the icon.

- The server accepts exactly one emoji in `PATCH categories/:id { icon }` (`isCategoryIcon`: one
  grapheme cluster, so skin tones, flags, keycaps and ZWJ sequences count as one; at most 32 code
  units; plain `©`, `®`, `™` don't count); anything else is 400. `null` removes the icon.
- Edit mode puts a small icon button in front of each category name. It opens a popover with a text
  field (type, paste or use the OS emoji keyboard; a valid emoji is taken right away), a grid of ~40
  common budgeting emojis and "Symbol entfernen".
- **Existing names.** Categories imported from YNAB (or named by hand) often start with an emoji.
  The conversion is never automatic: in edit mode a hint "N Kategorien beginnen mit einem Emoji"
  with the button "Als Symbol übernehmen" appears while such categories without an icon exist.
  `POST categories/icons-from-names` (editor) moves the leading emoji (followed by optional
  whitespace) of **every** such category of the budget to `icon` and trims it from the name, in one
  transaction (`iconsFromNames` in core), and answers with the category listing. Categories that
  already have an icon, names that consist only of an emoji, and the payment categories of credit
  cards (matched to the card by name, ADR 0016) are left alone. Repeating it changes nothing.
- The YNAB import splits the leading emoji of new categories the same way.

## Budget screen and API

The budget screen (`/workspaces/:id`, `?month=YYYY-MM`) is the home screen. All routes below are
under `/api/workspaces/:workspaceId`; reading needs the viewer role, writing the editor role. Ids in
paths and bodies are always resolved inside the budget, so an id of another budget behaves like an
unknown id (404, or 400 `invalid_reference` for ids in a body).

| Route                                         | What it does                                                                                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET months/:month`                           | Month summary (`summarizeMonth`) plus `uncategorized: { count, sum }` to review                                                                |
| `PUT months/:month/categories/:categoryId`    | `{ assigned }`: sets (not adds) the assigned amount; income category → 404                                                                     |
| `POST months/:month/move`                     | `{ from, to, amount }`; `from`/`to` are category ids or `"ready_to_assign"`; amount > 0                                                        |
| `GET categories`                              | Income category plus groups with categories (ordered; hidden ones included)                                                                    |
| `POST category-groups`, `categories`          | Create (appended at the end)                                                                                                                   |
| `PATCH category-groups/:id`, `categories/:id` | Rename, hide; a category can also move to another group (`groupId`; `position` places it) and take or lose an emoji `icon` (`null` removes it) |
| `POST categories/icons-from-names`            | Moves leading emojis of names into the icons of the whole budget ([category icons](#category-icons))                                           |
| `PUT category-groups/order`                   | `{ ids }`: exactly the budget's groups in the new order, else 409 `order_mismatch`                                                             |
| `PUT category-groups/:id/categories/order`    | `{ ids }`: exactly the group's categories in the new order                                                                                     |
| `DELETE category-groups/:id`                  | Only empty groups (hidden categories count), else 409 `group_not_empty`                                                                        |
| `DELETE categories/:id?replacementId=`        | See below                                                                                                                                      |
| `POST categories/starter`                     | `{ language: "de" \| "en" }`: starter groups and categories; 409 `not_empty` if groups exist                                                   |

Month summaries aggregate in SQL (grouped, a handful of queries per request): assigned from
`category_months`, activity from transactions and split lines in **on-budget accounts only** (tracking accounts
are ignored). "To review" counts on-budget transactions that are not approved yet or have no category (ADR 0011); a transfer half needs no category unless the other account is a tracking account (ADR 0012). `uncategorized` above only covers the money without a category (same transfer exception), the budget screen takes the review count from `GET transactions/review-count`.

Writes to months answer with the new month summary, writes to categories with the new category
listing, so the UI updates without a second request. Other months' summaries become stale after
an assignment (carry-over, Ready to Assign) and are refetched when viewed. Assigning or moving
more than is available is allowed; the screen shows overspending and a negative Ready to Assign as
warnings. Moving money is a change of assignments in the given month: `from` is reduced, `to`
increased; Ready to Assign is the pool, so moving from it assigns and moving to it un-assigns.

### Deleting a category

A category without transactions and without assigned money (zero assignments don't count) is
deleted right away. Otherwise `replacementId` is required (409 `replacement_required` without):
in one database transaction its transactions are re-categorized to the replacement and its
`category_months` are merged into the replacement's by adding the amounts per month, then the
category is deleted. The replacement must be another regular category of the budget. The income
category can't be renamed, hidden, moved, deleted or assigned to. Deleting a group requires it to
be empty; move or delete its categories first.

### Ordering

`sort_order` is rewritten for all siblings by the `order` endpoints (the client sends the full
list); new items are appended. The UI reorders by drag and drop (a handle per row; groups, and
categories within and between groups) once the budget is in edit mode (see below). Moving a category to another group at a given spot is one
atomic call: `PATCH categories/:id` with `{ groupId, position }` inserts it at the index among the
target group's categories (hidden ones count) and renumbers that group. The row menu keeps
"move to group" (appends) as a non-drag fallback. The income category is not part of any list and
can't be dragged. Drops are optimistic; a failure restores the old order, a stale list (409
`order_mismatch`) reloads the server's.

### Budget screen layout

Looking things up and moving money matter more than restructuring, so structure tools sit behind
an edit mode, toggled by "Budget bearbeiten" below the table (editors only):

- Edit mode (all screen sizes) shows the drag handles, turns group and category names into
  always-open inputs (Enter saves and jumps to the next, leaving saves, Escape reverts), offers
  "add group", icon buttons for categories, the "emojis in names" hint and hides the targets.
  Outside it these tools are absent.
- Groups collapse (chevron or tap on the name); the state is per view and not stored.
- Filter: above the table a segmented control (a select on narrow screens) limits the shown
  categories: **Alle** (default), **Fehlbeträge** (overspent, i.e. available < 0, or underfunded),
  **Überzogen** (available < 0), **Unterfinanziert** (the target still needs money this month,
  `target.needed > 0`) and **Verfügbar** (available > 0). Groups without a matching category are
  hidden; a matching category in a collapsed group keeps the group visible (collapsed). Group
  totals still cover the whole group, and Ready to Assign, the warnings and the month's totals are
  unaffected. Hidden categories only count with "Ausgeblendete anzeigen". While a filter is
  active the number of matches is shown, and with no match an empty state with a "show all"
  button. The filter is the `?filter=shortfall|overspent|underfunded|available` search param next
  to `?month=` (absent = all), so it survives reloads and month navigation, and is set with
  `replace`, so the back button still leaves the month. The edit mode always shows the full list:
  it hides the control and ignores the filter until you leave it.
- Narrow screens (below Mantine's `sm`, 48em) show a compact list instead of the wide table: name
  and target progress on the left, available (large) and the month's activity (small) on the
  right. There is no inline assigned field; tapping the name opens a dialog to set the assigned
  amount. Tapping the available amount still opens the move form. The row menu is there for
  editors too, outside the edit mode with the assigning items only ("Benötigtes zuweisen",
  "Schnell zuweisen"); the edit mode adds targets, hide, move and delete. Wide screens keep the
  table with the inline assigned field and always show the full menu.
- The month header has a "Schnell zuweisen" menu for the whole budget next to "Alles Benötigte
  zuweisen".

## Other budgeting methods

A budget has a `method` (`budgets.method`, currently only `zero_based_envelope`). Accounts,
transactions, payees and categories are method-agnostic; a method defines:

1. which per-month state it stores (zero-based: `category_months.assigned`),
2. how a month summary is computed from that state plus transactions
   (an implementation of a `BudgetingMethod` interface in `packages/core`),
3. which budget screen the UI shows.

Candidates to define later:

- **Spending limits without rollover** — a fixed monthly limit per category, reset every month.
- **Percentage-based** (e.g. 50/30/20) — targets are shares of income instead of amounts.
- **Tracking only** — no planning, just categorized spending and reports.

Rule of thumb: add a method only once its UI is clearly different from zero-based; small
variations (rollover on/off per category) should be category settings instead.
