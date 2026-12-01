import { readFileSync } from "node:fs";
import { esc, escText, escURL, fixed, trimSpace } from "./fmt.ts";
import { chipMax, chipWidth, fit, headH, headInset, textWidth, type Card, type Frame, type Link } from "./layout.ts";
import { levels, parents, resolve, severity, type Change, type Doc, type Edge, type Flag, type Level, type Node, type Status, type View } from "./model.ts";
import { layoutView, pathData } from "./route.ts";

const asset = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

type ViewInfo = {
  v: View;
  owner: Node | null; // null at the root
  index: number;
  path: string; // node ids from the root joined by "/"; "" is the root
  crumbs: string; // view titles from the root joined by " › "
  below: string[]; // view titles under the root
  here: Set<string>;
  links: Link[];
  placed: Placed[]; // the view's edges in model order
};

// Placed is an edge with its ends attached in its view: the id of a card, or
// of the node itself when it lies outside.
type Placed = { edge: Edge; from: string; to: string; link: Link };

class Rollup {
  n = 0;
  top: Level | null = null; // the most severe level, null while n is 0

  add(fs: Flag[]): void {
    for (const f of fs) this.count(1, f.level);
  }

  merge(o: Rollup): void {
    if (o.top) this.count(o.n, o.top);
  }

  count(n: number, top: Level): void {
    this.n += n;
    if (!this.top || severity(top) < severity(this.top)) this.top = top;
  }
}

type Anchor = { text: string; href: string };

class Site {
  views: ViewInfo[] = [];
  nodes = new Map<string, Node>();
  home = new Map<string, ViewInfo>();
  parent: Map<string, string>;
  changes = new Map<string, Change>();
  roll = new Map<string, Rollup>(); // per node: its flags, its edges' and its subtree's
  inside = new Map<View, Rollup>(); // per view: every flag in it and below it
  touches = new Map<string, Edge[]>(); // per node: every edge with it as an end, in model order

  constructor(d: Doc) {
    this.parent = parents(d.root);
    for (const c of d.changes) this.changes.set(c.id, c);
  }

  walk(v: View, owner: Node | null, path: string[], titles: string[]): void {
    titles = [...titles, v.title];
    const vi: ViewInfo = {
      v, owner, index: this.views.length, path: path.join("/"), crumbs: titles.join(" › "), below: titles.slice(1),
      here: new Set(), links: [], placed: [],
    };
    this.views.push(vi);
    for (const n of v.nodes) {
      this.nodes.set(n.id, n);
      this.home.set(n.id, vi);
      vi.here.add(n.id);
    }
    for (const e of v.edges) for (const id of [e.from, e.to]) this.touches.set(id, [...(this.touches.get(id) ?? []), e]);
    for (const n of v.nodes) if (n.view) this.walk(n.view, n, [...path, n.id], titles);
  }

  // resolveEdges attaches each edge end to a card of the view: the node itself,
  // or the card it lies inside. Any other end is outside and becomes a port.
  // Edges between the same two ends, either way round, share one link. An
  // edge's writes move toward its to end and its reads toward its from end.
  resolveEdges(vi: ViewInfo): void {
    const links = new Map<string, Link>();
    for (const e of vi.v.edges) {
      const from = resolve(e.from, vi.here, this.parent);
      const to = resolve(e.to, vi.here, this.parent);
      const [a, b] = [from || e.from, to || e.to];
      let lk = links.get(a + ">" + b) ?? links.get(b + ">" + a);
      if (!lk) {
        const outside = from === "" ? this.node(e.from) : to === "" ? this.node(e.to) : null;
        lk = { key: a + ">" + b, from, to, outside, chip: outside ? this.where(outside) : "", edges: [], fwd: false, back: false, dataFwd: false, dataBack: false };
        links.set(lk.key, lk);
      }
      const along = lk.key === a + ">" + b;
      lk.edges.push(e);
      lk[along ? "fwd" : "back"] = true;
      if (e.writes) lk[along ? "dataFwd" : "dataBack"] = true;
      if (e.reads) lk[along ? "dataBack" : "dataFwd"] = true;
      vi.placed.push({ edge: e, from: a, to: b, link: lk });
    }
    vi.links = [...links.values()];
  }

  node(id: string): Node {
    return this.nodes.get(id)!;
  }

