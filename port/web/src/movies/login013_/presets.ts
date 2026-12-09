// The robot list's create box with unranked robots (gameFixes.presets, movies/presets.ts).
//
// The original's NEW ROBOT slides in one panel: a name, CANCEL and CREATE (sprites 24-29,
// Newbtn and Namebtn, s081). Now NEW ROBOT first asks what kind of robot:
//
//   RANKED    the original's name panel, as it was;
//   UNRANKED  a panel of the six presets, then the name panel, which says which preset
//             the robot will have. CREATE sends it with the robot's name (createrobot
//             #preset, server/presets.mjs).
//
// The two new panels are drawn from the game's own art, in puppet channels above the
// score's (CHANNELS): the delete panel (member 73, its question painted out) behind
// the game's yellow buttons (member "button", with ButtonDown for the pressed image)
// and Impact labels like the original's. CANCEL on any panel, or NEW ROBOT again,
// closes the box.

import { Behavior, DColor, TextMember, member, newCastMember, sendSprite, sprite, the, type DImage } from '../../director';
import { EMPTY, num, rgb, sym } from '../../lingo';
import { OFFERED_PRESETS, UNRANKED_MARK, UNRANKED_RGB, presetById, unrankedLabel, type Preset } from '../presets';
import { ButtonDown } from './s002-button-down';

/** The panel's top left on the stage, where the name panel slides in (sprite 24). */
const PANEL = { x: 173, y: 127, w: 267, h: 189 };
/** The puppet channels the new panels use (the listrobots frame's score ends at 41). */
const FIRST = 60;
const CHANNELS = 40;
/** The original name panel's sprites (s081 Newbtn slides these by 390). */
const NAME_PANEL = [24, 25, 26, 27, 28, 29];
/** The name panel's two button columns (CANCEL and CREATE), which the new panels line up on. */
const COL = [12, 132];
/** The original's label colour on the name and delete panels. */
const LABEL = new DColor(204, 204, 0);

type Step = 'closed' | 'kind' | 'preset' | 'name';

let step: Step = 'closed';
let chosen: Preset | undefined;
let used = 0;

/** The preset CREATE sends, or undefined for a ranked robot. */
export const chosenPreset = () => chosen;

/** NEW ROBOT (and the name panel's CANCEL): opens the box at its first question, or closes it. */
export function toggleCreateBox() {
  if (step !== 'closed') return closeCreateBox();
  // The scrap panel open leaves the robot list waiting to delete, where CREATE sends
  // nothing: its own toggle (the list frame's DeleteRobot) closes it first.
  if (sprite(32).locV >= 0) sendSprite(0, 'DeleteRobot');
  show('kind');
}

export function closeCreateBox() {
  if (step === 'name') slideNamePanel(false);
  clear();
  chosen = undefined;
  step = 'closed';
}

/** After CREATE (the listrobotsframe slides the name panel out itself). */
export function createBoxSent() {
  clear();
  chosen = undefined;
  step = 'closed';
  // The name field went off the stage with its panel: no more typing into it.
  the.keyboardFocusSprite = 0;
}

function slideNamePanel(open: boolean) {
  const isOpen = sprite(24).locV >= 0;
  if (open === isOpen) return;
  for (const i of NAME_PANEL) sprite(i).locV = sprite(i).locV + (open ? 390 : -390);
  the.keyboardFocusSprite = open ? 25 : 0;
}

// ------------------------------------------------------------------ the robot list

/** Puppet channels for the robot rows' labels (beside the create box's). */
const ROW_TAGS = FIRST + CHANNELS;
let rowTagMembers: TextMember[] = [];

/**
 * The robot list's rows (members robotname1-5, sprites 16-20): an unranked robot's row
 * says so, with its preset, at its right end. `robots`: getmyrobots' list (#count, #preset).
 */
