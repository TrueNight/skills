import { compare, fixed, hypot } from "./fmt.ts";
import {
  arrange, canvasH, canvasW, cardItem, chipGap, chipH, chipWidth, corner, headH, headInset, inner, margin, minGap, pad,
  pointItem, portItem, stub, trackGap, trackRoom,
  type Frame, type Layout, type Link, type Path, type Point, type Port, type Rect, type Route,
} from "./layout.ts";
import type { Node } from "./model.ts";

const inset = 14; // between a card's corner and its outermost attach point
const tight = 10; // the card's corner radius: the inset when it saves a bend
const badgeClear = 14; // from a card's right edge to its flag badge (8), plus half an arrowhead and a pixel
const clear = 12; // between a run and a card it passes
const attachGap = 16; // between attach points on one side of a card
const minSpread = 8; // the closest two attach points come to keep a path straight

// layoutView lays the view out left to right and top to bottom and keeps the
// one that shows larger fitted into the canvas, left to right on a tie. badge
// holds the width of each node's flag badge, 0 for none.
export function layoutView(owner: Node | null, nodes: Node[], badge: number[], links: Link[], head: number): Frame {
  const lr = finish(arrange(owner, nodes, badge, links, head, false));
  const tb = finish(arrange(owner, nodes, badge, links, head, true));
  return scale(tb) > scale(lr) ? tb : lr;
}

function finish(l: Layout): Frame {
  attach(l);
  route(l);
  return frame(l);
}

// scale is the scale that shows the whole frame in the canvas, at most 1.
function scale(f: Frame): number {
  return Math.min(1, canvasW / f.w, canvasH / f.h);
}

const eps = 0.5;

// Span is where a path may run across the layers.
type Span = { lo: number; hi: number };

// Run is a stretch of a path at one y: its items from..to and the span all of
// them allow.
type Run = Span & { from: number; to: number };

// End is where a path meets a card: t is where it wants to, y where it does,
// and lo..hi the span of the run it starts.
type End = Span & { path: number; at: number; card: number; t: number; y: number; far: number };

// room is where a path may run at item i: a card's attach range on its near
// or far side, a waypoint's slot between the cards beside it, anywhere at a
// port. A card's range keeps inset from its corners, or only its corner
// radius when loose, and top to bottom its top side keeps clear of its flag
// badge.
function room(l: Layout, i: number, near: boolean, loose = false): Span {
  const it = l.items[i];
  if (it.kind === cardItem) {
    const ins = loose ? tight : inset;
    const badge = l.badge[it.card];
    return { lo: it.y - it.h / 2 + ins, hi: it.y + it.h / 2 - (l.tb && near && badge > 0 ? Math.max(ins, badge + badgeClear) : ins) };
  }
  if (it.kind === portItem) return { lo: -Infinity, hi: Infinity };
  const ly = l.layers[it.layer];
  const k = ly.indexOf(i);
  const s = { lo: -Infinity, hi: Infinity };
  for (let j = k - 1; j >= 0 && s.lo === -Infinity; j--) if (l.items[ly[j]].kind === cardItem) s.lo = extent(l, ly[j]).hi + clear;
  for (let j = k + 1; j < ly.length && s.hi === Infinity; j++) if (l.items[ly[j]].kind === cardItem) s.hi = extent(l, ly[j]).lo - clear;
  return s;
}

// extent is the span a card covers across the layers. A queue's back cards
// stick out to the top right.
function extent(l: Layout, i: number): Span {
  const it = l.items[i];
  const s = { lo: it.y - it.h / 2, hi: it.y + it.h / 2 };
  if (l.nodes[it.card].kind === "queue") {
    if (l.tb) s.hi += 8;
    else s.lo -= 8;
  }
  return s;
}

// runs splits a path into the fewest straight runs, each as long as it can
// be from the low end.
function runs(rooms: Span[]): Run[] {
  const out: Run[] = [];
  let r: Run = { ...rooms[0], from: 0, to: 0 };
  for (let j = 1; j < rooms.length; j++) {
    const lo = Math.max(r.lo, rooms[j].lo);
    const hi = Math.min(r.hi, rooms[j].hi);
    if (lo <= hi + eps) {
      r = { lo, hi: Math.max(lo, hi), from: r.from, to: j };
      continue;
    }
    out.push(r);
    r = { ...rooms[j], from: j, to: j };
  }
  out.push(r);
  return out;
}

