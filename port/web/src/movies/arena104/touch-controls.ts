// The port's touch controls for the arena (phones and tablets; src/mobile.ts says when a
// page is in touch mode, ?touch=1 and ?touch=0 force it). Only while a match or Training
// is being played, from the countdown on, and not while the chat line is open:
//
// - a stick at the bottom left for the arrows (up drives forward, down back, left and
//   right turn; diagonals press two);
// - a button for each of the robot's weapons at the bottom right, showing just its key
//   (the panel names the weapons): Z, X and C fire the first, second and third weapon
//   (initWeapons numbers them as the control panel lists them, "(Z) Flamethrower"), held
//   for as long as the key would be. A passive part (the plough, the spikes), which has
//   no key, gets no button;
// - a camera button at the 3D view's top right (just above it when held upright), which
//   steps through the views 1, 2 and 3 as the keys do.
//
// They press the keys through Player.virtualKey, so the arena reads them exactly as the
// keyboard's (keyMap, the frame script's keyUp). On a phone they sit on the strips of
// panel art beside the control panel, reaching up into the 3D view's lower corners;
// where those strips are too narrow (a tablet), just above the panel. Never over the
// panel's buttons (surrender, chat, the doors) or the middle of the view.
//
// A thumb doesn't land where it aims: around the stick and the fire buttons, and on the
// panel art beside the stage, are invisible areas that take a touch for them. A touch off
// the stick brings the stick to it (it drives from there, and goes home on lifting); a
// touch off the fire buttons fires the nearest one (so the corner of a passive part's
// missing Z fires too).

import { STAGE_H, STAGE_W, bootHooks, type Player } from '../../director';
import { sym, type LSymbol } from '../../lingo';
import { onTouchMode, safeInsets } from '../../mobile';
import { MainFramescript } from './s002-main-framescript';
import { BackyardFramescript } from './s004-backyard-framescript';
import { PANEL_TOP } from './enhancements';

/** The frame scripts' states in which the robot is driven (and the countdown before). */
const MATCH_STATES = ['three', 'wait3', 'two', 'wait2', 'one', 'wait1', 'run', 'initfadeout', 'fadeOut', 'activate', 'idle'].map(sym);
const TRAINING_STATES = ['init', 'init2', 'idle'].map(sym);

/** A match or Training is being played: the controls are up. */
function playing(p: Player): boolean {
  if (p.movie?.name !== 'arena104') return false;
  const fs = p.frameScript;
  const states = fs instanceof MainFramescript ? MATCH_STATES : fs instanceof BackyardFramescript ? TRAINING_STATES : null;
  if (!states || !states.includes((fs as { state: LSymbol }).state)) return false;
  // The chat line (sprite 211) takes the keys while it's open.
  return p.sprite(211).getProp('state') === sym('hidden');
}

/** Weapon slot n's key and name from the control panel's text ("(Z)\tName"; no key for a passive part). */
function weaponOf(p: Player, n: number): string {
  const text = String((p.member(`weapon${n} text`) as { text?: string } | undefined)?.text ?? '');
  return text.startsWith('(') ? text.split('\t').slice(1).join(' ').trim() || '?' : '';
}

const CSS = `
#touch-controls { position: fixed; inset: 0; z-index: 2; pointer-events: none; display: none; touch-action: none; user-select: none; -webkit-user-select: none; font-family: sans-serif; }
#touch-controls.up { display: block; }
#touch-controls > div { position: absolute; pointer-events: auto; box-sizing: border-box; border-radius: 50%; touch-action: none; }
#touch-controls .stick { background: rgba(0, 0, 0, 0.22); border: 2px solid rgba(255, 255, 255, 0.35); }
#touch-controls .knob { position: absolute; left: 50%; top: 50%; width: 42%; height: 42%; margin: -21% 0 0 -21%; border-radius: 50%;
  background: rgba(255, 255, 255, 0.30); border: 2px solid rgba(255, 255, 255, 0.55); box-sizing: border-box; }
#touch-controls .arrow { position: absolute; width: 0; height: 0; border: 7px solid transparent; opacity: 0.55; }
#touch-controls .fire, #touch-controls .cam { background: rgba(0, 0, 0, 0.28); text-shadow: 0 1px 2px #000; border: 2px solid rgba(255, 255, 255, 0.40); color: rgba(255, 255, 255, 0.85);
  display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; overflow: hidden; }
#touch-controls .fire.down, #touch-controls .cam.down { background: rgba(255, 220, 60, 0.40); border-color: rgba(255, 230, 120, 0.85); }
#touch-controls .fire b { font-size: 1.7em; line-height: 1; }
#touch-controls > div.zone { border-radius: 0; }
`;

