// A match as one arena tab plays it: arena104's main framescript (s002) and the match
// connection's message handler (s008 ArenaMessageHandler), for the side that hosts
// (player 1, robot sprite 10) or joins (player 2, sprite 20), without the 3D world,
// sounds and overlays. The bot hosts; the tests' scripted player joins with the same
// code.
//
// Each round: "ready" every other frame until the other side answers ("ready ok" from
// player 2), a ping, the 3-2-1-RAGE countdown (4 s), a second of fading in with the keys
// live, then play. The keys go out in "!" messages with the robot's position whenever
// they change, every 5 frames and every frame while torque turns the robot (the original:
// every 15 frames; refreshDue). A round ends with this robot's own loss (it sends
// "lost"), the opponent's "lost", a draw when both batteries are flat, a walkover; then
// the result goes to `report` (setrobotscore, for a match that pays the player credits), and
// either side may ask for another round (revenge1 / revenge2). First to three, a walkover
// or "norevenge" ends the match.

import { WEAPONS } from "./parts.mjs";
import { Arena } from "./sim.mjs";
import { float } from "./smus.mjs";

export const FRAME_MS = 50; // the arena's 20 frames a second
const SILENCE_MS = 20_000; // s002 CheckPing: the opponent's silence before a walkover
const REMATCH_ASK_MS = 4_000; // how long the bot waits for the opponent to ask for another round before asking itself
const REMATCH_ACCEPT_MS = 1_500; // and how long it takes to say yes
const REMATCH_GIVE_UP_MS = 30_000; // nobody wants another round: back to the lobby (the arena gives up after its 20 s of silence too)
const REFRESH_FRAMES = 5; // "!" with the position at least this often (the original: 15)
const TORQUE_REFRESH = 0.3; // and every frame while torque turns the robot more than this (degrees a frame)

/** The robot's position, keys and damage, as the "!" and "ready" messages carry them. */
function position(robot) {
  return { x: float(robot.x), y: float(robot.y), dx: float(robot.dx), dy: float(robot.dy), angle: float(robot.angle), speed: float(robot.speed) };
}

export class ArenaMatch {
  /**
   * `role`: "host" (player 1) or "guest"; `me`, `opponent`: { robotid, robotname, rd,
   * pansar }; `map`: geometry.mjs; `send(subject, content)`: to the opponent;
   * `report(winnerId)`: each round's result; `driver`: decides the keys
   * (ai.mjs BotDriver, or anything with decide(arena) and onContact());
   * `now()`: the match clock (ms, advanced by the caller FRAME_MS a frame); `realNow()`:
   * wall-clock ms for the lag of received positions; `onEnd(reason)`: the match is over;
   * `refresh`: { frames, torque } for the "!" refresh (refreshDue; the original's is
   * { frames: 15, torque: Infinity }, as the tests' scripted player sends).
   */
  constructor({ role, me, opponent, map, send, report = () => {}, driver, now, realNow = () => Date.now(), rnd = Math.random, log = () => {}, onEnd = () => {}, onRound = () => {}, rematch = {}, refresh = {} }) {
    Object.assign(this, { role, me, opponent, map, send, report, driver, now, realNow, rnd, log, onEnd, onRound });
    this.refresh = { frames: REFRESH_FRAMES, torque: TORQUE_REFRESH, ...refresh };
    this.playerSp = role === "host" ? 10 : 20;
    this.opponentSp = role === "host" ? 20 : 10;
    this.wonGames = 0;
    this.lostGames = 0;
    this.rematch = { askMs: REMATCH_ASK_MS, acceptMs: REMATCH_ACCEPT_MS, giveUpMs: REMATCH_GIVE_UP_MS, ...rematch };
    this.delay = 0;
    this.timeDiff = undefined;
    this.ended = false;
    this.inbox = [];
    this.rounds = 0;
    this.startRound();
  }

