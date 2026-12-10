// arena104 behavior 159 "chat but" (the CHAT button, sprite 213): raises the chat field
// unless chat is off (gCHat) or the abuse dialog is up (gAbuse).

import { Behavior, G, INK, cursor, member, pass, puppetSprite, rgbColor, sendSprite, sprite } from '../../director';
import { sym, type LSymbol, type LValue } from '../../lingo';
import { playsound } from '../robotwars/s030-soundscript';
import { eq } from './util';

// global gCHat, gAbuse

const chatOn = () => eq(G.gCHat, 1) && eq(G.gAbuse, 0);
const CHAT_LABEL_SPRITE = 216;

export class ChatBut extends Behavior {
  sp: number = undefined as unknown as number;
  pState: LSymbol | undefined = undefined;

  beginSprite() {
    this.sp = this.spriteNum;
    G.gAbuse = 0;

    // The score uses a bitmap with a baked-in CHAT label. Draw it as SURRENDER and
    // OFFER DRAW are drawn instead: the plain button art with the cast's text label on
    // it (member 188, unused in the score), at the same place and in the same colours.
    const button = sprite(this.sp);
    puppetSprite(CHAT_LABEL_SPRITE, 1);
    const label = sprite(CHAT_LABEL_SPRITE);
    label.member = member(188, 1);
    label.ink = INK.backgroundTransparent;
    this.setMember(eq(G.gCHat, 0) ? 'D' : '');
    // Their labels start in the score's colour, before any hover.
    if (!eq(G.gCHat, 0)) label.color = rgbColor(204, 204, 0);
    label.locH = button.bounds.left + 11;
    label.locV = button.bounds.top + 5;
    this.pState = sym('idle');
  }

  endSprite() {
    sprite(CHAT_LABEL_SPRITE).member = null;
    puppetSprite(CHAT_LABEL_SPRITE, 0);
  }

  mouseUp() {
    if (chatOn()) {
      this.setMember('');
      sendSprite(211, sym('ChatLineStart'));
      return pass();
    }
  }

  mouseEnter() {
    if (chatOn()) {
      this.setMember('');
      cursor(280);
    }
  }

  mouseLeave() {
    if (chatOn()) {
      this.setMember('');
      cursor(-1);
    }
  }

  mouseDown() {
    if (chatOn()) {
      playsound('knappljud', 255);
      this.setMember('D');
      return pass();
    }
  }

  mouseUpOutSide() {
    if (chatOn()) {
      this.setMember('');
      this.pState = sym('idle');
    }
  }

  setMember(n: string) {
    // As robotwars s052 (the other buttons): pressed 128, otherwise 196.
    sprite(this.sp).member = 'button' + n;
    const shade = n === 'D' ? 128 : 196;
    sprite(CHAT_LABEL_SPRITE).color = rgbColor(shade, shade, 0);
  }

  abuse(state: LValue) {
    if (state === sym('on')) {
      this.setMember('D');
    } else {
      this.setMember('');
    }
  }
}
