# Bots

Robots that sit in the lobby like players and take challenges for credits: opponents when
nobody else is online. The **game server** defines them (logins, robot names, builds,
scores, driver levels, paint jobs), keeps them in the lobby and applies every rule to their
matches. The match itself is played by the **challenger's own tab**: it hosts the bot,
drives it and reports the rounds (`port/web/src/bots/`). Nothing logs a bot in: a bot
account has no session, so nothing is ever done as a bot.

Without `BOT_CONFIG_FILE` the server behaves as without this feature: `getbots` lists nobody
and no room has bots. Two things are always reserved, so a player can't take them before
bots are configured: the login namespace `@bot.robotrage` (no registration, no password
login) and the fourteen provisioned robot names (`server/bots/names.mjs`, the table under
"Setting up"), which `createrobot` refuses in any case, with or without surrounding spaces,
as it does a name another robot has (`err: -104`).

Until December 2026 an external bot worker played the bots, logging each in with a token
(`/api/bot/session`, bot sessions in the `Authorization` header). That is gone: the path
gets the API's answer to an unknown one (`[#err: 0]`), the header is ignored, and a bot
session left in the database is ended at startup and refused if used.

Switching over: stop the worker when the server goes up (nothing logs it in any more) and
keep `bots.json` as it is. A page left open from before has no bot of its own: the server
declines its challenges to a bot (`SMUS_DeclineChallenge`) until it is reloaded. A claim a
bot made before and never matched voids against nobody, as a bot match's always did. To
roll back, deploy the earlier server with the same `bots.json` (`provision-bots.mjs
--force` keeps the worker's `address` and `tokenSha256`, which that server needs) and
start the worker again; a page loaded in between can't play a bot until reloaded.

## What the server provides

| File | What |
| --- | --- |
| `server/bots/identities.mjs` | `BOT_CONFIG_FILE`: validation, seeding, the bots' lobby nicks, `getbots`' list, the reservations of bot names |
| `server/bots/names.mjs` | the provisioned bots' robot names, never given to a player's robot |
| `server/bots/account.mjs` | a bot's account and robot, made or updated to its tier's at every start (random password, never kept) |
| `server/bots/tiers.mjs` | the tiers: each bot's robot, fixed score and driver level; `rankIndex` (lobby060_ `getrankingindex`) |
| `server/bots/paint.mjs` | each bot's paint job, drawn in code from its name and served by `getrobotall` like a player's |
| `server/irc.mjs` | the bots' places in the lobby (`BOT_ROOM`), with no connection |
| `server/api.mjs`, `results.mjs` | `getbots`; a bot match started and reported by the player; credits only (a daily limit), bots off the highscore |
| `server/index.mjs` | `BOT_ROOM`; a bot's name refused as anyone's lobby nick or relay user |
| `port/web/src/movies/fixes.ts` | the lobby's marks: `[AI] <name>`, "Type: AI BOT", credits only on the card and in a bot's challenge (docs/port-issues.md #101) |
| `port/web/src/bots/` | the tab's side: answering for a bot in the lobby, hosting and driving it in the arena |
| `scripts/provision-bots.mjs` | writes `bots.json` |
| `docker-compose.bot-server.yml` | the Compose override that gives the game server `bots.json` (and `BOT_ROOM`) |
| `scripts/test-bots.mjs` | the checks (`npm run test:bots`, part of `npm test` and `npm run test:server`) |

## The bots in the lobby

Every configured bot is a permanent member of one room, `BOT_ROOM` (`#rw14e` by default,
the room the worker used; it must be a channel name, `#` and 1-49 characters with no
space, comma or NUL, or the server doesn't start). It has no connection: the server lists
it wherever the lobby looks for players, in the room's `NAMES` and the `JOIN` reply, the
room's `LIST` count (the room is listed with its bots even when no player is in it), and
`ISON`. It never sends anything, never joins or leaves, and a private message to it goes
nowhere: no reply, no `401`. The tab answers for it before anything is sent (the card's
`SMUS_SendIP`, a challenge). A room isn't kept for its bots: once its last player leaves it
is dropped like an empty room, and it lists its bots again on the next `LIST`. Bots count as
users online (`265`, and `robotcount.php` for the entry screen's "Robots in lobby and
battle"), as they did when a worker logged them in.

Its nick is the one the worker made, the game's `_R` & rank & name & ipcode (robotwars
`FormatUserName`): rank is `rankIndex(robot.score)`, a digit `0`-`5` (a bot's robot is
always ranked); the name is the robot's name with odd characters as `_<hex>` (robotwars
`formatInternalUserName`; configured bot names are plain Latin-1 without `_`, so
`robotNameOfNick` gives them back); the ipcode is `0000`. The nick is read from the robot
each time, so it follows the robot's score: the tier set again at every start, or a
moderator's reset.

Nobody can take a bot's name: as a lobby nick (with or without `_R<rank>`, any ipcode) or as
a relay user (a listener, or a peer's `Logon`), it is refused with `Reserved bot name`.
`Invalid nickname` refuses a nick with a space, `!` or `@`, or a `_` not followed by two
uppercase hex digits, which the game would read as another name (with or without bots;
the game's own nicks never have them).

## Bot matches

### getbots

```
action=getbots   (no session needed)
[#err: 0, #names: ["RageBot", "Tinkerdent", ...],
 #bots: [[#robotid: 1001, #robotname: "RageBot", #level: 0.2000],
         [#robotid: 1003, #robotname: "Tinkerdent", #level: 0.3000], ...]]
```

`#names` the configured bots' robot names (the lobby's `[AI]` marks); `#bots` the same bots
in the same order, each with its robot id, name and driver level (0 easy to 1 hard,
`tiers.mjs`), for the tab that plays it. The bot's robot itself comes from `getrobotall`
like anyone's (`#aibot: 1`, `#botcredits`: the daily limit).

### Starting and reporting

The tab is the match's host, playing the bot as player 1, and the player is the guest:

- **Start**: `setrwgames` with the player's `sessionid` and `gamegescription`
  `[#server: <the bot's robot id>, #client: <the player's robot id>, ...]`. It counts only
  with the session that owns `#client`; a bot's robot as `#client`, two bots, or a bot
  match without that session is refused (`err: -1`). A new start replaces the player's open
  match with that bot.
- **Rounds**: `setrobotscore` with the player's `sessionid`, `robotid` and `user1id` the
  player's robot, `user2id` the bot's, `winner` a robot id or 0 for a tie, after each round
  as the arena reports a ranked one. Each report counts at once, on the player's word alone
  (nobody else saw the match), a walkover claim too, until one side has won three rounds;
  later reports find no match. The bot's robot never reports: no session owns it.

### What a bot match pays

A ranked robot's match with a bot in its own ranking band (as between players: the
lobby's `getRankClass`, `rankIndex` here) plays for credits only. A player who won at
least as many rounds as they lost gets 10 credits per round won, as in a ranked match, cut
to what's left of their account's `BOT_CREDITS_PER_DAY` (50 by default; the day starts at
00:00 UTC; 0 makes every bot match practice, paying nothing). The prize is settled when the
robot is next loaded or saved. Nothing else changes: no score, wins, losses or draws for
anyone, no voids or confirmed rounds on the accounts' records, and bots aren't on the
highscore (`results.mjs`, `api.mjs` `gethiscore`). The bot's side never earns.

The player's tab could claim every round, so the daily limit is what bounds a bot match,
and nothing gets past it: every prize goes through one count per account and UTC day,
whichever robot, bot or match it comes from, so parallel matches, many short ones or two
robots of one account share it; a match ends at three rounds won; a report needs the
session owning the reporting robot and an open match that robot's account started with
that bot; nobody can start a match as or against a bot except as above. What it can't stop
is one person with several accounts, each with its own limit (as with any per-account
limit).

A match with a bot in another ranking band is a friendly: nothing counts and its reports
are ignored; the card says "This bot is NOT in your ranking class. You will only fight for
glory." So is an unranked robot's match with a bot, as with a robot of another preset; its
card says "This robot is a bot. You will only fight for glory." The port's lobby says what
a bot pays on the bot's card ("This robot is a bot. You will fight for credits only, up to
50 a day.", the number from `getrobotall`'s `#botcredits`) and in a bot's challenge.

## The bot in the tab

`port/web/src/bots/tabbot.ts` plays a bot for the player who challenges it, inside that
player's page. The Multiuser Xtra hands it what is meant for a bot (`setLocalPeers`,
`director/multiuser.ts`): the lobby's IRC lines to a bot's nick, and the match connection
to a bot's address, which becomes an in-memory link instead of a relay socket. The lobby and
the arena scripts are unchanged and can't tell. The bot answers as a player's lobby and
arena would, as the match's host:

- `SMUS_SendIP` -> `SMUS_GetIP` with the bot's address in this tab (`10.0.<n>.0`; a tab's
  own address never has 0 as its second byte) and its robot id.
- `Challenge` -> `SMUS_DeclineChallenge` for a robot with a weapon the bot can't fight yet,
  `SMUS_AddChallenge_Busy` while it plays a match in this tab, else 1.5 s later
  `SMUS_ConnectToMe`, every 4 s until the lobby connects, given up after 25 s.
- On the link: `P2P_Ping` -> `P2P_Pong`, `P2P_Ping_Exit` closes it, `P2P_Connected` starts
  the match (`setrwgames` as above, then `P2P_ConnectedOK`), then the arena's messages, 20
  frames a second on the page's clock (the player's cycle, which keeps running in a hidden
  tab).