export function showRowTags(robots: { count: number; preset?: string }[]) {
  for (let i = 0; i < 5; i++) {
    const r = robots.find((x) => x.count === i + 1);
    const preset = r?.preset ? presetById(r.preset) : undefined;
    const s = sprite(ROW_TAGS + i);
    if (!preset) {
      s.visible = false;
      continue;
    }
    const row = sprite(16 + i);
    const m = (rowTagMembers[i] ??= newText('', { font: 'Verdana', size: 9, bold: true, color: new DColor(...UNRANKED_RGB), width: 160 }));
    m.text = unrankedLabel(preset);
    m.alignment = 'right';
    s.puppet = true;
    s.member = m as never;
    s.ink = 36;
    s.blend = 100;
    // Over its row (16-20), under the create box and the original's panels (24 and up).
    s.locZ = 21;
    // Centred on the row's bar (its capitals 3 px below the member's top), its right margin the name's left one.
    const top = num(row.rect.top) + 3;
    s.rect = { left: num(row.rect.right) - 160, top, right: num(row.rect.right), bottom: top + m.rect.bottom };
    s.visible = true;
  }
}

export function hideRowTags() {
  for (let i = 0; i < 5; i++) sprite(ROW_TAGS + i).visible = false;
}

// ------------------------------------------------------------------ drawing

let panelMember: { image: DImage } | undefined;

/**
 * The delete panel (login013_ member 73) with its question painted out: each column of
 * the question's box filled from the rows just above and below it, so the plates'
 * seams and the light run on through it.
 */
function cleanPanel() {
  if (panelMember) return panelMember;
  const src = member(73).image as DImage;
  const img = src.duplicate();
  const box = { left: 56, top: 36, right: 210, bottom: 60 };
  const px = (x: number, y: number) => (y * img.width + x) * 4;
  for (let x = box.left; x < box.right; x++) {
    const a = px(x, box.top - 1);
    const b = px(x, box.bottom);
    for (let y = box.top; y < box.bottom; y++) {
      const t = (y - box.top + 1) / (box.bottom - box.top + 1);
      const o = px(x, y);
      for (let c = 0; c < 3; c++) img.data[o + c] = Math.round(src.data[a + c] * (1 - t) + src.data[b + c] * t);
    }
  }
  // The name panel's soft drop shadow (member 62's translucent edge; the delete panel has none).
  const shadow = member(62).image as DImage;
  if (shadow.width === img.width && shadow.height === img.height) {
    for (let o = 0; o < img.data.length; o += 4) {
      if (src.data[o + 3] === 255) continue;
      for (let c = 0; c < 4; c++) img.data[o + c] = shadow.data[o + c];
    }
  }
  img.touch();
  const m = newCastMember('bitmap') as unknown as { image: DImage; name: string; useAlpha: boolean; depth: number };
  m.name = 'presetpanel';
  m.depth = src.depth;
  m.useAlpha = (member(73) as { useAlpha: boolean }).useAlpha;
  m.image = img;
  panelMember = m;
  return m;
}

type TextOptions = { font?: string; size?: number; color?: DColor; width?: number; center?: boolean; bold?: boolean };

/** The box's text members, made once each (opening the box again reuses them). */
const texts = new Map<string, TextMember>();

/** A text member for the box, made the first time it's needed. */
function text(s: string, o: TextOptions = {}) {
  const key = JSON.stringify([s, o.font, o.size, o.color && [o.color.r, o.color.g, o.color.b], o.width, o.center, o.bold]);
  let m = texts.get(key);
  if (!m) texts.set(key, (m = newText(s, o)));
  return m;
}

/** A new text member in the original's label styles: Impact for buttons and headings, Verdana for notes. */
function newText(s: string, { font = 'Impact *', size = 14, color = new DColor(0, 0, 0), width = 0, center = false, bold = false }: TextOptions = {}) {
  const m = newCastMember('text') as TextMember;
  m.text = s;
  m.font = font;
  m.fontSize = size;
  if (bold) m.fontStyle = ['bold'];
  m.color = color;
  if (width) m.width = width;
  if (center) m.alignment = 'center';
  return m;
}

function nextChannel() {
  const n = FIRST + used;
  used++;
  if (used > CHANNELS) throw new Error('create box: out of channels');
  return n;
}

