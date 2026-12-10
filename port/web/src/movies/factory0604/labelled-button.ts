// The shop's BUY NOW! and SELL NOW! buttons drawn as its other buttons are (LOBBY,
// TRAINING, QUIT): the plain button art with a text label on it, instead of the
// bitmaps with the words painted in ("buy btn", "sell btn"), which go soft on a scaled
// stage. Not part of the original scripts.
//
// The label is a copy of TRAINING's (robotwars member 78: Impact 14), 10 px in and
// 6 px down from the button's corner as the others sit, and changes colour as the
// others do (robotwars s052 btnroll&down): the score's yellow until the first hover,
// 196 after, 128 with the pressed art while held.

import { INK, TextMember, memberOf, rgbColor, sprite } from '../../director';

export type ButtonState = 'up' | 'down';

const labels = new WeakMap<object, Map<string, TextMember>>();

function labelMember(text: string): TextMember {
  const src = memberOf(78, TextMember, 'robotwars');
  let byText = labels.get(src);
  if (!byText) labels.set(src, (byText = new Map()));
  let m = byText.get(text);
  if (!m) {
    m = new TextMember(src.castLib, 0, text);
    m.styled = src.styled.clone();
    m.paragraphs = src.paragraphs.map((p) => ({ ...p }));
    m.alignment = src.alignment;
    m.wordWrap = src.wordWrap;
    m.fixedLineSpace = src.fixedLineSpace;
    m.boxWidth = src.boxWidth;
    m.boxHeight = src.boxHeight;
    m.bgColor = src.bgColor;
    m.text = text;
    byText.set(text, m);
  }
  return m;
}

/** Turn button sprite `btn` into the plain button art with `text` on label sprite `lbl`. */
export function showLabelledButton(btn: number, lbl: number, text: string) {
  const button = sprite(btn);
  button.member = 'button';
  const label = sprite(lbl);
  label.puppet = true;
  label.member = labelMember(text);
  label.ink = INK.backgroundTransparent;
  label.blend = 100;
  label.visible = true;
  if (label.locZ <= button.locZ) label.locZ = button.locZ + 1;
  label.color = rgbColor(204, 204, 0);
  placeLabel(btn, lbl);
}

/** Keep the label on its button (after the button moves). */
export function placeLabel(btn: number, lbl: number) {
  const b = sprite(btn).bounds;
  sprite(lbl).locH = b.left + 10;
  sprite(lbl).locV = b.top + 6;
}

/** The pressed or raised look, label colour included. */
export function setLabelledButton(btn: number, lbl: number, state: ButtonState) {
  sprite(btn).member = state === 'down' ? 'buttonD' : 'button';
  const shade = state === 'down' ? 128 : 196;
  sprite(lbl).color = rgbColor(shade, shade, 0);
}

export function hideLabel(lbl: number) {
  const label = sprite(lbl);
  label.member = null;
  label.puppet = false;
}