There is no network in the match: the bot sends its robot's position with its keys every
frame, so the arena's copy of its robot never drifts from the bot's own, and the arena's
measured ping, which holds back the player's own keys by half of it, is next to nothing
(0-3 ms in `bot-tab-match`, against about half the player's round trip to the server over
the relay). It costs the page about 0.2 ms a frame.

`tabbot.ts` does the lobby, the handshake and the clock; the bot's play is a bot engine's,
behind the interface in `engine-api.ts`: whether the bot takes a challenge (the
challenger's parts it can't fight yet), and a match that takes and sends SMUS frames, one
`tick()` each 50 ms. `engine.ts` picks the engine, which loads with the first challenge as
a chunk of its own.

The engine is pionner's code, from the former bot worker (`bots/worker/`: its simulation, weapons
with their measured 3D numbers in `mounts.json`, driver and match logic, with
`worker/index.ts` fitting it to the interface), changed only to run in a browser: the
arena's map read from the page's `/assets` (the same mattes, byte for byte), SMUS without
Node's `Buffer`, and the driver's floor hazards found by class rather than by class name,
which the production build minifies. The bot reports nothing: the player's arena reports each
round (`#botgame`).

Checks: `npm run test:bots` (the server's side) and the port's `bot-tab-match`
(`port/tools/bot-tab-test.mjs`, a real tab through the lobby to a won round, on servers of
its own).

## Configuration

`BOT_CONFIG_FILE` is a JSON array, one entry per bot:

```json
[{ "login": "ragebot@bot.robotrage", "robotName": "RageBot", "tier": 0 },
 { "login": "gaussfang@bot.robotrage", "robotName": "Gaussfang", "tier": 4, "premium": true }]
```

| Field | |
| --- | --- |
| `login` | unique, `<name>@bot.robotrage` |
| `robotName` | unique, a valid robot name in plain Latin-1 without `_` |
| `tier` | 0-5 (default 0); a tier's first entry is its variant 0, the second its variant 1 |
| `premium` | optional, `true` for the tier's premium robot (tiers 4 and 5 only) |
| `address`, `tokenSha256` | the retired worker's (a relay address, a token's digest): accepted and ignored, so an older `bots.json` loads as it is |