  /** MainFramescript beginSprite (a new round: the arena frame again). */
  startRound() {
    this.rounds++;
    this.state = "init";
    this.result = "nada";
    this.winnerId = undefined;
    this.opponentReady = 0;
    this.norevenge = this.norevenge ?? 0;
    this.rev = undefined;
    this.counter = 0;
    this.lastMap = "00000000";
    this.lastReceived = this.now();
    this.opponentLeft = false;
    this.waitSince = undefined;
    this.asked = false;
    this.transition = 0;
    const robots = { [this.playerSp]: this.me, [this.opponentSp]: this.opponent };
    this.arena = new Arena({
      map: this.map,
      robots: { 10: { rd: robots[10].rd, pansar: robots[10].pansar }, 20: { rd: robots[20].rd, pansar: robots[20].pansar } },
      local: this.playerSp,
      now: this.now,
      rnd: this.rnd,
      send: (subject, content) => this.send(subject, content),
      events: {
        lost: () => this.localLost(),
        // Its own contact weapon hit (or the spear gun's ram): back off (not for a shot).
        weaponHit: (robot, id, how) => robot.sp === this.playerSp && (WEAPONS[id]?.kind === "contact" || how === "ram") && this.driver?.onContact?.(id),
        bump: () => this.driver?.onContact?.(),
        damage: (robot, amount, how) => this.onDamage?.(robot, amount, how),
        remoteDamage: (robot, amount, how) => this.onRemoteDamage?.(robot, amount, how),
        kamikaze: (robot, at) => this.driver?.onKamikaze?.(robot, at),
        // The kamikaze's victim side: both robots gone (TIE sent).
        tie: () => this.result === "nada" && this.makeTie(),
      },
    });
    // Kept across rounds: the opponent's "ready" can come before this round's arena.
    this.arena.opEmpSync = !!this.opEmpSync;
    this.driver?.reset?.();
  }

  /** A message from the opponent (SMUS subject and content; `timestamp` the relay's clock), handled at the next frame. */
  receive(msg) {
    this.inbox.push(msg);
  }

  /** The match connection is gone (the relay's ConnectionProblem, or the socket closed). */
  connectionLost() {
    this.opponentLeft = true;
  }

  /** One frame: the robots, then the frame script. */
  tick() {
    if (this.ended) return;
    if (this.transition > 0) {
      // go("open") .. "start" .. the arena frame again: a few frames between rounds.
      if (--this.transition === 0) this.startRound();
      return;
    }
    this.arena.step();
    for (const msg of this.inbox.splice(0)) this.handle(msg);
    if (this.ended || this.transition) return;
    this.frameScript();
    // RecycleSprites, at the end of the frame script's prepareFrame.
    this.arena.recycle();
  }

  /** The frame script's own part of a frame (after the messages). */
  frameScript() {
    this.counter++;
    const a = this.arena;
    if (a.gBatt === 3) {
      if (this.result === "nada") this.makeTie();
      a.gBatt = 0;
    }
    const now = this.now();
    switch (this.state) {
      case "init":
        this.counter = 0;
        this.state = "sendready";
        this.lastReceived = now;
        break;
      case "sendready":
        this.send("ready", { ...position(a.me), keymap: "00000000", ip: "10.0.0.1", empsync: 1 });
        this.state = "waitOpponent";
        break;
      case "waitOpponent":
        if (this.opponentReady) this.state = "ping";
        else if (this.opponentLeft || now > this.lastReceived + SILENCE_MS) this.noConnection();
        else this.state = "sendready";
        break;
      case "ping":
        this.ping();
        this.stage = 0;
        this.stateTime = undefined;
        this.state = "countdown";
        break;
      case "countdown":
        // three, two, one, RAGE: a frame to show each, then a second from that frame.
        if (this.stateTime === undefined) this.stateTime = now;
        else if (now - this.stateTime >= 1000) {
          this.stateTime = undefined;
          if (++this.stage === 4) {
            this.fade = 100;
            this.state = "fadeOut";
          }
        }
        break;
      case "fadeOut":
        this.checkKeys();
        a.checkCollision();
        this.fade -= 5;
        if (this.fade <= 0) this.state = "Activate";
        break;
      case "Activate":
        this.checkKeys();
        a.checkCollision();
        this.ping();
        this.lastReceived = now;
        this.counter = 1;
        this.state = "idle";
        this.onRound("start");
        break;
      case "idle": {
        const sent = this.checkKeys();
        a.checkCollision();
        if (this.opponentLeft || now > this.lastReceived + SILENCE_MS) this.noConnection();
        // The keys this robot holds (the driver decides once a frame, in checkKeys, as a keyboard is read once).
        else if (!sent && this.refreshDue(a.me)) this.sendPosition(this.lastMap);
        break;
      }
      case "showResult":
        this.scale = 0.0001;
        this.state = "scaleText";
        break;
      case "scaleText":
        a.checkCollision();
        if (this.counter % 16 === 0) this.sendPosition(this.lastMap);
        this.scale += 0.05;
        if (this.scale > 1) this.state = "doneScale";
        break;
      case "doneScale":
        this.state = "sendResult";
        break;
      case "sendResult":
        this.sendResult();
        this.state = "done";
        break;
      case "done":
        if (this.wonGames >= 3 || this.lostGames >= 3 || this.result === "walkover" || this.norevenge === 1) this.gameover("match over");
        else {
          this.state = "wait";
          this.waitSince = now;
        }
        break;
      case "wait":
        if (this.norevenge === 1) return this.goLobby();
        if (this.opponentLeft) return this.gameover("opponent left");
        a.checkCollision();
        this.rematchPolicy(now);
        break;
      default:
        break;
    }
  }