  // where names a node with the views it sits in, dropping the outer ones while
  // it is wider than a chip: "Billing › billing-api › Intake".
  where(n: Node): string {
    const parts = [...this.home.get(n.id)!.below, n.name];
    let text = parts.join(" › ");
    for (let k = 1; k < parts.length && chipWidth(text) >= chipMax; k++) text = "… › " + parts.slice(k).join(" › ");
    return text;
  }

  // rollup counts, for each node, its flags, the flags of the edges drawn on
  // its card and every flag inside it. Children come after their parents in
  // views, so walking it backwards sees each subtree first.
  rollup(): void {
    for (const vi of this.views.slice().reverse()) {
      const all = new Rollup();
      for (const n of vi.v.nodes) {
        const r = new Rollup();
        r.add(n.flags);
        all.add(n.flags);
        if (n.view) {
          r.merge(this.inside.get(n.view)!);
          all.merge(this.inside.get(n.view)!);
        }
        for (const lk of vi.links) if (lk.from === n.id || lk.to === n.id) for (const e of lk.edges) r.add(e.flags);
        this.roll.set(n.id, r);
      }
      for (const e of vi.v.edges) all.add(e.flags);
      this.inside.set(vi.v, all);
    }
  }

  // actors are the ends a view's sequences start from: its people that call
  // out, then every other end that calls out and is never called, each in
  // order of first appearance.
  actors(vi: ViewInfo): string[] {
    const ends = [...new Set(vi.placed.flatMap((p) => [p.from, p.to]))];
    const [calls, called] = [new Set(vi.placed.map((p) => p.from)), new Set(vi.placed.map((p) => p.to))];
    const person = (id: string) => this.node(id).kind === "person";
    return [...ends.filter((id) => calls.has(id) && person(id)), ...ends.filter((id) => calls.has(id) && !called.has(id) && !person(id))];
  }

  // flow is what page.js draws a view's sequences from. ends holds the ends
  // its edges attach to as [id, name, kind, status], plus the path of the
  // node's own view when it lies outside; edges holds the edges in model
  // order as [from end, to end, label, writes, reads, status, link key];
  // actors holds the ends its sequences start from.
  flow(vi: ViewInfo): { ends: string[][]; edges: (number | string)[][]; actors: number[] } {
    const [at, ends] = [new Map<string, number>(), [] as string[][]];
    const end = (id: string) => {
      if (!at.has(id)) {
        const n = this.node(id);
        at.set(id, ends.length);
        ends.push(vi.here.has(id) ? [id, n.name, n.kind, n.status] : [id, n.name, n.kind, n.status, this.home.get(id)!.path]);
      }
      return at.get(id)!;
    };
    const edges = vi.placed.map(({ edge: e, from, to, link }) => [end(from), end(to), e.label, e.writes, e.reads, e.status, link.key]);
    return { ends, edges, actors: this.actors(vi).map(end) };
  }

  // actorItems links to each of a view's sequences by its actor: its
  // diagram, and the view with the maps filtered by it.
  actorItems(vi: ViewInfo): string[] {
    return this.actors(vi).map((id) => `<li><a href="${escURL(seqHref(vi.path, id))}">${escText(this.node(id).name)} ▸</a><a href="${escURL(onlyHref(vi.path, id))}">apply filter</a>${vi.here.has(id) ? "" : ` <span class="muted">outside</span>`}</li>`);
  }

  // viewPanel, nodePanel and edgePanel are the details page.js shows for a
  // view, a node and a link.
  viewPanel(vi: ViewInfo): string {
    const [v, flags] = [vi.v, this.inside.get(vi.v)!.n];
    const actors = this.actorItems(vi);
    return `<template id="t-v-${vi.index}"><h2>${escText(v.title)}</h2>${v.summary ? `<p>${escText(v.summary)}</p>` : ""}<p class="muted">${v.nodes.length} nodes · ${v.edges.length} edges${flags ? ` · ⚠ ${flags} flags here and inside` : ""}</p>${actors.length ? `<h3>Actors</h3><ul class="actors">${actors.join("")}</ul>` : ""}<p class="hint">Click a card or a line for details, and ▸ inside on a card to open it. A line with several edges lists them folded: click one to unfold it. A line that ends on the boundary leaves this view: click it to see where it goes. Click outside the boundary to go up a level, like Backspace and the breadcrumbs; Esc clears the selection first. Data, or D, points each line where its data goes and fades the lines that move none. An actor's sequence shows the calls it starts in order: click a message for its link, a participant to find it on the map. Sequence in the toolbar, like apply filter here, fades the cards and lines outside one actor's sequence at every level until you set it back to all. Ctrl or ⌘ with the wheel, a pinch, or + and − zoom, 0 returns to 100%, and a drag pans.</p></template>\n`;
  }

