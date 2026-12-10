// factory0604 script 276 "sellStuff behavior": a parent script on the Sell room's
// "sell" button (a puppet sprite): sells the part (#SellPart to the frame script).
// The port draws it as the other buttons are, with its label on sp + 2
// (labelled-button.ts): the label's colour and the pressed art follow the mouse.

import { cursor, sendSprite, sprite, the } from '../../director';
import type { LValue } from '../../lingo';
import { setLabelledButton } from './labelled-button';

export class SellStuffBehavior {
  sp: number;
  pname: LValue;
  dName: string;
  n: LValue;
  x: number;

  constructor(sp0: number, name0: LValue, n0: LValue) {
    this.sp = sp0;
    this.pname = name0;
    this.n = n0;
    this.dName = 'sell btn';
    this.x = sprite(this.sp).locH;
  }

  mouseEnter() {
    setLabelledButton(this.sp, this.sp + 2, 'up');
    if (!the.stillDown) cursor(280);
  }

  mouseLeave() {
    setLabelledButton(this.sp, this.sp + 2, 'up');
    if (!the.stillDown) cursor(-1);
  }

  mouseDown() {
    setLabelledButton(this.sp, this.sp + 2, 'down');
  }

  mouseUpOutSide() {
    setLabelledButton(this.sp, this.sp + 2, 'up');
  }

  mouseUp() {
    setLabelledButton(this.sp, this.sp + 2, 'up');
    sendSprite(6, 'InitRobot');
    sendSprite(0, 'SellPart', this.pname, this.n);
  }

  endSprite() {}
}
