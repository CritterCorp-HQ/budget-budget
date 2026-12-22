# 0033 — License: AGPL-3.0-or-later, no CLA

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

The apps of the CritterCorp suite are going to be published as open source. They are self-hosted
web apps: people run them on their own server, and others use them through a browser without
ever getting a copy. That decides most of the license question:

- A **permissive license** (MIT, Apache-2.0) lets anyone run a modified version as a service, or
  sell it, without giving anything back.
- The **GPL** only requires source for copies that are passed on. Running the app as a service is
  not passing it on, so for a web app it behaves almost like a permissive license.
- The **AGPL** closes that gap: whoever lets users work with a modified version over a network
  must offer them the source of that version (section 13).

All apps share the platform from this template and should have the same license.

## Decision

**Every app of the suite is licensed under the GNU Affero General Public License, version 3 or
any later version (`AGPL-3.0-or-later`).**

- `LICENSE` holds the unmodified license text. `package.json` files declare
  `"license": "AGPL-3.0-or-later"`. Source files get no license headers: the repository's
  `LICENSE` and the SPDX identifier are enough, and per-file headers would only cause merge
  conflicts in template updates.
- **"or later"** lets the suite move to a future AGPL version without asking every contributor,
  and keeps it compatible with code that is licensed the same way.
- **No contributor license agreement.** Contributions are accepted under the same license
  (inbound = outbound): a pull request is licensed under the AGPL like the rest of the code, and
  its author keeps the copyright. A CLA would deter contributors and isn't worth it for these
  apps.
- Name and logos ("CritterCorp", the app names and their logos) are not covered by the license.

What this means for others, in short: anyone may use, change, and run the apps, also
commercially and as a paid service. Copyright and license notices must stay, changes must be
marked, and a derived work must be licensed under the AGPL as a whole. Whoever runs a
**modified** version for others must offer them its source. Whoever passes on copies (an own
Docker image, for example) must provide the source with them, as under the GPL.

**Dependencies** (checked on 2026-12-16 with `pnpm -r licenses list` in the template): production
dependencies are MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, Unlicense and MIT/CC0. All of them are
compatible with the AGPL. The only other license is MPL-2.0 (`lightningcss`, a build tool that is
not shipped), which is compatible too. Icons come from Tabler (MIT). Fonts are the system's, none
are bundled. The image also contains Node.js, the Docker CLI, and cosign as separate programs
under their own licenses. That is aggregation, not a derived work.

## Consequences

- An app adds no dependency under a license that isn't compatible with the AGPL: GPL-2.0-only,
  SSPL, "Commons Clause" and other non-commercial or source-available licenses are out.
  `pnpm -r licenses list --prod` shows them. Bundled assets (fonts, icons, images) need a
  compatible license, and their origin is noted next to them.
- Relicensing later (another license, or selling a commercial license next to the AGPL) needs the
  consent of everyone whose code is in the repository. As long as all code comes from one author
  that's easy. With outside contributions it becomes impractical: this is the price of not having
  a CLA, and it is accepted.
- Each app should link the source of the exact running version from its UI, together with the
  license and the warranty disclaimer (AGPL sections 5(d) and 13). Section 13 only requires this
  of modified versions. If the link is derived from the build (the image's repository and
  version), a fork automatically points to its own source.
- Forks may use the code but should use their own name and logos.