function place(m: unknown, x: number, y: number, ink = 0) {
  const n = nextChannel();
  const s = sprite(n);
  s.puppet = true;
  s.member = m as never;
  s.ink = ink;
  // A channel keeps the tint a button gave its label (ButtonDown sets sprite(sp + 1).color),
  // which would recolour whatever text the next step puts there.
  s.foreColor = new DColor(0, 0, 0);
  s.backColor = new DColor(255, 255, 255);
  s.blend = 100;
  s.locZ = 500 + n;
  s.scriptInstanceList = [];
  const r = (m as { rect: { right: number; bottom: number } }).rect;
  s.rect = { left: PANEL.x + x, top: PANEL.y + y, right: PANEL.x + x + r.right, bottom: PANEL.y + y + r.bottom };
  s.visible = true;
  return n;
}

/** A click on one of the box's buttons. */
class CreateBoxButton extends Behavior {
  constructor(
    readonly sp: number,
    readonly onClick: () => void,
  ) {
    super();
  }
  mouseUp() {
    if (the.clickOn === this.sp) this.onClick();
  }
}

/** The game's button (member "button", pressed "buttonD") with its label, as the name panel's. */
function button(label: string, x: number, y: number, onClick: () => void, size = 14) {
  const sp = place(member('button'), x, y);
  const down = new ButtonDown();
  down.spriteNum = sp;
  down.sp = sp;
  down.pname = 'button';
  down.state = sym('idle');
  const click = new CreateBoxButton(sp, onClick);
  click.spriteNum = sp;
  sprite(sp).scriptInstanceList = [down, click];
  sprite(sp).cursor = 280;
  const lab = text(label, { size });
  const ls = place(lab, x + 10, y + (size === 14 ? 6 : 7), 36);
  sprite(ls).color = rgb(196, 196, 0);
  return sp;
}

function heading(s: string, y: number) {
  const shadow = text(s, { width: PANEL.w, center: true, color: new DColor(40, 40, 0) });
  place(shadow, 1, y + 1, 36);
  place(text(s, { width: PANEL.w, center: true, color: LABEL }), 0, y, 36);
}

function note(s: string, x: number, y: number, width: number, center = false) {
  place(text(s, { font: 'Verdana', size: 9, bold: true, color: LABEL, width, center }), x, y, 36);
}

function clear() {
  for (let i = FIRST; i < FIRST + used; i++) {
    const s = sprite(i);
    s.visible = false;
    s.scriptInstanceList = [];
    s.member = null;
    s.puppet = false;
  }
  used = 0;
}

function show(next: Step) {
  clear();
  step = next;
  if (next === 'kind') {
    place(cleanPanel(), 0, 0);
    heading('What kind of robot?', 12);
    button('RANKED', COL[0], 36, () => {
      chosen = undefined;
      clear();
      step = 'name';
      slideNamePanel(true);
    });
    button('UNRANKED', COL[1], 36, () => show('preset'));
    note('Start with 50 credits.\rBattles earn points\rand credits.', COL[0] + 2, 72, 124);
    note(`Start with a preset.\rBattles earn nothing.\rShown as ${UNRANKED_MARK} in the lobby.`, COL[1] + 2, 72, 124);
    button('CANCEL', COL[0], 132, closeCreateBox);
  } else if (next === 'preset') {
    place(cleanPanel(), 0, 0);
    heading('Choose a preset:', 12);
    // One row each: the preset's button, and beside it its credits.
    OFFERED_PRESETS.forEach((p, i) => {
      const y = 36 + i * 31;
      button(p.name.toUpperCase(), COL[0], y, () => choose(p));
      note(p.credits, COL[1] + 2, y + 7, 124);
    });
    button('BACK', COL[0], 132, () => show('kind'));
  } else if (next === 'name') {
    slideNamePanel(true);
    if (chosen) {
      // Above the panel's own question: which robot this will be.
      note(`Unranked ${chosen.name} robot\r${chosen.credits}`, 10, 10, PANEL.w - 20, true);
    }
  }
}

function choose(p: Preset) {
  chosen = p;
  show('name');
  (member('robotname_box') as { text: string }).text = EMPTY;
}