  nodePanel(vi: ViewInfo, n: Node): string {
    const go = [
      n.view ? `<a class="btn" href="${escURL(href(join(vi.path, n.id), ""))}">Open inside ▸</a>` : "",
      vi.placed.some((p) => p.from === n.id) ? `<a class="btn alt" href="${escURL(seqHref(vi.path, n.id))}">Sequence from here ▸</a>` : "",
    ].filter(Boolean).join(" ");
    const files = n.files.length ? `<h3>Files</h3><ul class="files">${n.files.map((f) => `<li><code>${escText(f)}</code></li>`).join("")}</ul>` : "";
    return `<template id="t-n-${n.id}"><p class="dt-meta"><span class="chip st-${n.status}">${n.status}</span> ${n.kind}${n.tech ? ` · ${escText(n.tech)}` : ""}</p>
<h2${n.status === "removed" ? ` class="struck"` : ""}>${escText(n.name)}</h2><p class="where">in ${escText(vi.crumbs)}</p>
${n.summary ? `<p class="sum">${escText(n.summary)}</p>` : ""}${go ? `<p>${go}</p>` : ""}
${details(n.detail)}${this.dataList(n)}${this.flagList(n.flags)}${changeRefs(n.changes)}
${files}</template>\n`;
  }

  // dataList is a node's Data section: what the edges it ends move, each
  // line linking to the node at the other end.
  dataList(n: Node): string {
    const rows = new Map<string, Set<string>>(["Writes", "Reads", "Written by", "Read by"].map((k) => [k, new Set()]));
    for (const e of this.touches.get(n.id) ?? []) {
      if (e.from === n.id) {
        if (e.writes) rows.get("Writes")!.add(`${escText(e.writes)} → ${this.anchor(e.to)}`);
        if (e.reads) rows.get("Reads")!.add(`${escText(e.reads)} ← ${this.anchor(e.to)}`);
      } else {
        if (e.writes) rows.get("Written by")!.add(`${this.anchor(e.from)}: ${escText(e.writes)}`);
        if (e.reads) rows.get("Read by")!.add(`${this.anchor(e.from)}: ${escText(e.reads)}`);
      }
    }
    const dl = [...rows].filter(([, r]) => r.size).map(([k, r]) => `<dt>${k}</dt>${[...r].map((t) => `<dd>${t}</dd>`).join("")}`);
    return dl.length ? `<h3>Data</h3><dl class="io">${dl.join("")}</dl>` : "";
  }

  // edgePanel splits a link into its edges, one block each in model order.
  // The blocks of a link with several edges are folded; &e=<n> unfolds one.
  edgePanel(vi: ViewInfo, lk: Link, li: number): string {
    const st = linkStatus(lk);
    const [a, b] = [lk.from ? this.node(lk.from) : lk.outside!, lk.to ? this.node(lk.to) : lk.outside!];
    const arrow = lk.back ? "⇄" : "→"; // the first edge runs from → to
    const n = lk.edges.length;
    const blocks = lk.edges.map((e) => {
      const io = (e.writes ? `<dt>writes</dt><dd>${escText(e.writes)}</dd>` : "") + (e.reads ? `<dt>reads</dt><dd>${escText(e.reads)}</dd>` : "");
      const r = new Rollup();
      r.add(e.flags);
      const head = `<h3${e.status === "removed" ? ` class="struck"` : ""}>${escText(e.label)}</h3><span class="ends"><span class="chip st-${e.status}">${e.status}</span> ${this.anchor(e.from)} → ${this.anchor(e.to)}${r.top ? ` <span class="lv fl-${r.top}">⚠ ${r.n}</span>` : ""}</span>`;
      const body = `${io ? `<dl class="io">${io}</dl>` : ""}${details(e.detail)}${this.flagList(e.flags, "h4")}${changeRefs(e.changes, "h4")}`;
      return n > 1 && body ? `<details class="member"><summary>${head}</summary>${body}</details>` : `<div class="member">${head}${body}</div>`;
    });
    return `<template id="t-e-${vi.index}-${li}"><p class="dt-meta"><span class="chip st-${st}">${st}</span> ${n === 1 ? "edge" : `link · ${n} edges`}</p>
<h2>${escText(a.name)} ${arrow} ${escText(b.name)}</h2><p class="where">in ${escText(vi.crumbs)}</p>
${blocks.join("\n")}</template>\n`;
  }

