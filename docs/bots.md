# Bots

Robots that sit in the lobby like players, take challenges and play matches for credits:
opponents when nobody else is online. The **game server** defines them (logins, robot names, builds,
scores, driver levels, paint jobs) and applies every rule to them. An **external bot
worker**, a separate program not in this repository, plays them: it authenticates with a
token per bot, gets a bot session, and from then on uses the game's own HTTP API, IRC lobby
WebSocket and match relay as the port's client does. The worker never touches the
database; everything it can do goes through the checks a player's client meets.

Without `BOT_CONFIG_FILE` the server behaves as without this feature: there is no
`/api/bot/session` (the path gets the API's answer to an unknown path, `[#err: 0]`), the
`Authorization` header on WebSockets is ignored, and `getbots` lists nobody. Two things are
always reserved, so a player can't take them before bots are configured: the login namespace
`@bot.robotrage` (no registration, no password login) and the fourteen provisioned robot
names (`server/bots/names.mjs`, the table under "Setting up"), which `createrobot` refuses
in any case, with or without surrounding spaces, as it does a name another robot has
(`err: -104`).

## What the server provides

| File | What |
| --- | --- |
| `server/bots/identities.mjs` | `BOT_CONFIG_FILE`: validation, seeding, the token exchange, the reservations of bot names and relay addresses |
| `server/bots/names.mjs` | the provisioned bots' robot names, never given to a player's robot |
| `server/bots/account.mjs` | a bot's account and robot, made or updated to its tier's at every start (random password, never kept) |
| `server/bots/tiers.mjs` | the tiers: each bot's robot, fixed score and driver level; `rankIndex` (lobby060_ `getrankingindex`) |
| `server/bots/paint.mjs` | each bot's paint job, drawn in code from its name and served by `getrobotall` like a player's |
| `server/api.mjs`, `results.mjs` | the actions a bot session may use; bot matches for credits only (a daily limit), bots off the highscore |
| `server/index.mjs`, `relay.mjs`, `store.mjs`, `irc.mjs` | the session endpoint, the `Authorization` header, bot sessions' lifetime, socket limits per bot, the relay's sender checks, the lobby's nick checks |
| `port/web/src/movies/fixes.ts` | the lobby's marks: `[AI] <name>`, "Type: AI BOT", credits only on the card and in a bot's challenge (docs/port-issues.md #101) |
| `scripts/provision-bots.mjs` | makes the bots' tokens and `bots.json` |
| `docker-compose.bot-server.yml` | the Compose override that gives the game server `bots.json` |
| `scripts/test-bots.mjs` | the checks (`npm run test:bots`, part of `npm test`), with fake bot clients |

`tiers.mjs` imports nothing, so a worker can use it (and `irc.mjs`'s
`robotNameOfNick`) from a checkout of this repository, e.g. a git submodule.

## The bot client contract

### 1. A bot session

```
POST /api/bot/session
Authorization: Bearer <token: 64 lowercase hex characters>
(no body, no query string)
```

`200`, JSON:

```json
{ "sid": "<64 hex>", "expires": 1765400000000, "address": "10.0.0.0",
  "robot": { "robotid": 1000, "robotname": "RageBot", "score": 100, "propertyList": "[#robotDescription: ...]" },
  "tier": 0, "level": 0.2 }
```

`expires` is epoch milliseconds; `level` is the driver's suggested skill (0 easy, 1 hard,
`tiers.mjs`); the worker picks the rooms. Errors: `401` a missing, malformed or unknown
token; `403` a banned address or bot account; `405` not a POST; `400` a body or query
string. Each exchange makes a new session; earlier ones keep
working until their own end.

### 2. Using the session

- **Every WebSocket** carries `Authorization: Bearer <sid>`, never the session in the URL
  (a bot session as `?sid=` gets `401 Use Authorization`, both at once `401`, a header that
  isn't a live session `401`). A bot's sockets meet the per-address caps (`WS_PER_ADDRESS`,
  `WS_NEW_PER_MIN`) per bot rather than per address, so many bots can share one host; a
  player's sockets from that address still meet them as usual.
- **Lobby**: `/ws/irc?addr=<address>`, then `PASS <sid>` (the same session as the header;
  a bot session as `PASS` without it is refused, `Use Authorization`), `NICK <nick>`,
  `USER Shockplay 0 * <nick>`, and after the MOTD's `376`, `JOIN <room>`. The nick is the
  game's `_R` & rank & name & ipcode (robotwars `FormatUserName`): rank is
  `rankIndex(robot.score)`, a digit `0`-`5` (anything else is refused, `Ranked robot`: a
  bot's robot is ranked); the name is the robot's name with odd characters as `_<hex>`
  (robotwars `formatInternalUserName`; configured bot names are plain Latin-1 without `_`,
  so `robotNameOfNick` gives them back); the ipcode is `0000` ("not behind a router": the
  challenger's lobby then makes the bot the host). The server writes the connection's
  `addr` into `SMUS_GetIP 0 <ip>_<hex robot id>` and into a challenge's `#ip`, so the bot
  answers `SMUS_SendIP` with any address and its robot id in hex.
- **Relay**: `/ws/p2p/listen?addr=<address>&user=<robot name>`. Every frame's sender must
  be the bot's robot name, and a peer's frames to it their own robot's (`wrong sender`
  closes the socket otherwise).
- **Direct matches (recommended)**: the relay also carries the port's switch to a direct
  WebRTC connection (text frames: `{t: "hello"}`, then the offer, answer and ICE
  candidates; `server/relay.mjs`'s header, `port/web/src/director/p2p.ts` for the browser's
  side). A worker that does it plays each match straight with the player; one that doesn't
  stays on the relay, which works but adds the trip to the game server and back to every
  message (players far from the server feel it). A worker host with a public address needs
  no TURN server, and the relay stays the fallback when a direct connection fails.
- **HTTP** (`/api/main.asp`, `sessionid=<sid>`): only `getrobotall`, `getbots`,
  `setrwgames`, `setrobotscore` and `logoutmember`; any other action answers `err: -1`.
  `setrwgames` (a match started) only for a match the bot hosts (`#server` its own robot);
  nobody else can start a match hosted by a bot's robot. `setrobotscore` reports each
  round, as a player's arena does (below).
  These requests are not exempt from the per-address limit on API requests
  (`API_PER_MIN`, 600 a minute by default), which a worker's bots share with any players
  behind its address.
- **Reservations**: a bot's robot name (as a lobby nick, with or without `_R<rank>`, and as
  a relay user) and its relay address belong to its own bot session, and its login can't
  be registered or used with a password. The refusals: `Bot session required` (someone
  else's session or none), `Reserved bot address`, `Wrong bot address` (the bot at another
  address), `Reserved bot nick`, `Invalid nickname` (a nick with a space, `!` or `@`, or a
  `_` not followed by two uppercase hex digits, which the game would read as another name;
  checked with or without bots, the game's own nicks never have them).
- **Lifetime**: a bot session lasts 6 hours from its exchange (`BOT_SESSION_MS` for
  tests), however much it's used; at its end the server closes its sockets
  (`1008 Session expired`) and actions that need a session answer `err: 18`. A server restart
  ends every bot session. The worker should ask for a new session before the end, between
  matches, and again whenever its sockets close or it gets `401`/`18`.

### 3. What the lobby expects of a bot

The lobby treats a bot as any player: it opens the bot's card (`SMUS_SendIP`, then
`getrobotall`), pings it over the relay (`P2P_Ping`, answered `P2P_Pong`), sends
`Challenge 0 [#id, #server, #ip, #rank]`, and waits for the host's `SMUS_ConnectToMe`
and the relay connection. A bot answers a challenge it can't take with
`SMUS_AddChallenge_Busy` or `SMUS_DeclineChallenge`. Once a match is agreed the bot, as
host, reports it with `setrwgames` (`#server`, `#client`: the robot ids). How a bot drives
is the worker's business.

### 4. Bot matches pay credits only

A ranked robot's match with a bot in its own ranking band (as between players: the
lobby's `getRankClass`, `rankIndex` here) plays for credits: no
score or win/lose/draw counts for anyone, and bots aren't on the highscore (`results.mjs`
`start`, `api.mjs` `gethiscore`). Its rounds count as a ranked match's do: **the worker
reports every round** with `setrobotscore` (`user1id` the bot's robot, `user2id` the
player's, `winner` a robot id or 0 for a tie) within 30 s of the player's arena, and a
round counts only when the two agree. A player who won at least as many confirmed rounds
as they lost gets 10 credits per round won, as in a ranked match, cut to what's left of
their account's `BOT_CREDITS_PER_DAY` (100 by default; the day starts at 00:00 UTC; 0
makes every bot match practice, paying nothing). A void in a bot match counts against
nobody (the worker's simulation can disagree with a player's arena); the bot's side never
earns. Only the bot's claim can be a walkover: a player who leaves loses the round, but a
player's claim when the bot vanishes (a worker restart) counts nothing. So a modified client can't claim a win the bot didn't see, and a worker's mistakes
(or anyone holding a bot's token) can pay an account at most its daily limit.

The port's lobby says so on the bot's card ("This robot is a bot. You will fight for
credits only, up to 100 a day.", the number from `getrobotall`'s `#botcredits`) and in a
bot's challenge, and its arena reports the rounds (`#botgame`). A match with a bot in
another ranking band is a friendly: nothing counts, the reports are ignored (neither side
sends any), and the card says "This bot is NOT in your ranking class. You will only fight
for glory." So is an unranked robot's match with a bot, as with a robot of another preset;
its card says "This robot is a bot. You will only fight for glory." Unranked
robots see bots in the lobby and may challenge them like anyone, and a worker should take
any challenge.

An unranked robot's nick has its preset's letter (`a`-`g`) in place of the rank digit, so
a worker must not read that character as a number. The server also accepts `_r` for `_R`
(Lingo's `starts` ignores case).

## Configuration

`BOT_CONFIG_FILE` is a JSON array, one entry per bot:

```json
[{ "login": "ragebot@bot.robotrage", "robotName": "RageBot", "address": "10.0.0.0",
   "tier": 0, "tokenSha256": "<SHA-256 of the token's 64 hex characters, as hex>" },
 { "login": "gaussfang@bot.robotrage", "robotName": "Gaussfang", "address": "10.0.12.0",
   "tier": 4, "premium": true, "tokenSha256": "..." }]
```

| Field | |
| --- | --- |
| `login` | unique, `<name>@bot.robotrage` |
| `robotName` | unique, a valid robot name in plain Latin-1 without `_` |
| `address` | unique relay address `10.0.<0-255>.0`, reserved for this bot |
| `tokenSha256` | unique, the token's SHA-256 digest; the server never sees the token |
| `tier` | 0-5 (default 0); a tier's first entry is its variant 0, the second its variant 1 |
| `premium` | optional, `true` for the tier's premium robot (tiers 4 and 5 only) |

A mistake in the file itself (not a JSON array, an unknown field, a bad format, a
duplicate between entries) stops the server at startup with the entry's number and the
reason (never the file's contents). So does a clash with the database: a bot whose login
belongs to a player, whose robot name (in any case) another account's robot has, or whose
account owns another robot (its entry renamed). The provisioned names and the login
namespace are always reserved, so only data from before that can clash; the operator
renames the player's robot or the entry. Changes take effect at the next start. An entry
removed keeps its robot (still a bot, its name still reserved), but its token no longer
works and `getbots` no longer lists it.

## Setting up

1. **The bot owner**, on the worker's host: `node scripts/provision-bots.mjs` writes
   fourteen bots (two a tier, a premium one in tiers 4 and 5) to
   `deploy/bot-secrets/game/bots.json` and their tokens to
   `deploy/bot-secrets/worker/tokens` (one a line, in the same order; `--config`,
   `--tokens` for other paths). Both read-only, in directories made 0700, gitignored and
   left out of the Docker build context. It prints the bots, never a token, and refuses to
   overwrite either file (`--force` replaces both, revoking every old token).
2. The owner sends **only `bots.json`** to the game server's operator. It holds digests,
   no tokens; the tokens never leave the worker's host.
3. **The operator** puts it at `deploy/bot-secrets/game/bots.json` (or names its path in
   `BOT_CONFIG_PATH`) and starts the game with the override:

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.bot-server.yml up -d --build
   ```

   For Node.js, set `BOT_CONFIG_FILE=<path>`.
4. The worker points at the game's origin (HTTPS in production) with its tokens.

Rotating: run the script again with `--force`, send the new `bots.json`, restart the game
server (`up -d --force-recreate robotrage`) and the worker. One bot's token alone: replace
its digest in `bots.json` and its line in the tokens file by hand. Revoking a bot: remove its
entry and restart.

| Tier | Bots (provisioned names) |
| --- | --- |
| 0 | RageBot, Tinkerdent |
| 1 | Rivetjaw, Sprocklet |
| 2 | Clankhorn, Gritwhirl |
| 3 | Boltmauler, Drillvane |
| 4 | Torquehound, Ironquill; premium: Gaussfang (`10.0.12.0`) |
| 5 | Steelmarrow, Voltgrave; premium: Arcblight (`10.0.13.0`) |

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