// attach sets every path's y at each of its items. A path runs straight
// wherever the cards and slots it passes allow, so it bends only between
// runs. Where it meets a card it wants to sit level with its other end, else
// as near to it as the card allows; the ends on one side of a card then
// spread apart in that order, each within the run it starts.
function attach(l: Layout): void {
  const ends: End[] = [];
  const level: [End, End, Run][] = []; // both ends of a one-run path between two cards
  l.paths.forEach((p, pi) => {
    let rs = runs(p.items.map((i, j) => room(l, i, j > 0)));
    const loose = runs(p.items.map((i, j) => room(l, i, j > 0, true)));
    if (loose.length < rs.length) rs = loose;
    const last = p.items.length - 1;
    const end = (at: number): End | null => {
      const i = p.items[at];
      if (l.items[i].kind !== cardItem) return null;
      const low = at === 0;
      const r = low ? rs[0] : rs[rs.length - 1];
      const next = low ? rs[1] : rs[rs.length - 2];
      const other = l.items[p.items[low ? last : 0]];
      let t = (r.lo + r.hi) / 2;
      if (next) {
        // toward the next run, but no nearer than half of a full jog
        const below = next.hi < r.lo;
        const push = Math.max(0, (2 * corner - (below ? r.lo - next.hi : next.lo - r.hi)) / 2);
        t = below ? Math.min(r.lo + push, r.hi) : Math.max(r.hi - push, r.lo);
      } else if (other.kind !== cardItem) t = clamp(other.y, r.lo, r.hi);
      const e = { path: pi, at, card: i, t, y: t, lo: r.lo, hi: r.hi, far: l.items[p.items[low ? 1 : last - 1]].y };
      ends.push(e);
      return e;
    };
    const [a, b] = [end(0), end(last)];
    if (a && b && rs.length === 1) level.push([a, b, rs[0]]);
  });

  const sides = new Map<string, End[]>();
  for (const e of ends) {
    const k = `${e.card},${e.at === 0}`;
    sides.set(k, [...(sides.get(k) ?? []), e]);
  }
  // The two ends of a level path meet halfway while each side spreads; the
  // gap between them halves each round.
  for (let round = 0; round < 24; round++) {
    for (const es of sides.values()) spreadSide(l, es);
    for (const [a, b, r] of level) a.t = b.t = clamp((a.y + b.y) / 2, r.lo, r.hi);
  }
  for (const es of sides.values()) spreadSide(l, es);

  // With the ends fixed, the runs that meet a card sit at its end; the others
  // keep clear of every run already through their layers.
  const plans = l.paths.map((p, pi) => {
    const rooms = p.items.map((i, j) => room(l, i, j > 0));
    for (const e of ends) if (e.path === pi) rooms[e.at] = { lo: e.y, hi: e.y };
    return runs(rooms);
  });
  const taken: number[][] = l.layers.map(() => []);
  const ys: number[][] = l.paths.map((p) => new Array<number>(p.items.length).fill(0));
  const put = (pi: number, r: Run, y: number) => {
    for (let j = r.from; j <= r.to; j++) {
      ys[pi][j] = y;
      const it = l.items[l.paths[pi].items[j]];
      if (it.kind !== cardItem) taken[it.layer].push(y);
    }
  };
  plans.forEach((rs, pi) => {
    for (const r of rs) if (r.hi - r.lo <= eps) put(pi, r, (r.lo + r.hi) / 2);
  });
  plans.forEach((rs, pi) => {
    for (const r of rs) {
      if (r.hi - r.lo <= eps) continue;
      let [sum, n] = [0, 0];
      const near: number[] = [];
      for (let j = r.from; j <= r.to; j++) {
        const it = l.items[l.paths[pi].items[j]];
        if (it.kind === pointItem) [sum, n] = [sum + it.y, n + 1];
        near.push(...taken[it.layer]);
      }
      put(pi, r, free(n > 0 ? sum / n : l.items[l.paths[pi].items[r.from]].y, r, near));
    }
  });

  l.paths.forEach((p, pi) => {
    p.hops = [];
    for (let j = 1; j < p.items.length; j++) p.hops.push({ y1: ys[pi][j - 1], y2: ys[pi][j], track: -1 });
    for (const j of [0, p.items.length - 1]) {
      const it = l.items[p.items[j]];
      if (it.kind === portItem) it.y = ys[pi][j];
    }
  });
}