  // anchor links to a node in its own view.
  anchor(id: string): string {
    return `<a href="${escURL(href(this.home.get(id)!.path, id))}">${escText(this.node(id).name)}</a>`;
  }

  flagList(fs: Flag[], h = "h3"): string {
    if (fs.length === 0) return "";
    const items = fs.map((f) => {
      const refs = f.changes.length ? `<p class="refs">${f.changes.map((id) => cid(this.changes.get(id)!) + " ").join("")}</p>` : "";
      return `<li><span class="lv fl-${f.level}">⚠ ${f.level}</span> <b>${escText(f.title)}</b>${details(f.detail)}${refs}</li>`;
    });
    return `<${h}>Flags</${h}><ul class="flags">${items.join("")}</ul>`;
  }

  svg(vi: ViewInfo): string {
    const badge = vi.v.nodes.map((n) => badgeWidth(this.roll.get(n.id)!));
    const f = layoutView(vi.owner, vi.v.nodes, badge, vi.links, headWidth(vi.owner, this.roll));
    const [w, h] = [fixed(f.w, 0), fixed(f.h, 0)];
    let b = `<svg class="view" data-path="${esc(vi.path)}" data-title="${esc(vi.v.title)}" data-t="t-v-${vi.index}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(vi.v.title)}">`;
    if (f.owner) b += this.boundary(vi, f);
    f.routes.forEach((r, ei) => {
      const st = linkStatus(r);
      const dir = (r.fwd ? " cf" : "") + (r.back ? " cb" : "") + (r.dataFwd ? " df" : "") + (r.dataBack ? " db" : "");
      const tip = r.edges.map((e) => this.node(e.from).name + " → " + this.node(e.to).name + ": " + e.label).join("\n");
      const d = pathData(r.pts);
      b += `<a class="edge st-${st}${dir}" href="${esc(href(vi.path, r.key))}" data-sel="${esc(r.key)}" data-ends="${r.from} ${r.to}" data-t="t-e-${vi.index}-${ei}"><title>${esc(tip)}</title><path class="hit" d="${d}"/><path class="line" d="${d}"/>`;
      if (r.port) b += `<circle class="port" cx="${fixed(r.port.at.x, 1)}" cy="${fixed(r.port.at.y, 1)}" r="4"/>`;
      b += `</a>`;
    });
    for (const c of f.cards) b += this.card(vi, c);
    f.routes.forEach((r, ei) => {
      if (!r.port) return;
      const [o, c] = [r.outside!, r.port.chip];
      b += `<a class="xchip" href="${esc(href(this.home.get(o.id)!.path, o.id))}" data-sel="${esc(r.key)}" data-t="t-e-${vi.index}-${ei}"><title>Go to ${esc(o.name)}</title><rect x="${fixed(c.x, 1)}" y="${fixed(c.y, 1)}" width="${fixed(c.w, 1)}" height="${fixed(c.h, 1)}" rx="12"/><text x="${fixed(c.x + c.w / 2, 1)}" y="${fixed(c.y + c.h / 2 + 4, 1)}">${esc(fit(r.chip, c.w - 16, 12, false))}</text></a>`;
    });
    return b + `</svg>`;
  }

