(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const views = new Map($$('svg.view').map(v => [v.dataset.path, v]));
  // view path → { ends, edges, actors } for its sequences; see flow in render.ts.
  const flows = JSON.parse($('#flows').textContent);
  const canvas = $('#canvas'), panel = $('#panel'), trail = $('#trail');
  const flt = $('#flt');
  const bar = { only: $('#only'), pick: $('#pick'), find: $('#find'), opts: $('#opts'), data: $('#data'), minus: $('#zoom-out'), pct: $('#zoom-pct'), plus: $('#zoom-in'), fit: $('#fit') };
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  // place → { z, left, top }: the zoom the SVG is drawn at and the canvas
  // scroll, saved when it is left. A place is a view path, plus ?seq=<end>
  // for one of its sequences. z is the shown SVG's zoom.
  const places = new Map();
  const seqs = new Map(); // place → the sequence's SVG, drawn on first show
  const STEP = 1.25, MAX = 3;
  // The canvas shows the map of the view at path or, when seq names one of
  // its ends, the sequence from that end. only names the actor of a sequence
  // that filters every map: what lies outside the sequence fades. The filter
  // stays through every view until the selector clears it.
  let view = null, path = '', seq = '', only = '', tab = 'view', z = 1, data = false;
  // What the view has selected: nothing, a node (a card or the boundary's
  // owner), or a link, whose outside end then shows as a chip.
  let sel = { kind: 'none' };

  // The fragment of a place: the view at p, a sequence, a filter and a
  // selection. e picks one edge of a selected link with several, by its place
  // among them.
  const href = (p, { sel: s = '', e = '', seq: q = '', only: o = '' } = {}) => {
    const a = [q && 'seq=' + q, o && 'only=' + o, s && 'sel=' + s, s && e !== '' && 'e=' + e].filter(Boolean);
    return '#/' + p + (a.length ? '?' + a.join('&') : '');
  };
  // Every move within the page keeps the filter unless the target names one.
  const stay = h => {
    const t = parse(h);
    return only && !t.only ? href(t.p, { ...t, only }) : h;
  };
  const go = h => {
    h = stay(h);
    if (location.hash !== h) location.hash = h;
  };
  const segs = p => p ? p.split('/') : [];
  const place = () => path + (seq ? '?seq=' + seq : '');

  // For each end, its name and the ids of the cards it lies inside, outermost
  // first; every end that starts an edge somewhere; and every actor of the
  // page once, in page order.
  const names = new Map(), within = new Map(), starters = new Set();
  for (const p in flows) {
    flows[p].ends.forEach(e => {
      names.set(e[0], e[1]);
      within.set(e[0], segs(e[4] ?? p));
    });
    flows[p].edges.forEach(e => starters.add(flows[p].ends[e[0]][0]));
  }
  const actorsOf = p => flows[p] ? flows[p].actors.map(i => flows[p].ends[i][0]) : [];
  const actors = [...new Set(Object.keys(flows).flatMap(actorsOf))];

  // Up a level, with the card of the view just left selected.
  function up() {
    const s = segs(path), last = s.pop();
    go(href(s.join('/'), { sel: last }));
  }

  // From a sequence back to the map, with the actor selected when it is a
  // card of the view.
  const mapHref = () => href(path, { sel: flows[path].ends[caller(path, seq)].length > 4 ? '' : seq });

  function parse(h = location.hash) {
    h = h.slice(1);
    try { h = decodeURIComponent(h); } catch { h = ''; }
    const [p, q = ''] = h.split('?');
    const arg = k => (q.split('&').find(a => a.startsWith(k + '=')) ?? '').slice(k.length + 1);
    return { p: p.replace(/^\/+|\/+$/g, ''), sel: arg('sel'), seq: arg('seq'), only: arg('only'), e: arg('e') };
  }

  // The index of the end id in the flow of the view at p when it starts an
  // edge there, otherwise -1.
  function caller(p, id) {
    const f = flows[p], i = f ? f.ends.findIndex(e => e[0] === id) : -1;
    return i >= 0 && f.edges.some(e => e[0] === i) ? i : -1;
  }

  function fill(el, id) {
    el.replaceChildren($('#' + id).content.cloneNode(true));
  }

  // A panel's change list holds only ids; each line is copied from the
  // Changes tab without its "cited by" links.
  const lines = new Map($$('.chg > li').map(li => [li.dataset.id, li]));
  function fillChanges(el) {
    $$('ul.changes', el).forEach(ul => ul.replaceChildren(...ul.dataset.ids.split(' ').map(id => {
      const li = document.createElement('li');
      li.append(...[...lines.get(id).childNodes].filter(n => !n.matches?.('.cites')).map(n => n.cloneNode(true)));
      return li;
    })));
  }

  // Each ancestor in the trail selects the card that leads back here. A
  // sequence follows its view, which then leads back to the map.
  function renderCrumbs() {
    const s = segs(path);
    trail.replaceChildren();
    const crumb = (text, link) => {
      if (trail.childNodes.length) trail.append(Object.assign(document.createElement('span'), { className: 'sep', textContent: '›' }));
      trail.append(Object.assign(document.createElement(link ? 'a' : 'span'), link ? { textContent: text, href: link } : { textContent: text }));
    };
    for (let i = 0; i <= s.length; i++) {
      const p = s.slice(0, i).join('/');
      crumb(views.get(p).dataset.title, i < s.length ? href(p, { sel: s[i] }) : seq ? mapHref() : '');
    }
    if (seq) crumb(flows[path].ends[caller(path, seq)][1] + ' sequence', '');
  }

  // The zoom that shows the whole view, at most 100%. A canvas capped by
  // max-height grows with its view, so there only the width has to fit.
  function fitZoom() {
    const w = +view.getAttribute('width'), h = +view.getAttribute('height');
    const room = getComputedStyle(canvas).maxHeight === 'none' ? canvas.clientHeight : Infinity;
    return Math.min(1, canvas.clientWidth / w, room / h);
  }
  const lowest = () => Math.min(fitZoom(), 0.25);

  // The one writer of zoom and scroll. The SVG is resized, not transformed,
  // so its text stays crisp.
  function apply(p) {
    z = p.z;
    view.style.width = +view.getAttribute('width') * z + 'px';
    view.style.height = +view.getAttribute('height') * z + 'px';
    canvas.scrollTo(p.left, p.top);
    controls();
  }

  function controls() {
    bar.pct.textContent = Math.round(z * 100) + '%';
    bar.minus.disabled = z <= lowest() + 1e-4;
    bar.plus.disabled = z >= MAX - 1e-4;
    bar.fit.title = `Fit to screen (${Math.round(fitZoom() * 100)}%)`;
  }

  // Zooms around a point on screen, the canvas centre by default, keeping
  // the point under it in place.
  function zoomAt(next, x, y) {
    next = Math.round(Math.min(MAX, Math.max(lowest(), next)) * 1e4) / 1e4;
    const c = canvas.getBoundingClientRect(), r = view.getBoundingClientRect();
    x ??= c.left + canvas.clientLeft + canvas.clientWidth / 2;
    y ??= c.top + canvas.clientTop + canvas.clientHeight / 2;
    const ux = (x - r.left) / z, uy = (y - r.top) / z;
    apply({ z: next, left: canvas.scrollLeft, top: canvas.scrollTop });
    const n = view.getBoundingClientRect();
    canvas.scrollBy(n.left + ux * next - x, n.top + uy * next - y);
  }

  // One step is ×1.25 and stops at 100% on the way past it.
  function step(dir) {
    const next = z * STEP ** dir;
    zoomAt((z - 1) * (next - 1) < 0 ? 1 : next);
  }

  function reveal(el) {
    const c = canvas.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (r.left < c.left || r.right > c.right) canvas.scrollLeft += r.left + r.width / 2 - c.left - c.width / 2;
    if (r.top < c.top || r.bottom > c.bottom) canvas.scrollTop += r.top + r.height / 2 - c.top - c.height / 2;
  }
  const showing = el => {
    const c = canvas.getBoundingClientRect(), r = el.getBoundingClientRect();
    return r.bottom > c.top && r.top < c.bottom;
  };

  // The one writer of Data mode, where arrowheads point where data goes
  // instead of where calls go, and lines that move no data fade.
  function setData(on) {
    data = on;
    canvas.classList.toggle('data', on);
    bar.data.setAttribute('aria-pressed', on);
  }

  function showTab(t) {
    tab = t;
    $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    $$('.tab').forEach(s => s.classList.toggle('on', s.id === 'tab-' + t));
  }

  function enter(p, q, o) {
    if (view) {
      places.set(place(), { z, left: canvas.scrollLeft, top: canvas.scrollTop });
      view.classList.remove('on');
    }
    path = p;
    seq = q;
    only = o;
    if (q && !seqs.has(place())) seqs.set(place(), canvas.appendChild(draw(p, caller(p, q))));
    view = q ? seqs.get(place()) : views.get(p);
    view.classList.add('on');
    canvas.classList.toggle('deep', p !== '' || q !== '');
    bar.data.disabled = q !== '';
    const keep = o && used(p, o);
    $$('.node, .edge', views.get(p)).forEach(e => e.classList.toggle('dim', !!keep && !keep.has(e.dataset.sel)));
    shut();
    bar.only.textContent = 'Sequence: ' + (o ? names.get(o) : 'all');
    bar.only.classList.toggle('on', o !== '');
    bar.only.disabled = q !== '' || !actors.length;
    renderCrumbs();
    fill($('#tab-view'), views.get(p).dataset.t);
    $$('.actors a').forEach(a => {
      const t = parse(a.getAttribute('href'));
      a.classList.toggle('cur', t.only ? t.only === o : q !== '' && t.p === p && t.seq === q);
    });
    // A map not seen yet opens fitted when that keeps it at 70% or more; a
    // sequence opens at 100% for its text.
    const f = fitZoom();
    apply(places.get(place()) ?? { z: f >= 0.7 && !q ? f : 1, left: 0, top: 0 });
  }

  // The selector's list: all, then every actor whose name or card matches the
  // search, those of this view first. Each actor shows the card it lies in.
  function list() {
    const find = bar.find.value.trim().toLowerCase(), here = new Set(actorsOf(path));
    const item = (props, ...kids) => {
      const li = Object.assign(document.createElement('li'), props);
      li.append(...kids);
      return li;
    };
    const head = text => item({ className: 'grp', role: 'presentation' }, text);
    const card = id => within.get(id).length ? views.get(within.get(id).join('/')).dataset.title : '';
    const row = (id, name, note) => {
      const li = item({ role: 'option', ariaSelected: String(id === only) }, name, Object.assign(document.createElement('span'), { className: 'muted', textContent: note }));
      li.dataset.id = id;
      return li;
    };
    const group = (title, ids) => ids.length ? [head(title), ...ids.map(id => row(id, names.get(id), card(id)))] : [];
    const hits = actors.filter(id => (names.get(id) + ' ' + card(id)).toLowerCase().includes(find));
    const rows = [...(find ? [] : [row('', 'all', '')]), ...group('This view', hits.filter(id => here.has(id))), ...group('Other views', hits.filter(id => !here.has(id)))];
    bar.opts.replaceChildren(...(rows.length ? rows : [head('No sequence matches')]));
    const opts = $$('[role=option]', bar.opts);
    opts.forEach((r, i) => { r.id = 'opt-' + i; });
    point(find ? opts[0] : opts.find(r => r.dataset.id === only));
  }

  // Marks the row that Enter picks.
  function point(row) {
    $$('.act', bar.opts).forEach(r => r.classList.remove('act'));
    row?.classList.add('act');
    row?.scrollIntoView({ block: 'nearest' });
    bar.find.setAttribute('aria-activedescendant', row?.id ?? '');
  }

  function shut() {
    bar.pick.hidden = true;
    bar.only.ariaExpanded = 'false';
  }

  // The one control that can clear the filter, so it does not go through go.
  function choose(id) {
    shut();
    bar.only.focus();
    location.hash = href(path, { sel: sel.key ?? '', only: id });
  }

  function selection(key) {
    const els = key ? $$('[data-sel]', view).filter(e => e.dataset.sel === key) : [];
    if (!els.length) return { kind: 'none' };
    return { kind: key.includes('>') ? 'edge' : 'node', key, els };
  }

  // m unfolds one edge of a link with several.
  function select(next, m = '') {
    $$('.sel, .hl', canvas).forEach(e => e.classList.remove('sel', 'hl'));
    sel = next;
    panel.classList.toggle('selected', sel.kind !== 'none');
    if (sel.kind === 'none') return;
    sel.els.forEach(e => e.classList.add('sel')); // a link's line and chip
    if (sel.kind === 'node') {
      $$('.edge', view).filter(e => e.dataset.ends.split(' ').includes(sel.key)).forEach(e => e.classList.add('hl'));
    }
    $('#close').href = href(path, { seq });
    fill($('#body'), sel.els[0].dataset.t);
    fillChanges($('#body'));
    panel.scrollTop = 0;
    const fold = m === '' ? null : $$('#body .member')[m];
    if (fold?.matches('details')) {
      fold.open = true;
      const over = fold.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
      if (over > 0) panel.scrollTop = Math.min(over + 12, fold.getBoundingClientRect().top - panel.getBoundingClientRect().top - 60);
    }
    // A link can have many messages in a sequence: any one in sight will do.
    reveal(seq ? sel.els.find(showing) ?? sel.els[0] : sel.els[sel.els.length - 1]);
  }

  // A sequence walks the view's edges depth first from its starting ends, in
  // model order, using each edge once. A call to an end already on the walk is
  // drawn but not followed. A call that reads gets a dashed return after the
  // calls it leads to.
  const DEPTH = 8, MSGS = 80;
  function derive(f, starts) {
    const used = new Set(), stack = [], msgs = [], notes = new Set();
    const open = i => f.edges.some((e, j) => e[0] === i && !used.has(j));
    const walk = u => {
      stack.push(u);
      f.edges.forEach((e, i) => {
        if (e[0] !== u || used.has(i)) return;
        if (msgs.length >= MSGS) {
          notes.add(`Stops after ${MSGS} messages.`);
          return;
        }
        used.add(i);
        msgs.push({ from: u, to: e[1], text: e[2], sub: e[3], e });
        if (!stack.includes(e[1])) {
          if (stack.length < DEPTH) walk(e[1]);
          else if (open(e[1])) notes.add(`Calls deeper than ${DEPTH} levels are not followed.`);
        }
        if (e[4]) msgs.push({ from: e[1], to: u, text: e[4], sub: '', e, ret: true });
      });
      stack.pop();
    };
    starts.forEach(walk);
    return { msgs, notes: [...notes] };
  }

  // The messages of the view at p that the filter by actor a keeps. They
  // start from the view's callers that are a, hold a or lie inside a. A view
  // with none of them is entered from outside: by the callers that are, hold
  // or lie inside an end that calls this view's card in the view above, as
  // filtered.
  const traces = new Map();
  const akin = (x, y) => x === y || within.get(x).includes(y) || within.get(y).includes(x);
  function trace(p, a) {
    const k = p + '?' + a;
    if (traces.has(k)) return traces.get(k);
    const f = flows[p], s = segs(p), card = s.pop(), above = s.join('/');
    const callers = f ? [...new Set(f.edges.map(e => e[0]))] : [];
    let starts = callers.filter(i => akin(f.ends[i][0], a));
    if (!starts.length && p) {
      const into = trace(above, a).filter(m => !m.ret && flows[above].ends[m.to][0] === card).map(m => flows[above].ends[m.from][0]);
      starts = callers.filter(i => f.ends[i].length > 4 && into.some(x => akin(x, f.ends[i][0])));
    }
    traces.set(k, f ? derive(f, starts).msgs : []);
    return traces.get(k);
  }

  // The data-sel of every card and link of the view at p that the filter by
  // actor a keeps clear: those of its messages, and the card that is a or
  // holds a.
  function used(p, a) {
    const f = flows[p];
    return new Set([a, ...within.get(a), ...trace(p, a).flatMap(m => [m.e[6], f.ends[m.from][0], f.ends[m.to][0]])]);
  }

  const NS = 'http://www.w3.org/2000/svg';
  function make(tag, attrs, ...kids) {
    const el = document.createElementNS(NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    el.append(...kids);
    return el;
  }

  // cut shortens s with an ellipsis to fit w pixels in font.
  const pen = document.createElement('canvas').getContext('2d');
  function cut(s, w, font) {
    pen.font = font;
    if (pen.measureText(s).width <= w) return s;
    const cs = [...s];
    let lo = 0, hi = cs.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pen.measureText(cs.slice(0, mid).join('') + '…').width <= w) lo = mid;
      else hi = mid - 1;
    }
    return cs.slice(0, lo).join('').trimEnd() + '…';
  }

  // draw lays out the sequence from end a of the view at path p: one column
  // per participant in order of first appearance, one row per message, and
  // the participants again at the foot of a long one.
  const PITCH = 220, BOX = 180, BOXH = 40, PAD = 20, ROW = 36, ROW2 = 48, LONG = 15;
  function draw(p, a) {
    const f = flows[p], { msgs, notes } = derive(f, [a]), map = views.get(p);
    const font = getComputedStyle(document.body).fontFamily;
    const cols = [...new Set([a, ...msgs.flatMap(m => [m.from, m.to])])];
    const cx = c => PAD + BOX / 2 + c * PITCH, x = i => cx(cols.indexOf(i));
    const name = i => f.ends[i][1];
    let y = PAD + BOXH + 16;
    const rows = msgs.map((m, k) => {
      const [x1, x2, h, n] = [x(m.from), x(m.to), m.sub ? ROW2 : ROW, k + 1];
      const [left, room, key] = [Math.min(x1, x2) + 10, Math.abs(x2 - x1) - 20, m.e[6]];
      const same = f.edges.filter(e => e[6] === key);
      pen.font = '700 12px ' + font;
      const label = cut(m.text, room - pen.measureText(n + ' ').width, '12px ' + font);
      const tip = `${n}. ${name(m.from)} → ${name(m.to)}${m.ret ? ', returns' : ''}: ${m.text}${m.sub ? '\nwrites: ' + m.sub : ''}`;
      const el = make('a', { class: `msg st-${m.e[5]}${m.ret ? ' ret' : ''}`, href: href(p, { sel: key, seq: f.ends[a][0], e: same.length > 1 ? same.indexOf(m.e) : '' }), 'data-sel': key, 'data-t': map.querySelector(`a.edge[data-sel="${CSS.escape(key)}"]`).dataset.t },
        make('title', {}, tip),
        make('rect', { class: 'hit', x: Math.min(x1, x2), y, width: Math.abs(x2 - x1), height: h }),
        make('text', { class: 'ml', x: left, y: y + 13 }, make('tspan', { class: 'no' }, n + ' '), label),
        ...(m.sub ? [make('text', { class: 'mw', x: left, y: y + 27 }, cut(m.sub, room, '12px ' + font))] : []),
        make('path', { class: 'line', d: `M${x1} ${y + h - 10}H${x2 - Math.sign(x2 - x1)}` }));
      y += h;
      return el;
    });
    const bottom = y + 6, foot = msgs.length >= LONG;
    const heads = top => cols.map((i, c) => {
      const [id, nm, kind, status, home] = f.ends[i], out = f.ends[i].length > 4, left = cx(c) - BOX / 2;
      return make('a', { class: `part k-${kind} st-${status}${out ? ' out' : ''}`, href: href(out ? home : p, { sel: id }) },
        make('title', {}, `${nm}\n${kind}${out ? ', outside this view' : ''}\nClick to show it on the map`),
        make('rect', { class: 'card', x: left, y: top, width: BOX, height: BOXH, rx: 8 }),
        ...(out ? [] : [make('rect', { class: 'stripe', x: left + 7, y: top + 9, width: 4, height: BOXH - 18, rx: 2 })]),
        make('text', { x: cx(c) + (out ? 0 : 4), y: top + 25 }, cut(nm, BOX - 30, '600 13px ' + font)));
    });
    const end = foot ? bottom + BOXH : bottom;
    const w = PAD * 2 + (cols.length - 1) * PITCH + BOX, h = end + notes.length * 18 + PAD;
    return make('svg', { class: 'view seq', width: w, height: h, viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': name(a) + ' sequence' },
      ...cols.map((_, c) => make('path', { class: 'life', d: `M${cx(c)} ${PAD + BOXH}V${bottom}` })),
      ...heads(PAD), ...(foot ? heads(bottom) : []), ...rows,
      ...notes.map((t, k) => make('text', { class: 'note', x: PAD, y: end + 16 + k * 18 }, t)));
  }

  // Where a zoom between two views starts or ends in view svg at path p: the
  // card that holds the deeper view, or the boundary of p's own view.
  function anchor(svg, p, other) {
    const a = segs(p), b = segs(other);
    const within = (x, y) => x.length < y.length && x.every((s, i) => s === y[i]);
    let el = null;
    if (within(a, b)) el = $(`.node[data-sel="${b[a.length]}"] .card:not(.back)`, svg);
    else if (within(b, a)) el = $('.bd', svg);
    if (!el) return null;
    const r = el.getBoundingClientRect(), c = canvas.getBoundingClientRect();
    const x0 = Math.max(r.left, c.left), y0 = Math.max(r.top, c.top);
    const x1 = Math.min(r.right, c.right), y1 = Math.min(r.bottom, c.bottom);
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  }

  // Going down, the card grows into the boundary while the view fades in;
  // going up, the boundary shrinks back into the card.
  function zoom(from, to, down) {
    if (still.matches || !from || !to) return;
    const box = document.createElement('div');
    box.className = 'zoom';
    document.body.append(box);
    const card = getComputedStyle(document.documentElement).getPropertyValue('--card').trim();
    const at = (r, solid) => ({ left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px', backgroundColor: solid ? card : 'transparent' });
    const opts = { duration: 250, easing: 'cubic-bezier(.2, .7, .3, 1)' };
    box.animate([at(from, down), at(to, !down)], opts).finished.then(() => box.remove());
    view.animate([{ opacity: 0 }, { opacity: 1 }], opts);
  }

  function show() {
    let { p, sel: key, seq: q, only: o, e: m } = parse();
    const lost = !views.has(p);
    if (lost) [p, key, q, m] = ['', '', '', ''];
    const wrong = (q && caller(p, q) < 0) || (o && !starters.has(o));
    if (q && caller(p, q) < 0) q = '';
    if (o && !starters.has(o)) o = '';
    if (lost || wrong) history.replaceState(null, '', href(p, { sel: key, seq: q, only: o, e: m }));
    if (view && p === path && q === seq && o === only) {
      select(selection(key), m);
      return;
    }
    const was = path, from = view && anchor(view, path, p);
    enter(p, q, o);
    select(selection(key), m);
    if (from) zoom(from, anchor(view, p, was), segs(p).length > segs(was).length);
  }

  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    showTab(b.dataset.tab);
    go(href(path, { seq }));
  });

  const zoomKeys = { '+': () => step(1), '=': () => step(1), '-': () => step(-1), '0': () => zoomAt(1) };
  addEventListener('keydown', e => {
    if (e.target.matches?.('input, textarea')) return;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === 'Escape') {
      if (sel.kind !== 'none') go(href(path, { seq }));
      else if (seq) go(mapHref());
      else if (path) up();
    } else if ((e.key === 'Backspace' || (e.altKey && e.key === 'ArrowLeft')) && (path || seq)) {
      e.preventDefault();
      if (seq) go(mapHref());
      else up();
    } else if (zoomKeys[e.key] && plain) {
      e.preventDefault();
      zoomKeys[e.key]();
    } else if (e.key.toLowerCase() === 'd' && plain && !seq) {
      setData(!data);
    }
  });

  $('#filter').addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    $$('.chg > li').forEach(li => { li.hidden = q !== '' && !li.textContent.toLowerCase().includes(q); });
  });

  // Drag the canvas to pan; a drag never counts as a click.
  let drag = null;
  const onScrollbar = e => {
    const r = canvas.getBoundingClientRect();
    return e.clientX >= r.left + canvas.clientLeft + canvas.clientWidth || e.clientY >= r.top + canvas.clientTop + canvas.clientHeight;
  };
  canvas.addEventListener('dragstart', e => e.preventDefault());
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || onScrollbar(e)) return;
    drag = { x: e.clientX, y: e.clientY, l: canvas.scrollLeft, t: canvas.scrollTop, moved: false };
  });
  addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) {
      drag.moved = true;
      canvas.classList.add('dragging');
    }
    if (drag.moved) {
      canvas.scrollLeft = drag.l - dx;
      canvas.scrollTop = drag.t - dy;
    }
  });
  addEventListener('pointerup', () => {
    canvas.classList.remove('dragging');
    setTimeout(() => { drag = null; });
  });
  // A click on a card's ▸ inside opens the card. An empty click inside the
  // boundary clears the selection; outside it, it goes up a level like
  // Backspace. On a sequence it goes back to the map.
  canvas.addEventListener('click', e => {
    if (drag?.moved) {
      e.preventDefault();
      e.stopPropagation();
    } else if (e.target.closest('.inside')) {
      e.preventDefault();
      go(href([...segs(path), e.target.closest('.node').dataset.sel].join('/')));
    } else if (!e.target.closest('a') && !onScrollbar(e)) {
      if (seq) go(mapHref());
      else if (path && !e.target.closest('.boundary')) up();
      else go(href(path));
    }
  }, true);

  // Ctrl or Cmd with the wheel zooms around the pointer, and so does a
  // trackpad pinch, which arrives as a wheel with ctrlKey. A wheel notch is
  // one step; a plain wheel scrolls.
  canvas.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const dy = e.deltaY * [1, 33, 800][e.deltaMode], notch = Math.log(STEP) * 100;
    zoomAt(z * Math.exp(-Math.max(-notch, Math.min(notch, dy)) / 100), e.clientX, e.clientY);
  }, { passive: false });

  // A click on a link within the page keeps the filter, as go does.
  document.addEventListener('click', e => {
    const h = e.target.closest('a')?.getAttribute('href');
    if (!h?.startsWith('#/') || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (stay(h) !== h) {
      e.preventDefault();
      go(h);
    }
  });
  bar.only.addEventListener('click', () => {
    if (!bar.pick.hidden) return shut();
    bar.pick.hidden = false;
    bar.only.ariaExpanded = 'true';
    bar.find.value = '';
    list();
    bar.find.focus();
  });
  bar.find.addEventListener('input', list);
  bar.find.addEventListener('keydown', e => {
    const rows = $$('[role=option]', bar.opts), i = rows.findIndex(r => r.classList.contains('act'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      point(rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]);
    } else if (e.key === 'Enter' && rows[i]) {
      choose(rows[i].dataset.id);
    } else if (e.key === 'Escape') {
      shut();
      bar.only.focus();
    }
  });
  // A press on the list leaves the keyboard in the search box.
  bar.opts.addEventListener('mousedown', e => e.preventDefault());
  bar.opts.addEventListener('click', e => {
    const row = e.target.closest('[role=option]');
    if (row) choose(row.dataset.id);
  });
  flt.addEventListener('focusout', e => {
    if (e.relatedTarget && !flt.contains(e.relatedTarget)) shut();
  });
  // A press outside the open list closes it, and its click does nothing else.
  let spent = false;
  addEventListener('pointerdown', e => {
    spent = !bar.pick.hidden && !flt.contains(e.target);
    if (spent) shut();
  }, true);
  addEventListener('click', e => {
    if (!spent) return;
    spent = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  bar.data.addEventListener('click', () => setData(!data));
  bar.minus.addEventListener('click', () => step(-1));
  bar.plus.addEventListener('click', () => step(1));
  bar.pct.addEventListener('click', () => zoomAt(1));
  bar.fit.addEventListener('click', () => apply({ z: fitZoom(), left: 0, top: 0 }));
  addEventListener('resize', controls);
  addEventListener('hashchange', show);
  showTab(tab);
  show();
})();