// free is the y in r nearest to want that keeps trackGap from every y in near,
// or want itself when r has no such room.
function free(want: number, r: Span, near: number[]): number {
  const ok = (y: number) => y >= r.lo && y <= r.hi && near.every((o) => Math.abs(y - o) >= trackGap - eps);
  let best = clamp(want, r.lo, r.hi);
  if (ok(best)) return best;
  let d = Infinity;
  for (const o of near) {
    for (const y of [o - trackGap, o + trackGap]) {
      if (ok(y) && Math.abs(y - want) < d) [best, d] = [y, Math.abs(y - want)];
    }
  }
  return best;
}

// spreadSide places the ends on one side of a card in the order of where they
// want to be, as near to it as they can (pool adjacent violators) and each
// within its own span: attachGap apart, closer down to minSpread where the
// spans need it. Where they still do not fit, the narrowest spans give way
// to the whole card one by one.
function spreadSide(l: Layout, es: End[]): void {
  const c = room(l, es[0].card, es[0].at > 0);
  es.sort((a, b) => compare(a.t, b.t) || compare(a.far, b.far) || a.path - b.path);
  const n = es.length;
  const spans = es.map((e) => ({ lo: e.lo, hi: e.hi }));
  // y = z + k·s with z rising; each end's span bounds its z, and since z
  // rises, every bound holds for the ends after it (lo) or before it (hi).
  const bounds = (s: number): [number[], number[]] | null => {
    const lo = spans.map((e, k) => e.lo - k * s);
    const hi = spans.map((e, k) => e.hi - k * s);
    for (let k = 1; k < n; k++) lo[k] = Math.max(lo[k], lo[k - 1]);
    for (let k = n - 2; k >= 0; k--) hi[k] = Math.min(hi[k], hi[k + 1]);
    return lo.every((v, k) => v <= hi[k] + eps) ? [lo, hi] : null;
  };
  const s0 = n > 1 ? Math.min(attachGap, (c.hi - c.lo) / (n - 1)) : 0;
  const fit = (): [number, [number[], number[]] | null] => {
    let [s, b] = [s0, bounds(s0)];
    for (let t = s0 - 1; !b && t >= minSpread; t--) [s, b] = [t, bounds(t)];
    return [s, b];
  };
  let [s, b] = fit();
  const narrow = spans.map((_, k) => k).sort((p, q) => compare(spans[p].hi - spans[p].lo, spans[q].hi - spans[q].lo) || p - q);
  for (const k of narrow) {
    if (b) break;
    spans[k] = c;
    [s, b] = fit();
  }
  const [lo, hi] = b!;
  type Block = { sum: number; n: number; start: number };
  const bs: Block[] = [];
  es.forEach((e, k) => {
    bs.push({ sum: e.t - k * s, n: 1, start: k });
    while (bs.length > 1) {
      const p = bs[bs.length - 2];
      const q = bs[bs.length - 1];
      if (p.sum / p.n <= q.sum / q.n) break;
      bs.pop();
      bs[bs.length - 1] = { sum: p.sum + q.sum, n: p.n + q.n, start: p.start };
    }
  });
  for (const blk of bs) {
    for (let k = blk.start; k < blk.start + blk.n; k++) es[k].y = clamp(blk.sum / blk.n, lo[k], hi[k]) + k * s;
  }
}

// Jog is the bend of one hop of a path in the gap between two layers: across
// from y1 at the lower layer to y2 at the higher.
type Jog = { path: number; hop: number; y1: number; y2: number };

// cost counts the crossings of two bends in one gap when a takes the track
// left of b, with a heavy charge where they would run closer than two tracks
// side by side, heavier the closer.
function cost(a: Jog, b: Jog): number {
  const between = (y: number, p: number, q: number) => y > Math.min(p, q) + eps && y < Math.max(p, q) - eps;
  let n = 0;
  if (between(a.y2, b.y1, b.y2)) n++;
  if (between(b.y1, a.y1, a.y2)) n++;
  const d = Math.abs(a.y2 - b.y1);
  if (d < trackGap) n += 10 + trackGap - d;
  return n;
}