  // boundary draws the owner expanded: its outline, and a header strip that
  // selects the owner.
  boundary(vi: ViewInfo, f: Frame): string {
    const [n, r] = [f.owner!, f.boundary];
    const g = (v: number) => fixed(v, 1);
    let b = `<g class="boundary k-${n.kind} st-${n.status}"><rect class="bd" x="${g(r.x)}" y="${g(r.y)}" width="${g(r.w)}" height="${g(r.h)}" rx="14"/>`;
    b += `<a class="hdr" href="${esc(href(vi.path, n.id))}" data-sel="${n.id}" data-t="t-n-${n.id}"><title>${esc(n.name)}</title>`;
    b += `<path class="hbg" d="M${g(r.x)} ${g(r.y + headH)}V${g(r.y + 14)}A14 14 0 0 1 ${g(r.x + 14)} ${g(r.y)}H${g(r.x + r.w - 14)}A14 14 0 0 1 ${g(r.x + r.w)} ${g(r.y + 14)}V${g(r.y + headH)}Z"/>`;
    b += `<rect class="stripe" x="${g(r.x + 8)}" y="${g(r.y + 10)}" width="6" height="${g(headH - 20)}"/>`;
    let x = r.x + headInset;
    const y = r.y + headH / 2 + 5;
    b += `<text class="hn" x="${g(x)}" y="${g(y)}">${esc(n.name)}</text>`;
    x += textWidth(n.name, 15, true) + 12;
    b += `<text class="tc" x="${g(x)}" y="${g(y)}">${esc(subtitle(n))}</text>`;
    x += textWidth(subtitle(n), 12, false) + 12;
    const cw = textWidth(n.status, 12, true) + 14;
    b += `<g class="chip"><rect x="${g(x)}" y="${g(y - 14)}" width="${g(cw)}" height="19" rx="9.5"/><text x="${g(x + cw / 2)}" y="${g(y)}">${n.status}</text></g>`;
    x += cw + 10;
    const ro = this.roll.get(n.id)!;
    if (ro.n > 0) {
      const label = `⚠ ${ro.n}`;
      const w = textWidth(label, 12, true) + 14;
      b += `<g class="badge fl-${ro.top}"><rect x="${g(x)}" y="${g(y - 14.5)}" width="${g(w)}" height="20" rx="10"/><text x="${g(x + w / 2)}" y="${g(y)}">${label}</text></g>`;
    }
    return b + `</a></g>`;
  }

  card(vi: ViewInfo, c: Card): string {
    const n = c.node;
    let tip = n.name;
    if (n.summary !== "") tip += "\n" + n.summary;
    if (n.view) tip += "\nClick ▸ inside to open " + n.view.title;
    const [g, i] = [(v: number) => fixed(v, 1), (v: number) => fixed(v, 0)];
    let b = `<g transform="translate(${g(c.at.x)} ${g(c.at.y)})"><a class="node k-${n.kind} st-${n.status}" href="${esc(href(vi.path, n.id))}" data-sel="${n.id}" data-t="t-n-${n.id}"><title>${esc(tip)}</title>`;

    let [top, clip] = [0, "clip-card"];
    if (n.kind === "store") {
      [top, clip] = [7, "clip-store"];
      b += `<path class="card" d="${storePath}"/>`;
    } else {
      if (n.kind === "queue") {
        b += `<rect class="card back" x="8" y="-8" width="210" height="88" rx="10"/><rect class="card back" x="4" y="-4" width="210" height="88" rx="10"/>`;
      }
      b += `<rect class="card" width="210" height="88" rx="10"/>`;
    }
    b += `<rect class="stripe" width="6" height="88" clip-path="url(#${clip})"/>`;
    if (n.kind === "store") b += `<path class="rim" d="M0 9A105 9 0 0 0 210 9"/>`;
    let left = 18;
    if (n.kind === "person") {
      b += `<g class="avatar"><circle cx="34" cy="38" r="16"/><circle class="face" cx="34" cy="33" r="5"/><path class="face" d="M25 47a9 7 0 0 1 18 0z"/></g>`;
      left = 60;
    }
    const nameCls = n.status === "removed" ? "nm struck" : "nm";
    b += `<text class="${nameCls}" x="${i(left)}" y="${i(28 + top)}">${esc(fit(n.name, 200 - left, 14, true))}</text>`;
    b += `<text class="tc" x="${i(left)}" y="${i(46 + top)}">${esc(fit(subtitle(n), 200 - left, 12, false))}</text>`;
    const cw = textWidth(n.status, 12, true) + 14;
    b += `<g class="chip"><rect x="18" y="${i(58 + top / 2)}" width="${g(cw)}" height="19" rx="9.5"/><text x="${g(18 + cw / 2)}" y="${i(72 + top / 2)}">${n.status}</text></g>`;
    const r = this.roll.get(n.id)!;
    if (r.n > 0) {
      const label = `⚠ ${r.n}`;
      const w = badgeWidth(r);
      b += `<g class="badge fl-${r.top}"><rect x="${g(202 - w)}" y="-10" width="${g(w)}" height="20" rx="10"/><text x="${g(202 - w / 2)}" y="4.5">${label}</text></g>`;
    }
    if (n.view) {
      const label = `▸ ${n.view.nodes.length} inside`;
      const w = textWidth(label, 12, true) + 16;
      b += `<g class="inside"><rect x="${g(200 - w)}" y="${i(57 + top / 2)}" width="${g(w)}" height="21" rx="10.5"/><text x="${g(200 - w / 2)}" y="${i(72 + top / 2)}">${label}</text></g>`;
    }
    return b + `</a></g>`;
  }
}