A mistake in the file itself (not a JSON array, an unknown field, a bad format, a
duplicate login or robot name between entries) stops the server at startup with the
entry's number and the reason (never the file's contents). So does a clash with the
database: a bot whose login belongs to a player, whose robot name (in any case) another
account's robot has, or whose account owns another robot (its entry renamed). The
provisioned names and the login namespace are always reserved, so only data from before
that can clash; the operator renames the player's robot or the entry. Changes take effect
at the next start. An entry removed keeps its robot (still a bot, its name still
reserved), but leaves the lobby and `getbots`.

## Setting up

1. `node scripts/provision-bots.mjs` writes the fourteen bots (two a tier, a premium one in
   tiers 4 and 5) to `deploy/bot-secrets/game/bots.json` (`--config` for another path;
   gitignored, left out of the Docker build context). It refuses to overwrite the file
   unless `--force`. Nothing in it is secret any more; a `bots.json` from the worker's days
   works as it is.
2. Start the game with the override (or name the file's path in `BOT_CONFIG_PATH`, and the
   room in `BOT_ROOM`):

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.bot-server.yml up -d --build
   ```

   For Node.js, set `BOT_CONFIG_FILE=<path>` (and `BOT_ROOM` for another room).

Removing a bot: remove its entry and restart.

| Tier | Bots (provisioned names) |
| --- | --- |
| 0 | RageBot, Tinkerdent |
| 1 | Rivetjaw, Sprocklet |
| 2 | Clankhorn, Gritwhirl |
| 3 | Boltmauler, Drillvane |
| 4 | Torquehound, Ironquill; premium: Gaussfang |
| 5 | Steelmarrow, Voltgrave; premium: Arcblight |

## Tiers

One tier per lobby rank (`rankIndex`: 0 below 250, then 250, 500, 1000, 2000, 4000). A
tier's robots are roughly what a player of its rank could own, without the Super Weapons or
the Nuclear Battery, which the original shop sold only for real money; the premium bots
carry the Mini-Gun and the Laser Cannon. Every build passes the server's save checks and
the armour limit (`npm run test:bots`).

| Bot | Tier, score, level | Robot | Weapons | Armour |
| --- | --- | --- | --- | --- |
| RageBot | 0, 100, 0.2 | r1, h2, ma1, b1 | Dagger (f) | 50 |
| Tinkerdent | 0, 150, 0.3 | r1, h3, ma1, b2 | Drill (f) | 70 |
| Rivetjaw | 1, 350, 0.4 | r2, h3, ma2, b2 + b2 | Saw (f), Dagger (b) | 100 |
| Sprocklet | 1, 425, 0.45 | r1, h3, mb1, b2 | Spear Gun (f) | 60 |
| Clankhorn | 2, 700, 0.55 | r2, t1, h3, ma1, b2 + b1 | Drill (f), Flame Thrower (t) | 150 |
| Gritwhirl | 2, 850, 0.6 | r2, h2, ma1, b2 + b1 | Razor Discs (f), Dagger (b) | 125 |
| Boltmauler | 3, 1400, 0.7 | r3, t1, h2, ma1, b2 + b2 | Drill (f), Saw (b), Flame Thrower (t) | 209 |
| Drillvane | 3, 1650, 0.75 | r3, t1, h5, mb3, b2 + b2 | Spear Gun (f), Dagger (b), Flame Thrower (t) | 150 |
| Torquehound | 4, 2800, 0.82 | r3, t3, h5, mb2, b2 + b2 | Razor Discs (f), Drill (b), Flame Thrower (t) | 249 |
| Ironquill | 4, 3300, 0.87 | r3, t1, h3, mb2, b2 + b2 | Spear Gun (f), Saw (b), Regenerator (t) | 209 |
| Gaussfang (premium) | 4, 3000, 0.85 | r3, t3, h5, mb3, b3 + b3 | Mini-Gun (f), Dagger (b), Laser Cannon (t) | 249 |
| Steelmarrow | 5, 4800, 0.92 | r3, t3, h5, mb2, b2 + b2 | Razor Discs (f), Saw (b), Flame Thrower (t) | 249 |
| Voltgrave | 5, 5500, 0.95 | r3, t3, h5, mb3, b2 + b2 | Razor Discs (f), Dagger (b), Regenerator (t) | 249 |
| Arcblight (premium) | 5, 5200, 0.94 | r3, t3, h5, mb3, b3 + b3 | Mini-Gun (f), Drill (b), Laser Cannon (t) | 249 |

A bot's robot (and its tier's score, level and paint job) is set again at every start; its
robot is always ranked. The score only places the bot in its lobby rank (the digit in its
nick); bot matches never change it.

## The lobby's marks

The port's lobby marks bots (docs/port-issues.md #101):
`[AI] <name>` in the room's user list (the names from `getbots`, once per page) and
"Type: AI BOT" on the card in place of the Connection line (`#aibot: 1` in `getrobotall`).
The card's ranking line and a bot's challenge say the match is for credits only, up to the
daily limit (practice in another ranking class or for an unranked robot), as the server plays it.
An unranked robot's circled cross and its card's Preset line are unchanged; a bot's robot
is never unranked, so the two never meet on one line.