// route gives every bend a track in its gap, then sets x layer by layer with
// each gap as wide as its tracks need and its tracks in the middle.
function route(l: Layout): void {
  const gaps = l.layers.length - 1;
  const jogs: Jog[][] = Array.from({ length: Math.max(gaps, 0) }, () => []);
  l.paths.forEach((p, pi) => {
    p.hops.forEach((h, j) => {
      if (Math.abs(h.y1 - h.y2) < eps) h.y2 = h.y1;
      else jogs[l.items[p.items[j]].layer].push({ path: pi, hop: j, y1: h.y1, y2: h.y2 });
    });
  });
  const used = jogs.map((js) => {
    const n = tracks(js);
    js.forEach((j, i) => (l.paths[j.path].hops[j.hop].track = n[i]));
    let u = 0;
    for (const t of n) u = Math.max(u, t + 1);
    return u;
  });

  l.at = [];
  l.track0 = new Array<number>(Math.max(gaps, 0)).fill(0);
  let x = 0;
  l.layers.forEach((ly, k) => {
    let w = 0;
    for (const i of ly) w = Math.max(w, l.items[i].w);
    l.at.push([x, x + w]);
    for (const i of ly) l.items[i].x = x + w / 2;
    x += w;
    if (k < gaps) {
      const span = Math.max(used[k] - 1, 0) * trackGap;
      const gap = Math.max(minGap, 2 * trackRoom + span);
      l.track0[k] = x + (gap - span) / 2;
      x += gap;
    }
  });
}

// tracks numbers the bends of one gap from left to right. Bends whose spans
// overlap get different tracks, in the order that crosses least; the others
// may share one.
function tracks(js: Jog[]): number[] {
  const n = js.length;
  const span = (j: Jog) => [Math.min(j.y1, j.y2) - 2 * corner, Math.max(j.y1, j.y2) + 2 * corner];
  // Every overlapping pair gets an order, the pairs whose order matters most
  // first; a pair whose cheaper order would close a cycle takes the other.
  type Pair = { a: number; b: number; gain: number }; // a left of b saves gain
  const pairs: Pair[] = [];
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const [alo, ahi] = span(js[a]);
      const [blo, bhi] = span(js[b]);
      if (ahi <= blo || bhi <= alo) continue;
      const d = cost(js[b], js[a]) - cost(js[a], js[b]);
      pairs.push(d < 0 ? { a: b, b: a, gain: -d } : { a, b, gain: d });
    }
  }
  pairs.sort((p, q) => q.gain - p.gain);
  const after: number[][] = Array.from({ length: n }, () => []); // after[a] holds the bends right of a
  const reaches = (u: number, w: number): boolean => {
    const seen = new Set([u]);
    const stack = [u];
    while (stack.length > 0) {
      const x = stack.pop()!;
      if (x === w) return true;
      for (const y of after[x]) {
        if (seen.has(y)) continue;
        seen.add(y);
        stack.push(y);
      }
    }
    return false;
  };
  for (const { a, b } of pairs) {
    if (reaches(b, a)) after[b].push(a);
    else after[a].push(b);
  }
  // Each bend takes the track after the longest chain of bends left of it.
  const t = new Array<number>(n).fill(-1);
  const track = (u: number): number => {
    if (t[u] < 0) {
      t[u] = 0;
      for (let w = 0; w < n; w++) if (after[w].includes(u)) t[u] = Math.max(t[u], track(w) + 1);
    }
    return t[u];
  };
  for (let u = 0; u < n; u++) track(u);
  return t;
}