  /** The keys: the driver's, none while the battery is flat (s002 getKeyMap). */
  keyMap() {
    const me = this.arena.me;
    if (me.energy <= 0) return "00000000";
    return this.driver ? this.driver.decide(this.arena) : "00000000";
  }

  checkKeys() {
    const map = this.keyMap();
    if (map === this.lastMap) return false;
    this.sendPosition(map);
    this.arena.me.keyPressed(map, this.delay);
    this.lastMap = map;
    return true;
  }

  /**
   * Whether the position goes out again this frame. The original refreshes every 15 frames,
   * and the opponent's copy of this robot follows it only loosely: each "!" pulls it 4% of
   * the way and 30% of the angle, and zeroes its torque (receivedEvent). After a bounce off
   * a wall or the other robot this robot turns by its torque for a second or more and the
   * copy doesn't, so it heads elsewhere, meets other walls and ends up 1000 world units off
   * at speed (docs/ai.md, "Known divergences"). So every 5 frames, and every frame while
   * torque turns it.
   */
  refreshDue(me) {
    return this.counter % this.refresh.frames === 0 || Math.abs(me.torque) > this.refresh.torque;
  }

  sendPosition(keymap) {
    const me = this.arena.me;
    this.send("!", { ...position(me), keymap, ds: { energy: float(me.energy), pansar: me.pansar }, SL: 0, sp: this.playerSp });
  }

  ping() {
    this.send("p2p_ping", undefined);
    this.pingTime = this.realNow();
  }

  /** The opponent stopped answering or left: the round is this side's (s002 noConnection, the server reachable). */
  noConnection() {
    if (this.result !== "nada") return;
    this.makeWinner();
    this.result = "walkover";
    this.norevenge = 1;
  }

  localLost() {
    this.result = "lost";
    this.winnerId = this.opponent.robotid;
    this.lostGames++;
    this.gameover();
  }

  makeWinner() {
    this.arena.sendAllSprites("stopshoot");
    if (this.result !== "nada") return;
    this.winnerId = this.me.robotid;
    this.result = "won";
    this.arena.result = "won";
    this.wonGames++;
    this.gameover();
  }

  makeTie() {
    this.result = "tie";
    this.arena.result = "tie";
    this.winnerId = 0;
    this.gameover();
  }

  gameover(reason) {
    if (reason) {
      this.state = "gameover";
      this.ended = true;
      this.log(`match over (${reason}): ${this.wonGames}-${this.lostGames}`);
      this.onEnd(reason);
      return;
    }
    this.state = "showResult";
    this.onRound(this.result);
  }

  goLobby() {
    this.send("norevenge", undefined);
    this.gameover("no rematch");
  }

  sendResult() {
    const winner = this.result === "won" || (this.result === "walkover" && this.winnerId === this.me.robotid) ? this.me.robotid : this.result === "tie" ? 0 : this.winnerId ?? 0;
    this.report(winner);
  }

  /** Between rounds: take the opponent's offer of another round, or make one. */
  rematchPolicy(now) {
    const { askMs, acceptMs, giveUpMs } = this.rematch;
    if (this.rev === "opponent" && now - this.revAt >= acceptMs) {
      this.sendRev("OK");
    } else if (!this.asked && this.rev === undefined && askMs >= 0 && now - this.waitSince >= askMs) {
      this.asked = true;
      this.sendRev("Play Again?");
    } else if (now - this.waitSince >= giveUpMs) {
      this.goLobby();
    }
  }

  /** s002 sendRev: "Play Again?" asks (revenge1), "OK" accepts (revenge2) and starts the next round. */
  sendRev(str) {
    const text = `${this.me.robotname}:\t${str}`;
    if (/PLAY AGAIN/i.test(str)) {
      this.send("revenge1", { text });
      this.rev = "me";
    } else if (/OK/i.test(str)) {
      this.send("revenge2", { text });
      this.rev = undefined;
      this.nextRound();
    }
  }