/** A button held by one finger at a time (`id`), from its own touch or a nearby one. */
interface Hold {
  el: HTMLDivElement;
  id: number | null;
  down: () => void;
  /** On lifting (`lifted`) or the touch cancelled. */
  up: (lifted: boolean) => void;
}

class TouchControls {
  private readonly root = document.createElement('div');
  private readonly stick = document.createElement('div');
  private readonly knob = document.createElement('div');
  private readonly fires: Hold[] = [];
  private readonly holds: Hold[] = [];
  private readonly cam = document.createElement('div');
  /** The areas that take touches meant for the stick, and for the fire buttons: around them, and beside the stage's panel. */
  private readonly driveZones = [document.createElement('div'), document.createElement('div')];
  private readonly fireZones = [document.createElement('div'), document.createElement('div')];
  /** The stick's place, and where a touch off it brought it (null: at its place). */
  private stickHome = { left: 0, top: 0 };
  /** (Its middle, under the finger that brought it.) */
  private stickFloat: { x: number; y: number } | null = null;
  /** The keys these controls hold down. */
  private readonly held = new Set<string>();
  private stickPointer: number | null = null;
  private shown = false;
  private labels = '';
  private size = '';

  constructor(private readonly p: Player) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    this.root.id = 'touch-controls';
    // Under the controls, so a touch on a control is the control's.
    for (const z of [...this.driveZones, ...this.fireZones]) {
      z.className = 'zone';
      this.root.append(z);
    }
    this.bindFireZones();
    this.stick.className = 'stick';
    this.knob.className = 'knob';
    this.stick.append(this.knob);
    for (const [side, edge] of [['top', 'bottom'], ['bottom', 'top'], ['left', 'right'], ['right', 'left']]) {
      const a = document.createElement('div');
      a.className = 'arrow';
      Object.assign(a.style, { [side]: '5%', [edge === 'bottom' || edge === 'top' ? 'left' : 'top']: 'calc(50% - 7px)', [`border-${edge}-color`]: '#fff' });
      this.stick.append(a);
    }
    this.root.append(this.stick);
    for (const key of ['KeyZ', 'KeyX', 'KeyC']) {
      const b = document.createElement('div');
      b.className = 'fire';
      b.dataset.key = key;
      this.fires.push(this.hold(b, () => this.set(key, true), () => this.set(key, false)));
      this.root.append(b);
    }
    this.cam.className = 'cam';
    this.cam.innerHTML = '<svg viewBox="0 0 24 24" width="55%" height="55%"><path fill="currentColor" d="M9 4 7.2 6H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3.2L15 4H9zm3 4.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zm0 2a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"/></svg>';
    // The view steps on lifting only, not when the browser cancels the touch.
    this.hold(this.cam, () => {}, (lifted) => lifted && this.nextCamera());
    this.root.append(this.cam);
    this.bindStick();
    document.body.append(this.root);
    addEventListener('blur', () => this.releaseAll());
    document.addEventListener('visibilitychange', () => this.releaseAll());
    const loop = () => {
      this.update();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /** Press or release a key, once. */
  private set(key: string, down: boolean) {
    if (down === this.held.has(key)) return;
    if (down) this.held.add(key);
    else this.held.delete(key);
    this.p.virtualKey(key, down);
  }

  private releaseAll() {
    for (const k of [...this.held]) this.set(k, false);
    this.stickPointer = null;
    this.stickHomeAgain();
    this.knob.style.transform = '';
    // Their fingers too: a finger whose lifting never came (the page hidden under it) no
    // longer keeps its button from the next touch.
    for (const b of this.holds) {
      b.id = null;
      b.el.classList.remove('down');
    }
  }

  /** A button held by one finger at a time: `down` on touch, `up` when it lifts (or is cancelled). */
  private hold(el: HTMLDivElement, down: () => void, up: (lifted: boolean) => void): Hold {
    const b: Hold = { el, id: null, down, up };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.press(b, e.pointerId)) el.setPointerCapture(e.pointerId);
    });
    const end = (e: PointerEvent) => {
      // Kept from the window's pointerup, where the stage would take it for its own.
      e.stopPropagation();
      this.release(b, e.pointerId, e.type === 'pointerup');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    // A capture lost with no lifting seen (the browser took the touch) lets go too.
    el.addEventListener('lostpointercapture', end);
    this.holds.push(b);
    return b;
  }

  private press(b: Hold, pointer: number): boolean {
    if (b.id !== null) return false;
    b.id = pointer;
    b.el.classList.add('down');
    b.down();
    return true;
  }

  private release(b: Hold, pointer: number, lifted = false) {
    if (b.id !== pointer) return;
    b.id = null;
    b.el.classList.remove('down');
    if (this.shown) b.up(lifted);
  }

  /** A touch beside the fire buttons fires the nearest one, held until it lifts. */
  private bindFireZones() {
    for (const z of this.fireZones) {
      z.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        let best: Hold | null = null;
        let bestD = Infinity;
        for (const b of this.fires) {
          if (b.el.style.display === 'none') continue;
          const r = b.el.getBoundingClientRect();
          const d = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
          if (d < bestD) (best = b), (bestD = d);
        }
        if (best && this.press(best, e.pointerId)) z.setPointerCapture(e.pointerId);
      });
      const end = (e: PointerEvent) => {
        e.stopPropagation();
        for (const b of this.fires) this.release(b, e.pointerId);
      };
      z.addEventListener('pointerup', end);
      z.addEventListener('pointercancel', end);
      z.addEventListener('lostpointercapture', end);
    }
  }

  /** The stick back at its place after a touch off it brought it. */
  private stickHomeAgain() {
    if (!this.stickFloat) return;
    this.stickFloat = null;
    Object.assign(this.stick.style, { left: `${this.stickHome.left}px`, top: `${this.stickHome.top}px`, pointerEvents: '' });
  }

  /** The stick brought to a finger: its middle under it. It takes no touches there (its
   * finger is the area's, captured), so it never hides what's under it from another finger. */
  private stickToFloat() {
    if (!this.stickFloat) return;
    const S = this.stick.offsetWidth;
    Object.assign(this.stick.style, { left: `${Math.round(this.stickFloat.x - S / 2)}px`, top: `${Math.round(this.stickFloat.y - S / 2)}px`, pointerEvents: 'none' });
  }

  private bindStick() {
    const el = this.stick;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const R = r.width / 2;
      let dx = (e.clientX - r.left - R) / R;
      let dy = (e.clientY - r.top - R) / R;
      const len = Math.hypot(dx, dy);
      // Eight directions of 45 degrees each, past a dead zone in the middle.
      const go = len > 0.22;
      const ux = go ? dx / len : 0;
      const uy = go ? dy / len : 0;
      const T = Math.sin(Math.PI / 8);
      this.set('ArrowUp', uy < -T);
      this.set('ArrowDown', uy > T);
      this.set('ArrowLeft', ux < -T);
      this.set('ArrowRight', ux > T);
      if (len > 0.6) (dx *= 0.6 / len), (dy *= 0.6 / len);
      this.knob.style.transform = `translate(${dx * R}px, ${dy * R}px)`;
    };
    const start = (e: PointerEvent, from: HTMLDivElement) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.stickPointer !== null) return;
      this.stickPointer = e.pointerId;
      from.setPointerCapture(e.pointerId);
      if (from !== el) {
        // A touch off the stick: the stick comes to it (its middle under the finger, even
        // partly off the screen), so the thumb starts from the middle wherever it landed.
        this.stickFloat = { x: e.clientX, y: e.clientY };
        this.stickToFloat();
      }
      move(e);
    };
    const end = (e: PointerEvent) => {
      e.stopPropagation();
      if (e.pointerId !== this.stickPointer) return;
      this.stickPointer = null;
      for (const k of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) this.set(k, false);
      this.knob.style.transform = '';
      this.stickHomeAgain();
    };
    for (const from of [el, ...this.driveZones]) {
      from.addEventListener('pointerdown', (e) => start(e, from));
      from.addEventListener('pointermove', (e) => {
        if (e.pointerId === this.stickPointer) move(e);
      });
      from.addEventListener('pointerup', end);
      from.addEventListener('pointercancel', end);
      from.addEventListener('lostpointercapture', end);
    }
  }

  /** The camera key after the current view's (1, 2, 3, then 1 again), pressed and released. */
  private nextCamera() {
    const now = Number(this.p.globals.pNowCam) || 0;
    const key = `Digit${(now % 3) + 1}`;
    this.p.virtualKey(key, true);
    this.p.virtualKey(key, false);
  }

  private update() {
    const show = playing(this.p);
    if (show !== this.shown) {
      this.shown = show;
      this.root.classList.toggle('up', show);
      if (!show) this.releaseAll();
    }
    if (!show) return;
    const labels = [1, 2, 3].map((n) => weaponOf(this.p, n));
    if (labels.join('\n') !== this.labels) {
      this.labels = labels.join('\n');
      labels.forEach((name, i) => {
        const b = this.fires[i].el;
        b.style.display = name ? '' : 'none';
        b.innerHTML = '';
        const key = document.createElement('b');
        key.textContent = 'ZXC'[i];
        b.append(key);
        b.setAttribute('aria-label', name);
        if (!name) this.set(b.dataset.key!, false);
      });
    }
    // The cutout's side changes with no change of size when the phone turns round.
    const i = safeInsets();
    const size = `${innerWidth}x${innerHeight} ${this.p.left} ${this.p.top} ${this.p.scale} ${i.top} ${i.right} ${i.bottom} ${i.left}`;
    if (size !== this.size) {
      this.size = size;
      this.place();
    }
  }

  /** Size and place the controls for the window and the stage's layout. */
  private place() {
    const p = this.p;
    const W = innerWidth;
    const H = innerHeight;
    const safe = safeInsets(); // a phone's camera cutout, kept clear
    const S = Math.round(Math.max(110, Math.min(170, Math.min(W, H) * 0.34))); // the stick
    const B = Math.round(S * 0.46); // a fire button
    const m = Math.round(S * 0.08); // the margin
    const stageBottom = p.top + STAGE_H * p.scale;
    const panelTop = p.top + PANEL_TOP * p.scale;
    // Where the stick and the fire buttons (2.15 buttons high) sit: just under the stage
    // in the black bar there (a phone or tablet held upright), as the camera button sits
    // just over it, else (sideways, on any width) just above the panel.
    const fireH = B * 2.15;
    let stickBottom: number;
    let fireBottom: number;
    if (H - stageBottom >= S + 2 * m) {
      stickBottom = Math.round(stageBottom + m + S);
      fireBottom = Math.round(stageBottom + m + fireH);
    } else {
      stickBottom = panelTop - m;
      fireBottom = Math.round(panelTop - m - B * 0.2); // X hangs a fifth of a button below Z
    }
    const box = (el: HTMLElement, x: number, y: number, d: number) =>
      Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${d}px`, height: `${d}px`, fontSize: `${Math.round(d * 0.26)}px` });
    this.stickHome = { left: m + safe.left, top: stickBottom - S };
    box(this.stick, this.stickHome.left, this.stickHome.top, S);
    // Resized under a finger (the phone turned): the finger keeps the stick, its middle where it was.
    this.stickToFloat();
    // Z in the corner, X to its left, C above it: an arc round the right thumb.
    const right = W - m - safe.right;
    box(this.fires[0].el, right - B, fireBottom - B, B);
    box(this.fires[1].el, right - B * 2.1, fireBottom - B * 0.8, B);
    box(this.fires[2].el, right - B * 1.05, fireBottom - fireH, B);
    // The camera at the right, away from the thumbs: in the black bar over the stage when
    // there is one (held upright), just above the stage, else in the 3D view's top right corner.
    const c = Math.round(B * 0.7);
    const camTop = p.top >= c + 2 * m + safe.top ? p.top - m - c : Math.max(safe.top, p.top) + m;
    box(this.cam, right - c, camTop, c);
    // The areas taking touches for them: up to a third of the width each side (reaching
    // past a notch, and always a little beyond the stick and X), from half a stick
    // (or button) above them down to the panel (clear of the full screen button, the
    // camera button and the view's middle), or the black bar's halves under the stage;
    // and, sideways, the panel art beside the stage, down to the bottom.
    const rect = (el: HTMLElement, x0: number, y0: number, x1: number, y1: number) => {
      const shown = x1 - x0 >= 20 && y1 - y0 >= 20;
      Object.assign(el.style, shown ? { display: '', left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` } : { display: 'none' });
    };
    const stageRight = p.left + STAGE_W * p.scale;
    if (H - stageBottom >= S + 2 * m) {
      rect(this.driveZones[0], 0, stageBottom, W / 2, H);
      rect(this.fireZones[0], W / 2, stageBottom, W, H);
      rect(this.driveZones[1], 0, 0, 0, 0);
      rect(this.fireZones[1], 0, 0, 0, 0);
    } else {
      const stickRight = this.stickHome.left + S;
      const xLeft = right - B * 2.1;
      const driveRight = Math.max(stickRight + m, Math.min(W * 0.33, stickRight + S * 0.6));
      const fireLeft = Math.min(xLeft - m, Math.max(W * 0.67, xLeft - B * 1.2));
      const clearTop = safe.top + 48; // under the full screen button (6 + 34 px)
      rect(this.driveZones[0], 0, Math.max(clearTop, stickBottom - S * 1.5), driveRight, panelTop);
      rect(this.fireZones[0], fireLeft, Math.max(camTop + c + m, fireBottom - fireH - B * 0.6), W, panelTop);
      rect(this.driveZones[1], 0, panelTop, Math.min(driveRight, p.left), H);
      rect(this.fireZones[1], Math.max(fireLeft, stageRight), panelTop, W, H);
    }
  }
}

bootHooks.push((p) => onTouchMode(() => new TouchControls(p)));
