// Shockwave Multiuser (SMUS) messages with Lingo values as content, as the port's
// Multiuser Xtra writes them (port/web/src/director/multiuser.ts, "SMUS encoding"):
// the bot speaks the arena's messages ("ready", "!", "lost"...) to the relay with these.
//
// Values: integers are JS integers, floats other numbers (or `float(x)` for a whole
// one), strings, symbols (LingoSymbol), points (LPoint), lists (arrays) and property
// lists (plain objects, symbol keys). Decoded property lists are objects with lowercased keys (Lingo
// looks properties up regardless of case).

import { LingoSymbol } from "../../../../../server/lingo.mjs";

const MUS_HEADER = 0x7200;
const T_VOID = 0, T_INT = 1, T_SYMBOL = 2, T_STRING = 3, T_FLOAT = 6, T_LIST = 7, T_POINT = 8, T_RECT = 9, T_PROPLIST = 10, T_MEDIA = 20;

/** A float that happens to be whole (Lingo keeps 100.0 a float). */
export class LFloat {
  constructor(value) {
    this.value = value;
  }
}
export const float = (x) => new LFloat(x);

/** A Lingo point (the claw's positions); decoded as { locH, locV }. */
export class LPoint {
  constructor(locH, locV) {
    this.locH = locH;
    this.locV = locV;
  }
}

// Latin-1 both ways, as Director's strings are bytes.
const latin1 = (s) => Uint8Array.from(String(s), (c) => c.charCodeAt(0) & 255);

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

class Writer {
  constructor() {
    this.parts = [];
  }
  bytes(n, write) {
    const b = new Uint8Array(n);
    write(new DataView(b.buffer));
    this.parts.push(b);
  }
  u16(n) {
    this.bytes(2, (d) => d.setUint16(0, n));
  }
  u32(n) {
    this.bytes(4, (d) => d.setUint32(0, n >>> 0));
  }
  i32(n) {
    this.bytes(4, (d) => d.setInt32(0, n | 0));
  }
  string(s) {
    const bytes = latin1(s);
    this.u32(bytes.length);
    this.parts.push(bytes);
    if (bytes.length % 2) this.parts.push(new Uint8Array(1));
  }
  value(v) {
    if (v === undefined || v === null) return this.u16(T_VOID);
    if (v instanceof LFloat || (typeof v === "number" && !Number.isInteger(v))) {
      this.u16(T_FLOAT);
      return this.bytes(8, (d) => d.setFloat64(0, v instanceof LFloat ? v.value : v));
    }
    if (typeof v === "number") {
      this.u16(T_INT);
      return this.i32(v);
    }
    if (typeof v === "string") {
      this.u16(T_STRING);
      return this.string(v);
    }
    if (v instanceof LingoSymbol) {
      this.u16(T_SYMBOL);
      return this.string(v.name);
    }
    if (v instanceof LPoint) {
      this.u16(T_POINT);
      this.value(v.locH);
      return this.value(v.locV);
    }
    if (Array.isArray(v)) {
      this.u16(T_LIST);
      this.u32(v.length);
      for (const x of v) this.value(x);
      return;
    }
    const entries = Object.entries(v);
    this.u16(T_PROPLIST);
    this.u32(entries.length);
    for (const [k, x] of entries) {
      this.value(new LingoSymbol(k));
      this.value(x);
    }
  }
  done() {
    return concat(this.parts);
  }
}

class Reader {
  constructor(buf) {
    this.b = buf;
    this.d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.pos = 0;
  }
  u16() {
    const n = this.d.getUint16(this.pos);
    this.pos += 2;
    return n;
  }
  u32() {
    const n = this.d.getUint32(this.pos);
    this.pos += 4;
    return n;
  }
  i32() {
    const n = this.d.getInt32(this.pos);
    this.pos += 4;
    return n;
  }
  string() {
    const len = this.u32();
    if (this.pos + len > this.b.length) throw new Error("string past the end");
    let s = "";
    for (let i = this.pos; i < this.pos + len; i++) s += String.fromCharCode(this.b[i]);
    this.pos += len + (len % 2);
    return s;
  }
  value() {
    const tag = this.u16();
    switch (tag) {
      case T_VOID:
        return undefined;
      case T_INT:
        return this.i32();
      case T_SYMBOL:
        return new LingoSymbol(this.string());
      case T_STRING:
        return this.string();
      case T_FLOAT: {
        const x = this.d.getFloat64(this.pos);
        this.pos += 8;
        return x;
      }
      case T_LIST: {
        const n = this.u32();
        const items = [];
        for (let i = 0; i < n; i++) items.push(this.value());
        return items;
      }
      case T_PROPLIST: {
        const n = this.u32();
        const out = {};
        for (let i = 0; i < n; i++) {
          const k = this.value();
          const v = this.value();
          out[(k instanceof LingoSymbol ? k.name : String(k)).toLowerCase()] = v;
        }
        return out;
      }
      case T_POINT:
        return { locH: this.value(), locV: this.value() };
      case T_RECT:
        return { left: this.value(), top: this.value(), right: this.value(), bottom: this.value() };
      case T_MEDIA: {
        const len = this.u32();
        const data = this.b.subarray(this.pos, this.pos + len);
        this.pos += len + (len % 2);
        return data;
      }
      default:
        throw new Error(`unknown SMUS value tag ${tag}`);
    }
  }
}

/** A whole frame: header 0x7200, payload length, then the message. */
export function encodeFrame({ errorCode = 0, timestamp = 0, subject, sender, recipients = [], content }) {
  const w = new Writer();
  w.i32(errorCode);
  w.u32(timestamp);
  w.string(subject);
  w.string(sender);
  w.u32(recipients.length);
  for (const r of recipients) w.string(r);
  w.value(content);
  const payload = w.done();
  const head = new Uint8Array(6);
  const d = new DataView(head.buffer);
  d.setUint16(0, MUS_HEADER);
  d.setUint32(2, payload.length);
  return concat([head, payload]);
}

/** A frame (with its 6-byte header) back to { errorCode, timestamp, subject, sender, recipients, content }. */
export function decodeFrame(frame) {
  const r = new Reader(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength).subarray(6));
  const errorCode = r.i32();
  const timestamp = r.u32();
  const subject = r.string();
  const sender = r.string();
  const n = r.u32();
  const recipients = [];
  for (let i = 0; i < n; i++) recipients.push(r.string());
  const content = r.pos < r.b.length ? r.value() : undefined;
  return { errorCode, timestamp, subject, sender, recipients, content };
}