export function render(d: Doc): string {
  const s = new Site(d);
  s.walk(d.root, null, [], []);
  for (const vi of s.views) s.resolveEdges(vi);
  s.rollup();

  const count = { added: 0, changed: 0, removed: 0, unchanged: 0 };
  const cites = new Map<string, Anchor[]>();
  const attention = new Map<Level, string[]>();
  // note files an element under each change it or its flags cite, and its
  // flags under their levels.
  const note = (changes: string[], flags: Flag[], where: string, a: Anchor) => {
    for (const id of [...changes, ...flags.flatMap((f) => f.changes)]) {
      const by = cites.get(id) ?? [];
      if (!by.some((b) => b.text === a.text && b.href === a.href)) cites.set(id, [...by, a]);
    }
    for (const f of flags) {
      const item = `<li><a href="${escURL(a.href)}"><b>${escText(f.title)}</b><span>${escText(where + " › " + a.text)}</span></a></li>`;
      attention.set(f.level, [...(attention.get(f.level) ?? []), item]);
    }
  };
  let [svgs, views, nodes, edges, seqLists, sequences] = ["", "", "", "", "", 0];
  const flows: Record<string, ReturnType<Site["flow"]>> = {};
  for (const vi of s.views) {
    for (const n of vi.v.nodes) {
      count[n.status]++;
      note(n.changes, n.flags, vi.crumbs, { text: n.name, href: href(vi.path, n.id) });
      nodes += s.nodePanel(vi, n);
    }
    vi.links.forEach((lk, li) => {
      lk.edges.forEach((e, i) => note(e.changes, e.flags, vi.crumbs, { text: s.node(e.from).name + " → " + s.node(e.to).name, href: href(vi.path, lk.key) + (lk.edges.length > 1 ? "&e=" + i : "") }));
      edges += s.edgePanel(vi, lk, li);
    });
    svgs += s.svg(vi);
    views += s.viewPanel(vi);
    if (vi.placed.length) flows[vi.path] = s.flow(vi);
    const items = s.actorItems(vi);
    if (items.length) {
      sequences += items.length;
      seqLists += `\n<h3><a href="${escURL(href(vi.path, ""))}">${escText(vi.crumbs)}</a></h3>\n<ul class="actors">${items.join("")}</ul>`;
    }
  }
  let [flagged, levelLists] = [0, ""];
  for (const lv of levels) {
    const items = attention.get(lv);
    if (!items) continue;
    flagged += items.length;
    levelLists += `\n<h3><span class="lv fl-${lv}">⚠ ${lv}</span> <span class="n">${items.length}</span></h3>\n<ul class="att">${items.join("")}</ul>`;
  }
  const changes = d.changes.map((c) => {
    const by = cites.get(c.id) ?? [];
    const links = by.length ? `<div class="cites">${by.map((a) => `<a href="${escURL(a.href)}">${escText(a.text)}</a>`).join("")}</div>` : "";
    return `<li data-id="${c.id}">${cid(c)} <span class="subj">${escText(c.subject)}</span> <span class="pm"><span class="ins">+${c.insertions}</span> <span class="del">−${c.deletions}</span></span>${links}</li>`;
  });
  const source = d.source ? `<a href="${escURL(d.source.url)}" target="_blank" rel="noopener">${escText(d.source.label)}</a> · ` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escText(d.title)}</title>
