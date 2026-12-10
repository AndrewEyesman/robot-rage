// arena104 behavior 160, the chat field's send button (sprite 212): sends the line.
//
// In the score the button and its word SEND are painted into the chat panel's bitmap
// (sprite 210, member 185), and sprite 212 is an invisible shape over it that takes the
// clicks. The port draws it as SURRENDER and OFFER DRAW are drawn instead: the plain
// button art with a text label on it, over the painted one, moving with the panel and
// changing colour as they do (robotwars s052).

import { Behavior, INK, TextMember, cursor, member, puppetSprite, rgbColor, sendSprite, sprite } from '../../director';
import { sym } from '../../lingo';
import { playsound } from '../robotwars/s030-soundscript';

const PANEL = 210;
const BUTTON = 217;
const LABEL = 218;

// A "SEND" label made from the cast's CHAT label (member 188: Impact 14, as SURRENDER's).
const labels = new WeakMap<object, TextMember>();
function sendLabel(): TextMember {
  const src = member(188, 1) as TextMember;
  let m = labels.get(src);
  if (!m) {
    m = new TextMember(src.castLib, 0, 'SEND');
    m.styled = src.styled.clone();
    m.paragraphs = src.paragraphs.map((p) => ({ ...p }));
    m.alignment = src.alignment;
    m.wordWrap = src.wordWrap;
    m.fixedLineSpace = src.fixedLineSpace;
    m.boxWidth = src.boxWidth;
    m.boxHeight = src.boxHeight;
    m.bgColor = src.bgColor;
    m.text = 'SEND';
    labels.set(src, m);
  }
  return m;
}

export class ChatSend extends Behavior {
  beginSprite() {
    puppetSprite(BUTTON, 1);
    puppetSprite(LABEL, 1);
    const label = sprite(LABEL);
    label.member = sendLabel();
    label.ink = INK.backgroundTransparent;
    sprite(BUTTON).member = 'button';
    // Their labels start in the score's colour, before any hover.
    label.color = rgbColor(204, 204, 0);
    this.place();
  }

  endSprite() {
    for (const n of [BUTTON, LABEL]) {
      sprite(n).member = null;
      puppetSprite(n, 0);
    }
  }

  /** Over the painted button: it sits at (173, 72) in the panel's bitmap (registration 161, 53). */
  place() {
    const panel = sprite(PANEL);
    sprite(BUTTON).locH = panel.locH + 69;
    sprite(BUTTON).locV = panel.locV + 33;
    sprite(LABEL).locH = panel.locH + 23;
    sprite(LABEL).locV = panel.locV + 24;
  }

  prepareFrame() {
    this.place();
  }

  setMember(n: string) {
    sprite(BUTTON).member = 'button' + n;
    const shade = n === 'D' ? 128 : 196;
    sprite(LABEL).color = rgbColor(shade, shade, 0);
  }

  mouseEnter() {
    this.setMember('');
    cursor(280);
  }

  mouseLeave() {
    this.setMember('');
    cursor(-1);
  }

  mouseDown() {
    playsound('knappljud', 255);
    this.setMember('D');
  }

  mouseUpOutSide() {
    this.setMember('');
  }

  mouseUp() {
    this.setMember('');
    sendSprite(211, sym('ChatLineEnter'));
  }
}