// frame turns the layout into the picture: the routes as points, the
// boundary, the ports and their chips, in screen coordinates.
function frame(l: Layout): Frame {
  const bd = bounds(l);
  const f: Frame = { owner: l.owner, w: 0, h: 0, boundary: { x: 0, y: 0, w: 0, h: 0 }, cards: [], routes: [] };
  for (const p of l.paths) f.routes.push(trace(l, p, bd));
  for (const it of l.items) {
    if (it.kind === cardItem) f.cards.push({ node: l.nodes[it.card], at: { x: it.x - it.w / 2, y: it.y - it.h / 2, w: it.w, h: it.h } });
  }

  // Room around the picture: at the root for the flag badges above the top
  // cards, around a boundary for the stubs and chips on its port sides.
  let [lead, trail, side0, side1] = [margin, margin, margin, margin];
  if (!l.owner && l.tb) [lead, trail, side0, side1] = [pad + 14, pad, pad, pad];
  else if (!l.owner) [lead, trail, side0, side1] = [pad, pad, pad + 14, pad];
  else {
    if (l.in) lead = chipRoom(l, f, "entry");
    if (l.out) trail = chipRoom(l, f, "exit");
  }
  const turn = (p: Point): Point => {
    const q = { x: p.x - bd.x + lead, y: p.y - bd.y + side0 };
    return l.tb ? { x: q.y, y: q.x } : q;
  };
  const box = (r: Rect): Rect => {
    const a = turn({ x: r.x, y: r.y });
    return l.tb ? { x: a.x, y: a.y, w: r.h, h: r.w } : { x: a.x, y: a.y, w: r.w, h: r.h };
  };
  [f.w, f.h] = [bd.w + lead + trail, bd.h + side0 + side1];
  if (l.tb) [f.w, f.h] = [f.h, f.w];
  if (l.owner) f.boundary = box(bd);
  for (const c of f.cards) c.at = box(c.at);
  for (const r of f.routes) {
    r.pts = r.pts.map(turn);
    if (!r.port) continue;
    const at = turn(r.port.at);
    const cw = chipWidth(r.chip);
    r.port.at = at;
    if (!l.tb && r.port.side === "entry") r.port.chip = { x: at.x - stub - chipGap - cw, y: at.y - chipH / 2, w: cw, h: chipH };
    else if (!l.tb) r.port.chip = { x: at.x + stub + chipGap, y: at.y - chipH / 2, w: cw, h: chipH };
    else if (r.port.side === "entry") {
      r.port.chip = { x: clamp(at.x - cw / 2, margin, f.w - margin - cw), y: at.y - stub - chipGap - chipH, w: cw, h: chipH };
    } else {
      r.port.chip = { x: clamp(at.x - cw / 2, margin, f.w - margin - cw), y: at.y + stub + chipGap, w: cw, h: chipH };
    }
  }
  return f;
}