<style>${asset("page.css")}</style>
</head>
<body>
<header>
<h1>${escText(d.title)}</h1>
${d.summary ? `<p class="summary">${escText(d.summary)}</p>` : ""}
<p class="meta">${source}${d.changes.length} changes · nodes <span class="c st-added">${count.added} added</span> <span class="c st-changed">${count.changed} changed</span> <span class="c st-removed">${count.removed} removed</span>${flagged ? ` · <span class="c">⚠ ${flagged} flags</span>` : ""}</p>
<p class="legend"><span class="sw st-added"></span>added <span class="sw st-changed"></span>changed <span class="sw st-removed"></span>removed <span class="sw st-unchanged"></span>unchanged <i>·</i> <span class="lv fl-irreversible">⚠</span>irreversible <span class="lv fl-risk">⚠</span>risk <span class="lv fl-decision">⚠</span>decision <span class="lv fl-question">⚠</span>question <i>·</i> <span class="dash"></span>external or system <i>·</i> ▸&nbsp;inside: click to open <i>·</i> <span class="pt"></span>edge&nbsp;to&nbsp;outside&nbsp;this&nbsp;view <i>·</i> click&nbsp;outside&nbsp;the&nbsp;boundary to&nbsp;go&nbsp;up <i>·</i> Data&nbsp;or&nbsp;D: arrows&nbsp;follow&nbsp;the&nbsp;data <i>·</i> every&nbsp;actor's&nbsp;sequence in&nbsp;the&nbsp;Sequences&nbsp;tab <i>·</i> Sequence: fade&nbsp;what&nbsp;lies outside&nbsp;one <i>·</i> Ctrl&nbsp;or&nbsp;⌘&nbsp;+&nbsp;wheel to&nbsp;zoom</p>
</header>
<nav id="crumbs" aria-label="Breadcrumbs"><span id="trail"></span><span id="zbar" role="group" aria-label="Filter, data and zoom"><span id="flt"><button id="only" title="Filter by sequence: fade the cards and lines outside one actor's sequence, at every level" aria-haspopup="listbox" aria-expanded="false">Sequence: all</button><div id="pick" hidden><input id="find" type="search" role="combobox" aria-expanded="true" aria-controls="opts" aria-autocomplete="list" aria-label="Search sequences" placeholder="Search sequences" autocomplete="off"><ul id="opts" role="listbox" aria-label="Sequences"></ul></div></span><button id="data" title="Data flow (D): point each line where its data goes" aria-pressed="false">Data</button><button id="zoom-out" title="Zoom out (−)" aria-label="Zoom out">−</button><button id="zoom-pct" title="Back to 100% (0)">100%</button><button id="zoom-in" title="Zoom in (+)" aria-label="Zoom in">+</button><button id="fit">Fit</button></span></nav>
<main>
<div id="canvas">${svgs}</div>
<aside id="panel">
<div id="tabs" role="tablist"><button data-tab="view" class="on">View</button><button data-tab="sequences">Sequences <span class="n">${sequences}</span></button><button data-tab="attention">Attention <span class="n">${flagged}</span></button><button data-tab="changes">Changes <span class="n">${d.changes.length}</span></button></div>
<section id="tab-view" class="tab on"></section>
<section id="tab-sequences" class="tab">${seqLists ? `\n<p class="muted">Every sequence on this page, by view. Each starts from one actor and follows the calls it sets off.</p>${seqLists}` : `\n<p class="muted">No sequences: no view has edges.</p>`}
</section>
<section id="tab-attention" class="tab">${levelLists || `\n<p class="muted">No flags in this model.</p>`}
</section>
<section id="tab-changes" class="tab">
<input id="filter" type="search" placeholder="Filter by id, subject or element" aria-label="Filter changes">
<ul class="chg">${changes.join("")}</ul>
</section>
<section id="detail"><a id="close" href="#/">× Close</a><div id="body"></div></section>
</aside>
</main>
<svg class="defs" width="0" height="0" aria-hidden="true"><defs>
<marker id="a-added" viewBox="0 0 10 10" refX="9.5" refY="5" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>
<marker id="a-changed" viewBox="0 0 10 10" refX="9.5" refY="5" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>
<marker id="a-removed" viewBox="0 0 10 10" refX="9.5" refY="5" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>
<marker id="a-unchanged" viewBox="0 0 10 10" refX="9.5" refY="5" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>
<marker id="a-sel" viewBox="0 0 10 10" refX="9.5" refY="5" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>
<clipPath id="clip-card"><rect width="210" height="88" rx="10"/></clipPath>
<clipPath id="clip-store"><path d="${storePath}"/></clipPath>
</defs></svg>
${views}${nodes}${edges}
<script type="application/json" id="flows">${JSON.stringify(flows).replace(/</g, "\\u003c")}</script>
<script>${asset("page.js")}</script>
</body>
</html>\n`;
}

// cid is a change id that links to the change when it has a URL.
function cid(c: Change): string {
  return c.url
    ? `<a class="cid" href="${escURL(c.url)}" target="_blank" rel="noopener" title="${escText(c.subject)}">${c.id}</a>`
    : `<span class="cid" title="${escText(c.subject)}">${c.id}</span>`;
}

function changeRefs(ids: string[], h = "h3"): string {
  return ids.length ? `<${h}>Changes</${h}><ul class="changes" data-ids="${ids.join(" ")}"></ul>` : "";
}

function details(md: string): string {
  return md ? `<div class="md">${markdown(md)}</div>` : "";
}

function href(path: string, sel: string): string {
  return sel === "" ? "#/" + path : "#/" + path + "?sel=" + sel;
}

function seqHref(path: string, id: string): string {
  return "#/" + path + "?seq=" + id;
}

function onlyHref(path: string, id: string): string {
  return "#/" + path + "?only=" + id;
}

// linkStatus is the status a link's edges share, changed when they differ.
function linkStatus(lk: Link): Status {
  return lk.edges.every((e) => e.status === lk.edges[0].status) ? lk.edges[0].status : "changed";
}

function join(path: string, id: string): string {
  return path === "" ? id : path + "/" + id;
}

// headWidth is the width of a boundary's header text: name, kind and tech,
// status and flag badge.
function headWidth(n: Node | null, roll: Map<string, Rollup>): number {
  if (!n) return 0;
  let w = textWidth(n.name, 15, true) + 12 + textWidth(subtitle(n), 12, false) + 12 + textWidth(n.status, 12, true) + 14;
  const r = roll.get(n.id)!;
  if (r.n > 0) w += 10 + textWidth(`⚠ ${r.n}`, 12, true) + 14;
  return w;
}

// badgeWidth is the width of a card's flag badge, 0 when it has none.
function badgeWidth(r: Rollup): number {
  return r.n > 0 ? textWidth(`⚠ ${r.n}`, 12, true) + 14 : 0;
}

function subtitle(n: Node): string {
  return n.tech !== "" ? n.kind + " · " + n.tech : n.kind;
}

const storePath = "M0 9A105 9 0 0 1 210 9V79A105 9 0 0 1 0 79Z";

// markdown renders markdown-lite: paragraphs, "- " bullets, `code` and **bold**.
function markdown(md: string): string {
  let b = "";
  for (const block of trimSpace(md).split(/\n[ \t]*\n/)) {
    let para: string[] = [];
    let list = false;
    const flush = () => {
      if (para.length > 0) {
        b += "<p>" + inline(para.join(" ")) + "</p>";
        para = [];
      }
    };
    for (let line of block.split("\n")) {
      line = trimSpace(line);
      if (line.startsWith("- ")) {
        flush();
        if (!list) {
          b += "<ul>";
          list = true;
        }
        b += "<li>" + inline(line.slice(2)) + "</li>";
        continue;
      }
      if (list) {
        b += "</ul>";
        list = false;
      }
      if (line !== "") para.push(line);
    }
    flush();
    if (list) b += "</ul>";
  }
  return b;
}

function inline(s: string): string {
  let b = "";
  const code = s.split("`");
  code.forEach((part, i) => {
    if (i % 2 === 1 && i < code.length - 1) {
      b += "<code>" + esc(part) + "</code>";
      return;
    }
    if (i % 2 === 1) b += "`";
    const bold = part.split("**");
    bold.forEach((t, j) => {
      if (j % 2 === 1 && j < bold.length - 1) b += "<b>" + esc(t) + "</b>";
      else if (j % 2 === 1) b += "**" + esc(t);
      else b += esc(t);
    });
  });
  return b;
}
