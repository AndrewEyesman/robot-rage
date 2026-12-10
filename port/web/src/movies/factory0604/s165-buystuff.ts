// factory0604 behaviors 165 and 202 "buyStuff" (the same handlers; 165 is in the score,
// 202 lists fewer parts in its parameter dialog): the Buy button of a part page; buys
// #pname (RegisterBuy). The port draws the BUY NOW! button ("buy btn", its words
// painted in) as the other buttons are, with its label on channel 349 (labelled-button.ts).

import { Behavior, cursor, sprite } from '../../director';
import type { LValue } from '../../lingo';
import { RegisterBuy } from '../robotwars/s017-money-manager';
import { hideLabel, setLabelledButton, showLabelledButton } from './labelled-button';

const BUY_LABEL = 349;

export class BuyStuff extends Behavior {
  sp = 0;
  pname: LValue;
  dName = '';
  /** "D" for 165 and 202; 265 names its pressed member "<name> D". */
  protected pressed = 'D';

  private labelled = false;

  beginSprite() {
    this.sp = this.spriteNum;
    this.dName = sprite(this.sp).member.name;
    this.labelled = this.dName === 'buy btn';
    if (this.labelled) showLabelledButton(this.sp, BUY_LABEL, 'BUY NOW!');
  }

  endSprite() {
    if (this.labelled) hideLabel(BUY_LABEL);
  }

  mouseEnter() {
    if (this.labelled) setLabelledButton(this.sp, BUY_LABEL, 'up');
    cursor(280);
  }

  mouseLeave() {
    if (this.labelled) setLabelledButton(this.sp, BUY_LABEL, 'up');
    cursor(-1);
  }

  mouseDown() {
    if (this.labelled) setLabelledButton(this.sp, BUY_LABEL, 'down');
    else sprite(this.sp).member = this.dName + this.pressed;
  }

  mouseUp() {
    if (this.labelled) setLabelledButton(this.sp, BUY_LABEL, 'up');
    else sprite(this.sp).member = this.dName;
    RegisterBuy(this.pname);
  }

  mouseUpOutSide() {
    if (this.labelled) setLabelledButton(this.sp, BUY_LABEL, 'up');
    else sprite(this.sp).member = this.dName;
  }
}