  nextRound() {
    this.state = "gorevenge";
    this.transition = 8;
  }

  /** ArenaMessageHandler, then the frame script's Received. */
  handle({ subject, content, timestamp, errorCode = 0 }) {
    if (errorCode !== 0) {
      this.connectionLost();
      return;
    }
    if (subject === "p2p_ping") this.send("p2p_pong", undefined);
    this.lastReceived = this.now();
    const a = this.arena;
    const opp = a.opponent;
    const c = content && typeof content === "object" ? content : {};
    switch (subject) {
      case "p2p_pong": {
        const t = this.realNow() - (this.pingTime ?? this.realNow());
        if (this.timeDiff === undefined && timestamp !== undefined) this.timeDiff = this.realNow() - timestamp;
        this.delay = Math.min(300, 0.8 * this.delay + 0.2 * Math.trunc(t / 2));
        break;
      }
      case "!": {
        if (this.state === "init") break;
        let lag = 0;
        if (timestamp !== undefined) {
          if (this.timeDiff === undefined) this.timeDiff = this.realNow() - timestamp;
          lag = this.realNow() - this.timeDiff - timestamp;
          this.timeDiff = 0.9 * this.timeDiff + 0.1 * (this.realNow() - timestamp);
        }
        opp.receivedEvent(Number(c.x), Number(c.y), Number(c.dx), Number(c.dy), Number(c.angle), Number(c.speed), lag);
        if (typeof c.keymap === "string" && c.keymap.length >= 8) opp.keyEvent(c.keymap);
        opp.updateDamage(c.ds);
        break;
      }
      case "ready":
        opp.receivedEvent(Number(c.x), Number(c.y), Number(c.dx), Number(c.dy), Number(c.angle), Number(c.speed), undefined);
        this.opEmpSync = Number(c.empsync) === 1;
        a.opEmpSync = this.opEmpSync;
        // arenaFixes.startSync: player 2 answers in either half of the alternation.
        if ((this.state === "waitOpponent" || this.state === "sendready") && this.role === "guest") {
          this.send("ready ok", { ip: "10.0.0.1" });
          this.opponentReady = 1;
        }
        break;
      case "ready ok":
        this.opponentReady = 1;
        break;
      case "lost": {
        // The original takes the opponent's loss even after this side's own (both lost at
        // once), counting the round twice; a decided round stays decided here.
        if (this.result !== "nada") break;
        a.result = "nada";
        this.makeWinner();
        const csp = Number(c.sp);
        const andra = csp === 10 ? 20 : 10;
        a.robots[andra].pansar = 0;
        const target = a.robots[csp];
        if (target && target.state !== "fall" && target.state !== "hopp") target.state = "over";
        else if (target) target.prestate = "over";
        break;
      }
      case "nobatt":
        a.gBatt |= 2;
        break;
      case "walkover":
        this.norevenge = 1;
        this.makeWinner();
        this.result = "walkover";
        break;
      case "tip":
        opp.tip();
        break;
      case "norevenge":
        this.norevenge = 1;
        break;
      case "TIE":
        if (this.result === "nada") this.makeTie();
        break;
      case "fastiklo":
        // The opponent's claw caught this side's robot: held where its client has both.
        a.sendSprite(c.sp, "hakafast");
        a.robots[10].setrob(c.r1pos, c.r1rot);
        a.robots[20].setrob(c.r2pos, c.r2rot);
        break;
      case "lossiklo":
        a.sendAllSprites("makenormal");
        a.sendAllSprites("release");
        a.robots[10].setrob(c.r1pos, c.r1rot);
        a.robots[20].setrob(c.r2pos, c.r2rot);
        break;
      case "minigo":
      case "miniboom":
      case "setmini":
        a.sendSprite(c.sp, subject, c);
        break;
      case "explode":
        a.sendSprite(c.sp, "explode");
        break;
      case "empstate":
        opp.empSync(c.typ);
        break;
      case "empclear":
        opp.empSyncClear();
        break;
      case "NOTIE": {
        const r = a.robots[Number(c.sp)];
        r?.MakeLoser();
        break;
      }
      case "revenge1":
        this.rev = "opponent";
        this.revAt = this.now();
        break;
      case "revenge2":
      case "draw2":
        if (this.state === "wait") this.nextRound();
        break;
      default:
        // chat and draw offers: nothing the bot acts on.
        break;
    }
  }
}
