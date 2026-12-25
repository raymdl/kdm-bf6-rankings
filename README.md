# KDM BF6 Rankings

[Open the site](https://raymdl.github.io/kdm-bf6-rankings/).

[Data-flow atlas](https://raymdl.github.io/kdm-bf6-rankings/atlas/) explains the
bot, collection pipeline, AI responses, website, storage, and operations.
The Markdown in `atlas/` is a copy of `docs/data-flow/` in the bot repository;
`atlas/index.html` renders it in the browser. Update it by copying the files again.

The KDM community's Battlefield 6 statistics site: Career and Period
leaderboards, player history, head-to-head comparisons, weapon/vehicle data,
activity, and an experimental Effectiveness Lab. It is a static vanilla
JavaScript application with no build step.

Each tab except Rankings has a folder (`players/`, `compare/`, `lab/`, ...) with a small
page that holds its Discord preview and goes straight on to the site. The address bar shows
that folder, so a copied link gets the preview; what follows the `#` says exactly what to
open. Older `#/` links still work, with the main page's preview. `assets/addresses.js` lists the folders.

Aim Assist, the aim trainer page (`#/aimassist`), is ported from the orb scenarios of the BF6
Weapon Analyzer's range prototype. `assets/aim-drills.js` holds the rules and
scoring, `aim-scene.js` the WebGL2 drawing, `aim-audio.js` the synthesized
sounds and `aim-trainer.js` the page. Runs and settings stay in the browser's
local storage. Runs at Novice, Intermediate or Advanced can also go on the
leaderboard, once the player signs in with Discord; Custom runs, of any length, are unranked.

Its preview picture is `aimassist/preview.jpg`.

### Aim Assist leaderboard

`leaderboard-worker/` is a Cloudflare Worker with a D1 database, separate from the
one that serves the statistics. It keeps each player's best run per scenario and
difficulty. The Worker picks every run's orb pattern and replays the submitted shots with
`assets/aim-drills.js` to work out the score, so a score cannot be made up; an
aimbot can still play. In Orb Flicks and Moving Orbs the score is orbs popped x hit rate,
so that rapid clicking does not beat aiming. Ties go to the run with more hits. A player who
is not signed in can post their best runs for up to 24 hours after playing them. Only members of the KDM Discord server can sign in; Discord
is asked for their identity and their membership of that server, which is checked again
every 7 days. A player with a BF6 profile on the site appears under it; anyone else
appears under their server nickname until they link one. A player whose profile leaves the site leaves the boards.
Boards are public; the Discord ID of a player without a BF6 profile is left out of them.
Every ranked run a signed-in player finishes is also kept in the `runs` table, with its shots
and their mouse settings, for later statistics. That table is not public.

Each scenario in `aim-drills.js` has a `rules` version. Raise it when a change could alter
that scenario's scores: its boards and players' own records start over, while the old
scores stay in the database. Such a change, or a new scenario or difficulty, also needs
the Worker deployed (`npx wrangler deploy`) together with the site.

To preview it, run `node leaderboard-worker/local.js` beside the site on
`http://localhost:4173`. Scores stay in memory and a list of members stands in
for Discord.

First-time setup, from `leaderboard-worker/`:

1. In the Discord Developer Portal, open the KDM application's OAuth2 page and add
   the redirect `https://kdm-aim-leaderboard.kdm-analytics.workers.dev/callback`.
2. `npx wrangler d1 create kdm-aim-leaderboard`, and put the ID it prints in
   `wrangler.jsonc`.
3. `npx wrangler d1 execute kdm-aim-leaderboard --remote --file schema.sql`
4. `npx wrangler deploy`
5. `npx wrangler secret put DISCORD_CLIENT_SECRET`, with the secret from that OAuth2
   page, then `npx wrangler secret put SESSION_SECRET`, with a long random value.
   Changing `SESSION_SECRET` signs everybody out.

## Data and ownership

GitHub Pages serves the HTML, CSS, and JavaScript. The
[kdm-discord-bot](https://github.com/raymdl/kdm-discord-bot) collects statistics
and publishes filtered JSON releases to public R2 through a delivery Worker.
The browser pins one release until reload. A returning tab can offer Reload
when newer data is available. Data older than eight hours is marked stale.

This repository's `data/` directory is a **frozen rollback snapshot**. It is
not the live data source and must not be edited as a way to update the site.
Private numeric and raw archives are not included here.

## Local preview and tests

Serve this repository root on port 4173 or 4174, which the delivery Worker
allows for localhost previews:

~~~powershell
npx serve -l 4173 .
~~~

Open [localhost:4173](http://localhost:4173/). The preview reads live public
release data. The command can download the serve package if it is not installed.
To use the frozen local snapshot deliberately, follow the
[data-loading guide](docs/DATA_LOADING.md#local-preview).

Run `npm test` with Node 20 or later. It runs `node --test` over `test/`
(the `test` script in `package.json`), using Node's built-in test runner; there
is no application build or package-install step for these tests.

## Change and deploy

Edit `index.html` and `assets/`. Keep data URL resolution in
[assets/data-source.js](assets/data-source.js). When changing shipped JavaScript
or CSS, change the `?v=` cache version. It is one shared value: the stylesheet
and `app.js` URLs in `index.html` and every relative module import in
`assets/*.js` carry the same string, and `test/asset-versions.test.js` fails if
any of them differ or is unversioned. Preview the affected routes and run the
tests before publication.

Site code is deployed through the repository's GitHub Pages configuration.
After an authorized merge/deployment, verify the live page and its cache version.
A site-code deployment does not collect stats or publish a new R2 data release.

## Documentation

- [Career/Period calculations, qualification, and favorites](docs/PERIOD_VIEWS.md)
- [Data loading, release pinning, caching, and recovery](docs/DATA_LOADING.md)
- [Effectiveness formulas and interpretation](EFFECTIVENESS_MEASURES.md)
- [Bot documentation index](https://github.com/raymdl/kdm-discord-bot/blob/main/docs/README.md): stats, generated artifacts, schedules, operations, and historical records

[docs/archive/](docs/archive/) holds historical records, such as the prompt and
provenance of the header image.

The frozen [kdm-bf6-archive](https://github.com/raymdl/kdm-bf6-archive) repository
is historical rollback material. Current numeric history belongs to private R2.