// bounds is the box the picture is drawn around, before it turns: the
// owner's boundary, or at the root the cards and routes alone. Entry ports sit
// on its leading side and exit ports on its trailing side.
function bounds(l: Layout): Rect {
  const last = l.layers.length - 1;
  let [x0, x1] = [l.at[0][0], l.at[last][1]];
  let [y0, y1] = [Infinity, -Infinity];
  for (const it of l.items) if (it.kind !== pointItem) [y0, y1] = [Math.min(y0, it.y - it.h / 2), Math.max(y1, it.y + it.h / 2)];
  for (const p of l.paths) for (const h of p.hops) [y0, y1] = [Math.min(y0, h.y1, h.y2), Math.max(y1, h.y1, h.y2)];
  if (!l.owner) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  [x0, x1, y0, y1] = [x0 - inner, x1 + inner, y0 - inner, y1 + inner];
  if (l.in) x0 = l.at[0][0]; // top to bottom, the entry layer is the header strip
  else if (l.tb) x0 -= headH;
  if (l.out) x1 = l.at[last][0];
  const room = headInset + l.head + 16;
  if (l.tb) {
    if (l.in) {
      // entry ports come in right of the header text
      let first = Infinity;
      for (const i of l.layers[0]) first = Math.min(first, l.items[i].y - l.items[i].h / 2);
      y0 = Math.min(y0, first - room);
    }
    y1 = Math.max(y1, y0 + room);
  } else {
    y0 -= headH;
    x1 = Math.max(x1, x0 + room);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// trace lays out a path's points hop by hop from its lower layer to its
// higher, then orders them from the link's from end to its to end.
function trace(l: Layout, p: Path, bd: Rect): Route {
  const r: Route = { ...p.link, pts: [], port: null };
  const pts: Point[] = [];
  const a0 = p.items[0];
  const y = p.hops[0].y1;
  if (l.items[a0].kind === portItem) {
    pts.push({ x: bd.x - stub, y }, { x: bd.x, y }, { x: l.at[0][1], y });
    r.port = port("entry", { x: bd.x, y });
  } else {
    pts.push({ x: side(l, a0, true, y), y });
  }
  p.hops.forEach((h, j) => {
    const a = p.items[j];
    const b = p.items[j + 1];
    if (h.track >= 0) {
      const x = l.track0[l.items[a].layer] + h.track * trackGap;
      pts.push({ x, y: h.y1 }, { x, y: h.y2 });
    }
    const end = bd.x + bd.w;
    if (j < p.hops.length - 1) {
      pts.push({ x: side(l, b, false, h.y2), y: h.y2 }, { x: side(l, b, true, h.y2), y: h.y2 });
    } else if (l.items[b].kind === portItem) {
      pts.push({ x: end, y: h.y2 }, { x: end + stub, y: h.y2 });
      r.port = port("exit", { x: end, y: h.y2 });
    } else {
      pts.push({ x: side(l, b, false, h.y2), y: h.y2 });
    }
  });
  r.pts = simplify(pts);
  if (p.rev) r.pts.reverse();
  return r;
}

function port(side: Port["side"], at: Point): Port {
  return { side, at, chip: { x: 0, y: 0, w: 0, h: 0 } };
}

// side is where a path at y enters an item along the layers, or leaves it
// when far. A queue's back cards stick out to the top right; top to bottom, a
// store's rims curve in from its box by up to 9.
function side(l: Layout, i: number, far: boolean, y: number): number {
  const it = l.items[i];
  const sign = far ? 1 : -1;
  let x = it.x + (sign * it.w) / 2;
  if (it.kind !== cardItem) return x;
  const kind = l.nodes[it.card].kind;
  if (kind === "queue" && far !== l.tb) x += sign * 8;
  if (kind === "store" && l.tb) x -= sign * 9 * (1 - Math.sqrt(Math.max(0, 1 - ((2 * (y - it.y)) / it.h) ** 2)));
  return x;
}

// chipRoom is the room beyond a side of the boundary for its stubs and chips.
function chipRoom(l: Layout, f: Frame, s: Port["side"]): number {
  if (l.tb) return stub + chipGap + chipH + margin;
  let w = 0;
  for (const r of f.routes) if (r.port && r.port.side === s) w = Math.max(w, chipWidth(r.chip));
  return stub + chipGap + w + margin;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(v, hi));
}

// simplify drops repeated points and the middle of three on one line.
function simplify(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const n = out.length;
    if (n > 0 && Math.abs(out[n - 1].x - p.x) < eps && Math.abs(out[n - 1].y - p.y) < eps) continue;
    if (n > 1) {
      const a = out[n - 2];
      const b = out[n - 1];
      if ((Math.abs(a.x - b.x) < eps && Math.abs(b.x - p.x) < eps) || (Math.abs(a.y - b.y) < eps && Math.abs(b.y - p.y) < eps)) {
        out[n - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

// pathData draws points as straight runs joined by small rounded corners.
export function pathData(pts: Point[]): string {
  const f = (v: number) => fixed(v, 1);
  let b = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  const toward = (from: Point, to: Point, d: number): Point => {
    const len = hypot(to.x - from.x, to.y - from.y);
    return { x: from.x + ((to.x - from.x) * d) / len, y: from.y + ((to.y - from.y) * d) / len };
  };
  for (let i = 1; i < pts.length - 1; i++) {
    const [p, c, n] = [pts[i - 1], pts[i], pts[i + 1]];
    const r = Math.min(corner, hypot(c.x - p.x, c.y - p.y) / 2, hypot(n.x - c.x, n.y - c.y) / 2);
    const a = toward(c, p, r);
    const z = toward(c, n, r);
    b += `L${f(a.x)} ${f(a.y)}Q${f(c.x)} ${f(c.y)} ${f(z.x)} ${f(z.y)}`;
  }
  const last = pts[pts.length - 1];
  return b + `L${f(last.x)} ${f(last.y)}`;
}
