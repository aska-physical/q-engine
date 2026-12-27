/* quote.js: from amounts to an order and a price.
 *
 * Each line says: take this measurement, turn it into this much of this
 * material, and put it on this delivery. takeoff.js does that arithmetic and
 * pricing.js does the money, both in exact fractions. This file is the form,
 * the printed quote, and keeping the work. There is a total only when every
 * line has an answer. */
(function () {
  'use strict';

  var A = QApp, $ = A.$, T = QTakeoff, X = QExact, P = QPricing, state = A.state, doc = A.doc;

  var card = null;        // the price list in use
  var home = 'sample';    // where it came from: 'sample' | 'mine' | 'project'
  var sampleCard = null, sampleRecipe = null;
  var sources = [], result = null, solved = {};
  var openLine = '';      // the line being edited
  var waiting = null;     // a project whose drawing has not been opened yet
  var wantSample = false; // fill in the sample recipe once the sample is read
  var broken = false;     // the device would not save
  var cardLost = false;   // nor the price list, which is a longer story
  var cleared = false;    // told to forget everything, so nothing is kept again until a drawing is opened
  var clearedThere = false; // that was done in another tab
  var elsewhere = false;  // the same drawing is being worked on in another tab
  var unkept = false;     // and so there is work here that exists nowhere else
  var stored = null;      // this drawing's saved work, as this tab last read or wrote it
  var cardFault = '';     // why the last price list was not loaded

  function el(name, cls, words) {
    var e = document.createElement(name);
    if (cls) e.className = cls;
    if (words !== undefined) e.textContent = words;
    if (name === 'button') e.type = 'button';
    return e;
  }
  var made = 0;
  function id() { return 'l' + Date.now().toString(36) + (made++).toString(36) + Math.floor(Math.random() * 46656).toString(36); }
  function dollars(cents) { return '$' + X.money(cents); }
  function unitName(u) { return X.UNITS[u] ? X.UNITS[u].name : u; }
  function amountOf(q, unit) { return X.tidy(q, unit === 'ea' ? 2 : 3) + (unit === 'ea' ? '' : ' ' + unitName(unit)); }
  function perUnit(unit) { return unit === 'ea' ? ' each' : ' per ' + unitName(unit); }
  function sheetName(i, alone) { return state.pages > 1 ? A.sheetName(+i) : alone || 'the sheet'; }
  function low(words) { return words.charAt(0).toLowerCase() + words.slice(1); }
  function live(line) { return card && card.items[line.code]; }

  var coverIn = {};       // the unit covered, by line, while its numbers are blank
  /* Ties what one covers to the material it is for, if nothing has yet. */
  function own(line) {
    if (line.per && !line.per.item && live(line)) { line.per.item = line.code; line.per.sold = live(line).unit; }
  }

  /* Deliveries whose names look the same are the same delivery. */
  var batchNames = {};
  function tidyName(s) { return s.trim().replace(/\s+/g, ' '); }
  function nameBatches() {
    batchNames = Object.create(null);
    doc.lines.forEach(function (l) { var n = tidyName(l.batch) || 'One delivery', k = n.toLowerCase(); if (!batchNames[k]) batchNames[k] = n; });
  }
  function batchOf(line) { var n = tidyName(line.batch) || 'One delivery'; return batchNames[n.toLowerCase()] || n; }

  /* ---- What there is to quote from -------------------------------------------- */

  function gather() {
    var list = [];
    for (var i = 0; i < state.pages; i++) {
      var s = state.sheets[i], d = doc.sheets[i];
      if (!s && !d) continue;
      list.push({ page: i, name: A.sheetName(i), report: s && s.ok ? s.report : null, scale: A.scaleOf(i),
        groups: d ? d.groups : [], walls: A.wallsOf(i), roomNames: s && s.ok ? namesByIndex(s) : undefined });
    }
    return T.sources(list);
  }
  /* The app lists rooms in reading order; the report has its own order. */
  function namesByIndex(s) {
    var names = [];
    s.rooms.forEach(function (room) { names[room.index] = room.no + '. ' + room.name; });
    return names;
  }

  function conditions() {
    var notes = [], hand = {}, typed = 0;
    doc.lines.forEach(function (line) {
      if (line.source === 'typed') { typed++; return; }
      var src = sources.filter(function (s) { return s.key === line.source; })[0];
      if (src && src.how === 'hand') hand[src.sheet] = (hand[src.sheet] || []).concat(src.kind);
    });
    Object.keys(hand).forEach(function (i) {
      var scale = A.scaleOf(+i), sheet = low(sheetName(i, 'the drawing'));
      notes.push('Some quantities were traced by hand from ' + sheet + '.');
      if (scale && scale.how !== 'sheet' && !scale.check && hand[i].some(function (k) { return k !== 'count'; })) {
        notes.push('The scale of ' + sheet + ' was not checked against a second dimension.');
      } else if (T.oneWay(scale) && hand[i].some(function (k) { return k !== 'count'; })) notes.push('The scale of ' + sheet + ' was checked in one direction only.');
    });
    /* The reader sees none of these, and a verified number should not hide them. */
    used().forEach(function (i) {
      if (!state.sample && state.sheets[i].info && state.sheets[i].info.marks) notes.push('There are mark-ups on ' + low(sheetName(i, 'the drawing')) + ' that were not read automatically.');
    });
    if (typed) notes.push(typed === 1 ? 'One quantity was entered by hand.' : typed + ' quantities were entered by hand.');
    return notes;
  }

  /* ---- Pricing ------------------------------------------------------------------ */

  function reprice() {
    sources = gather();
    solved = {};
    nameBatches();
    var todo = [], lines = [], reading = !state.done;
    doc.lines.forEach(function (line, n) {
      var item = card && card.items[line.code], r;
      if (!line.code) r = { ok: false, field: 'code', problem: 'Choose a material.' };
      else if (!item) r = { ok: false, field: 'code', problem: line.code + ' is not on this price list.' };
      else if (!line.source) r = { ok: false, field: 'source', problem: line.wanted ? wants(line) : 'Choose which measurement it goes with.' };
      else r = T.resolve(line, sources, item);
      solved[line.id] = r;
      if (r.ok) lines.push({ code: line.code, qty: r.qty, unit: r.unit, batch: batchOf(line), refs: [n] });
      else todo.push({ words: (item ? item.description : line.code || 'Line ' + (n + 1)) + ': ' + r.problem, line: line.id });
    });
    result = null;
    if (!doc.lines.length) todo.push({ words: 'Add the materials you want to price.' });
    unconfirmed().forEach(function (i) {
      todo.push({ words: 'Look at ' + sheetName(i) + ' and say whether the reader found every wall.', sheet: i });
    });
    used().forEach(function (i) {
      var s = state.sheets[i];
      if (state.sample || s.info || s.unseen || state.bookError || state.done && state.pictures <= i) return;
      A.picture(i);
      todo.push({ words: 'Still looking for mark-ups on ' + low(sheetName(i)) + '.' });
    });
    if (card && !card.tax_rate) todo.push({ words: 'Type the tax rate. Put 0 if there is none.', focus: 'card-tax' });
    if (reading && todo.length && doc.lines.length) todo.unshift({ words: 'Still reading the drawing.' });
    if (card && !todo.length) {
      var priced = P.quote(lines, P.forBasis(card, doc.basis), { notes: conditions() });
      if (priced.total_cents === undefined) {
        var why = P.explain(priced, card);
        todo.push({ words: why.title + ' ' + why.detail });
      } else result = priced;
    }
    problems = todo;
  }
  var problems = [];
  function wants(line) {
    var it = 'Your recipe wants \u201c' + line.wanted + '\u201d';
    if (!line.role) return it + '. That name does not say what it was, so choose what it goes with here.';
    if (state.pages > 1 && line.page === undefined) return it + '. Trace it with that name on the sheet that shows it, or choose what it goes with.';
    return it + (state.pages > 1 ? ' from ' + low(sheetName(line.page)) : '') + ', and there is not exactly one there. Trace it with that name, or choose what it goes with.';
  }
  /* Sheets whose automatic numbers are being used and nobody has looked at. */
  function unconfirmed() { return state.sample ? [] : used().filter(function (i) { return !A.wallsOf(i); }); }
  function used() {
    var pages = [];
    doc.lines.forEach(function (line) {
      var m = /^auto:(\d+):/.exec(line.source), i = m && +m[1];
      if (m && pages.indexOf(i) < 0 && state.sheets[i] && state.sheets[i].ok) pages.push(i);
    });
    return pages;
  }

  function refresh() {
    reprice();
    renderHead();
    renderTotals();
    A.settle('lines', renderLines);
  }
  A.repaint = refresh;

  function renderHead() {
    var sample = card && P.isSample(card);
    var status = $('quote-status');
    status.dataset.state = result ? (sample ? 'sample' : 'ok') : 'review';
    A.text('quote-stamp', result ? (sample ? 'Sample' : 'Priced') : 'Draft');
    A.text('quote-stamp-sub', result ? (sample ? 'not real prices' : result.notes.length ? 'see conditions' : 'all verified') : 'no total');
    A.text('quote-total', result ? result.currency + ' ' + dollars(result.total_cents) : 'No total yet');
    A.text('quote-sub', result
      ? (doc.basis === 'material' ? 'Supply only' : 'Supply and install') + ', tax included' + (sample ? '. Load your own price list before you use this.' : '.')
      : 'A total appears when every line has an answer.');
    A.text('tab-total', result ? dollars(result.total_cents) : problems.length && doc.lines.length ? 'needs ' + problems.length : '');
    $('quote-problems').hidden = !!result;
    var list = $('quote-todo');
    list.textContent = '';
    problems.slice(0, 12).forEach(function (p) {
      var li = el('li');
      if (p.line || p.focus || p.sheet !== undefined) {
        var b = el('button', 'link', p.words);
        b.addEventListener('click', function () {
          if (p.focus) { $(p.focus).focus(); return; }
          if (p.sheet !== undefined) { tab('measure'); A.show(p.sheet); $('walls-check').scrollIntoView({ block: 'center' }); $('walls-yes').focus(); return; }
          openLine = p.line;
          renderLines();
          var row = document.querySelector('[data-line="' + p.line + '"]');
          if (!row) return;
          (row.querySelector('[aria-invalid="true"]') || row.querySelector('.line-head')).focus({ preventScroll: true });
          row.scrollIntoView({ block: 'center' });
        });
        li.appendChild(b);
      } else li.textContent = p.words;
      list.appendChild(li);
    });
    if (problems.length > 12) list.appendChild(el('li', '', 'and ' + (problems.length - 12) + ' more.'));
    $('quote-print').setAttribute('aria-disabled', String(!result));
    $('quote-csv').setAttribute('aria-disabled', String(!result));
  }

  /* ---- Lines ---------------------------------------------------------------------- */

  function blank() {
    var last = doc.lines[doc.lines.length - 1];
    return { id: id(), code: '', batch: last ? last.batch : 'First delivery', source: '', typed: { amount: '', unit: 'ea' }, times: '1', by: [], per: null, note: '' };
  }

  function renderLines() {
    var box = $('lines'), at = document.activeElement, had = null;
    if (at && box.contains(at) && at.dataset.f && at.closest('[data-line]')) {
      had = { line: at.closest('[data-line]').dataset.line, f: at.dataset.f, words: at.value, half: at.tagName === 'INPUT' && (at.dataset.half || at.value !== at.dataset.was),
        from: at.tagName === 'INPUT' ? at.selectionStart : null, to: at.tagName === 'INPUT' ? at.selectionEnd : null };
    }
    box.textContent = '';
    nameBatches();
    var seen = Object.keys(batchNames).map(function (k) { return batchNames[k]; });
    if (!doc.lines.length) box.appendChild(el('p', 'quiet', 'Nothing here yet. Add a material and say which measurement it goes with.'));
    seen.forEach(function (batch) {
      var head = el('p', 'batch');
      head.appendChild(el('b', '', batch));
      var priced = result && result.batches.filter(function (b) { return b.name === batch; })[0];
      head.appendChild(el('span', '', priced ? dollars(priced.sell_cents) : ''));
      box.appendChild(head);
      doc.lines.forEach(function (line) { if (batchOf(line) === batch) box.appendChild(renderLine(line)); });
    });
    var names = document.createElement('datalist');
    names.id = 'batch-names';
    seen.forEach(function (b) { names.appendChild(new Option(b, b)); });
    box.appendChild(names);
    /* The cursor, and anything half typed, goes back where it was. */
    var again = had && box.querySelector('[data-line="' + had.line + '"] [data-f="' + had.f + '"]');
    if (!again) return;
    if (had.half && again.tagName === 'INPUT') { again.value = had.words; again.dataset.half = '1'; }
    again.focus({ preventScroll: true });
    if (had.from !== null && again.tagName === 'INPUT') again.setSelectionRange(had.from, had.to);
  }

  function renderLine(line) {
    var item = card && card.items[line.code], r = solved[line.id] || {}, open = openLine === line.id;
    var row = el('div', 'line' + (r.ok ? '' : ' bad') + (open ? ' open' : ''));
    row.dataset.line = line.id;
    var head = el('button', 'line-head');
    head.setAttribute('aria-expanded', String(open));
    head.dataset.f = 'head';
    head.appendChild(el('span', 'what', item ? item.description : line.code || 'New material'));
    var merged = result && result.lines.filter(function (l) { return l.code === line.code && l.batch === batchOf(line); })[0];
    var shared = doc.lines.filter(function (l) { return l.code === line.code && batchOf(l) === batchOf(line); }).length > 1;
    head.appendChild(el('span', 'much', !r.ok ? 'needs an answer' : merged && !shared ? 'order ' + amountOf(merged.billable, merged.unit)
      : 'uses ' + amountOf(r.qty, r.unit) + (merged ? ', order ' + amountOf(merged.billable, merged.unit) + ' in all' : '')));
    var side = r.ok && r.warning ? 'check this: ' + r.warning : line.note;
    if (side && !open) head.appendChild(el('span', 'aside' + (r.warning ? ' problem' : ''), side));
    head.appendChild(el('span', 'how', r.ok ? { verified: 'verified', hand: 'by hand', typed: 'typed in' }[r.how] || '' : ''));
    head.addEventListener('click', function () { openLine = open ? '' : line.id; renderLines(); });
    row.appendChild(head);
    if (!open) return row;

    var body = el('div', 'line-body fields');
    function change(f) { return function () { f(this.value); A.changed(); }; }
    function field(words, input, wide, key) {
      var lab = el('label', 'field' + (wide ? ' wide' : ''), words);
      input.dataset.f = key;
      if (!r.ok && r.field === key) input.setAttribute('aria-invalid', 'true');
      lab.appendChild(input);
      body.appendChild(lab);
      return input;
    }
    function input(value, hint, set) {
      var i = el('input');
      i.type = 'text';
      i.autocomplete = 'off';
      i.value = i.dataset.was = value;
      i.placeholder = hint || '';
      i.maxLength = 200;
      i.addEventListener('change', change(set));
      /* Text put back after a redraw is not a change to the browser. It is to us. */
      i.addEventListener('blur', function () { if (i.dataset.half) { delete i.dataset.half; if (i.value !== i.dataset.was) i.dispatchEvent(new Event('change', { bubbles: true })); } });
      return i;
    }

    var pick = el('select');
    pick.appendChild(new Option('Choose a material', ''));
    if (line.code && !item) pick.appendChild(new Option(line.code + ' (not on this price list)', line.code));
    (card ? P.list(card) : []).forEach(function (o) { pick.appendChild(new Option(o.description + ',' + perUnit(o.unit), o.code)); });
    pick.value = line.code;
    pick.addEventListener('change', change(function (v) {
      /* What one covers was true of the old material. Remember which that was. */
      if (line.per && !line.per.item && live(line)) { line.per.item = line.code; line.per.sold = live(line).unit; }
      line.code = v;
      own(line);
    }));
    field('Material', pick, true, 'code');

    var from = el('select');
    from.appendChild(new Option('Choose a measurement', ''));
    var known = false, groups = {};
    sources.forEach(function (s) {
      var g = groups[s.sheet];
      if (!g) { g = groups[s.sheet] = document.createElement('optgroup'); g.label = A.sheetName(s.sheet); from.appendChild(g); }
      g.appendChild(new Option(s.label + (s.value ? ': ' + A.amount(s.kind, s.value) : ' (no amount)') + (s.how === 'hand' ? ', by hand' : ''), s.key));
      if (s.key === line.source) known = true;
    });
    from.appendChild(new Option('Type an amount\u2026', 'typed'));
    if (line.source && line.source !== 'typed' && !known) from.appendChild(new Option('A measurement that is gone', line.source));
    from.value = line.source;
    from.addEventListener('change', change(function (v) { line.source = v; delete line.wanted; delete line.role; delete line.page; if (v === 'typed' && live(line)) line.typed.unit = live(line).unit; }));
    field('Goes with', from, true, 'source');

    if (line.source === 'typed') {
      field('Amount', input(line.typed.amount, '12.5', function (v) { line.typed.amount = v.trim(); }), false, 'typed');
      var tu = el('select');
      Object.keys(X.UNITS).forEach(function (u) { tu.appendChild(new Option(unitName(u), u)); });
      tu.value = line.typed.unit;
      tu.addEventListener('change', change(function (v) { line.typed.unit = v; }));
      field('Unit', tu, false, 'typedUnit');
    }
    var setBy = function (n) {
      return function (v) {
        var by = [line.by[0] || '', line.by[1] || ''];
        by[n] = v.trim();
        line.by = by.filter(Boolean);
      };
    };
    field('Times (sides, layers)', input(line.times === '1' ? '' : line.times, '1', function (v) { line.times = v.trim() || '1'; }), false, 'times');
    field('Height or thickness', input(line.by[0] || '', '8\' or 4" or 100 mm', setBy(0)), false, 'by');
    if (line.by.length) field('Second one, if needed', input(line.by[1] || '', '', setBy(1)), false, 'by2');

    var per = line.per || { count: '', amount: '', unit: coverIn[line.id] || 'sqft' };
    var setPer = function (k) {
      return function (v) {
        var now = line.per || per, next = { count: now.count, amount: now.amount, unit: now.unit }, of = live(line);
        next[k] = v.trim();
        coverIn[line.id] = next.unit;   // picked first, or left while the numbers are retyped
        if (of) { next.item = of.code; next.sold = of.unit; }
        line.per = next.count || next.amount ? next : null;
      };
    };
    var use = el('fieldset', 'field wide per');
    use.appendChild(el('legend', '', 'How much each one covers, if it is sold differently'));
    var c1 = input(per.count, '1', setPer('count')), c2 = input(per.amount, '32', setPer('amount')), c3 = el('select');
    c1.dataset.f = 'per'; c2.dataset.f = 'perAmount'; c3.dataset.f = 'perUnit';
    c1.setAttribute('aria-label', 'How many'); c2.setAttribute('aria-label', 'For every'); c3.setAttribute('aria-label', 'Unit covered');
    if (!r.ok && r.field === 'per') c1.setAttribute('aria-invalid', 'true');
    Object.keys(X.UNITS).forEach(function (u) { c3.appendChild(new Option(unitName(u), u)); });
    c3.value = per.unit;
    c3.addEventListener('change', change(setPer('unit')));
    use.appendChild(c1);
    use.appendChild(el('span', '', (item ? unitName(item.unit) : 'units') + ' for every'));
    use.appendChild(c2);
    use.appendChild(c3);
    if (r.stale) {
      var fine = el('button', 'link', 'They are right');
      fine.addEventListener('click', function () { line.per.item = line.code; line.per.sold = live(line).unit; A.changed(); });
      use.appendChild(fine);
    }
    body.appendChild(use);

    var b = input(line.batch, 'First delivery', function (v) {
      v = tidyName(v);
      /* Only its capitals changed: that is the delivery being renamed. */
      if (v.toLowerCase() === tidyName(line.batch).toLowerCase()) doc.lines.forEach(function (l) { if (tidyName(l.batch).toLowerCase() === v.toLowerCase()) l.batch = v; });
      else line.batch = batchNames[v.toLowerCase()] || v;
    });
    b.setAttribute('list', 'batch-names');
    b.maxLength = 80;
    field('Delivery', b, false, 'batch');
    field('Note to yourself', input(line.note || '', '', function (v) { line.note = v.trim(); }), true, 'note');

    var sum = el('div', 'steps field wide');
    if (r.ok) {
      r.steps.forEach(function (words) { sum.appendChild(el('p', '', words)); });
      if (r.warning) sum.appendChild(el('p', 'problem', r.warning));
      if (merged) {
        if (shared) sum.appendChild(el('p', '', 'Together with the other lines for this material on this delivery: ' + amountOf(merged.net, merged.unit)));
        if (X.cmp(merged.waste, X.ZERO)) sum.appendChild(el('p', '', '+ ' + X.tidy(X.mul(merged.waste, X.q(100)), 2) + '% waste'));
        sum.appendChild(el('p', 'order', 'Order ' + amountOf(merged.billable, merged.unit) + (merged.rounded_up ? ', rounded up to what it is sold in' : '')));
        sum.appendChild(el('p', '', 'at ' + dollars(merged.unit_rate_cents) + perUnit(merged.unit) + ' = ' + dollars(merged.line_cents) + ' before markup and tax'));
      }
    } else sum.appendChild(el('p', 'problem', r.problem || ''));
    body.appendChild(sum);

    var acts = el('p', 'mini field wide'), gone = el('button', 'link', 'Delete'), twin = el('button', 'link', 'Copy this line'), shut = el('button', 'link', 'Done');
    shut.addEventListener('click', function () { openLine = ''; renderLines(); });
    twin.addEventListener('click', function () {
      var copy = JSON.parse(JSON.stringify(line));
      copy.id = openLine = id();
      doc.lines.splice(doc.lines.indexOf(line) + 1, 0, copy);
      A.changed();
    });
    gone.addEventListener('click', function () {
      var at = doc.lines.indexOf(line);
      doc.lines.splice(at, 1);
      openLine = '';
      A.changed();
      A.toast('Line deleted.', 'Undo', function () { doc.lines.splice(at, 0, line); A.changed(); });
    });
    acts.appendChild(shut);
    acts.appendChild(twin);
    acts.appendChild(gone);
    body.appendChild(acts);
    row.appendChild(body);
    return row;
  }

  $('line-add').addEventListener('click', function () {
    var line = blank();
    doc.lines.push(line);
    openLine = line.id;
    A.changed();
    var pick = document.querySelector('[data-line="' + line.id + '"] [data-f="code"]');
    if (pick) { pick.focus(); pick.scrollIntoView({ block: 'center' }); }
  });

  /* ---- Totals ---------------------------------------------------------------------- */

  function renderTotals() {
    $('totals').hidden = !result;
    if (!result) return;
    var body = $('sums');
    body.textContent = '';
    function row(words, cents, cls) {
      var tr = el('tr', cls);
      tr.appendChild(el('td', '', words));
      tr.appendChild(el('td', 'r', dollars(cents)));
      body.appendChild(tr);
    }
    var c = P.forBasis(card, doc.basis), pct = function (q) { return X.tidy(X.mul(q, X.q(100)), 3) + '%'; };
    row('Materials' + (doc.basis === 'installed' ? ', labour and equipment' : '') + (result.mobilization_cents > 0n ? ' and fixed charge' : ''), result.direct_cents);
    if (result.overhead_cents > 0n) row('Overhead ' + pct(c.overhead_rate), result.overhead_cents);
    if (result.profit_cents > 0n) row('Profit ' + pct(c.profit_rate), result.profit_cents);
    row('Before tax', result.subtotal_cents, 'line-over');
    row('Tax ' + pct(result.tax_rate), result.tax_cents);
    if (result.rounding_cents !== 0n) row('Rounding', result.rounding_cents);
    row('Total, ' + result.currency, result.total_cents, 'grand');
    A.text('sums-note', result.notes.length ? 'Conditions: ' + result.notes.join(' ') : 'Every quantity was verified from the drawing.');
  }

  /* ---- Price list ----------------------------------------------------------------- */

  var FIELDS = [['card-tax', 'tax_rate'], ['card-overhead', 'overhead_rate'], ['card-profit', 'profit_rate']];

  function renderCard() {
    var n = card ? Object.keys(card.items).length : 0, sample = card && P.isSample(card);
    A.text('card-name', !card ? 'No price list' : sample ? 'Sample prices' : home === 'project' ? 'Prices from the project file' : 'Your prices');
    A.text('card-note', !card ? 'Load a price list to price anything.'
      : sample && home === 'mine' ? n + ' items, still marked as a sample. If these are your prices, press the button below.'
      : sample ? n + ' made-up items for trying things out. Load your own, or type over these.'
      : n + ' items in ' + card.currency + (home === 'project' ? ', from the project file.' : cardLost ? '. The list is too large to keep here, so load it again next time.' : ', kept on this device only.'));
    /* Prices from elsewhere, or a sample someone has been typing over. */
    $('card-keep-row').hidden = !card || !(home === 'project' || sample && home === 'mine');
    $('card-own').hidden = !(home === 'project' && A.store('qe-card'));
    $('card-keep').textContent = home === 'project' ? 'Keep these as my prices' : 'These are my real prices now';
    FIELDS.forEach(function (f) {
      var input = $(f[0]);
      input.value = card && card[f[1]] ? X.tidy(X.mul(card[f[1]], X.q(100)), 6, true) : '';
      input.placeholder = f[1] === 'tax_rate' ? 'needed' : '0';
    });
    $('card-currency').value = card ? card.currency : '';
    var odd = [cardFault, cardWarnings()].filter(Boolean).join('\n\n');
    A.text('card-warn', odd);
    $('card-warn').hidden = !odd;
    $('card-mobilization').value = card && card.mobilization_cents > 0n ? X.money(card.mobilization_cents, true) : '';
    $('card-mobilization').placeholder = '0';
    $('basis-material').setAttribute('aria-pressed', String(doc.basis === 'material'));
    $('basis-installed').setAttribute('aria-pressed', String(doc.basis === 'installed'));
  }

  /* Allowed, but usually a slip in the file. */
  function cardWarnings() {
    if (!card) return '';
    var all = P.list(card), out = [];
    var heavy = all.filter(function (i) { return X.cmp(i.waste_factor, X.q(1, 2)) >= 0; });
    if (heavy.length) out.push('Waste of ' + X.tidy(X.mul(heavy[0].waste_factor, X.q(100)), 2) + '% on ' + heavy[0].description + (heavy.length > 1 ? ' and ' + (heavy.length - 1) + ' more' : '') + ': is that right? In a price list file, 0.05 means 5%.');
    if (!all.some(function (i) { return X.cmp(i.order_multiple, X.ZERO); })) out.push('No item says what it is sold in, so orders are not rounded up to whole packs. Add an order_multiple column, or edit the items.');
    if (home === 'mine' && !X.cmp(card.overhead_rate, X.ZERO) && !X.cmp(card.profit_rate, X.ZERO)) out.push('Overhead and profit are both 0, so the price is your cost plus tax.');
    return out.join(' ');
  }

  /* Any edit to the sample makes it the user's own list, and it stops being
   * called a sample only when real prices are loaded. */
  function edited(next) {
    A.hush();   // an Undo still on offer would take this back as well
    cardFault = '';
    card = next;
    if (home === 'sample') home = 'mine';
    keepCard();
    renderCard();
    A.changed();
  }
  function keepCard() {
    if (home !== 'mine' || !card) return;
    var words = P.serializeCard(card);
    keep('qe-card-rates', madeUp.join(' '));   // first, so another tab reads both
    try { localStorage.setItem('qe-card', words); cardLost = false; } catch (err) {
      /* An old list must never come back in place of a new one, so it goes, and
       * that may make the room. Failing that, next time starts with the sample. */
      drop('qe-card');
      try { localStorage.setItem('qe-card', words); cardLost = false; } catch (again) { cardLost = true; }
    }
    saved();
  }
  /* The prices as they are, on screen and on the device, to come back to. */
  function cardNow() { return { card: card, home: home, kept: A.store('qe-card'), lost: cardLost, made: made0(), rates: A.store('qe-card-rates') }; }
  function made0() { return madeUp.slice(); }
  function cardBack(was) {
    card = was.card;
    home = was.home;
    cardLost = was.lost;
    madeUp = was.made;
    cardFault = '';
    if (was.rates === null) drop('qe-card-rates'); else keep('qe-card-rates', was.rates);
    if (was.kept === null) drop('qe-card'); else keep('qe-card', was.kept);
    $('item-form').hidden = true;
    renderCard();
    if ($('items-dialog').open) renderItems();
    A.changed();
    saved();
  }
  function withCard(patch) {
    var next = {};
    Object.keys(card).forEach(function (k) { next[k] = card[k]; });
    Object.keys(patch).forEach(function (k) { next[k] = patch[k]; });
    return next;
  }

  FIELDS.forEach(function (f) {
    $(f[0]).addEventListener('change', function () {
      if (!card) return renderCard();
      var words = this.value.trim(), raw = {};
      typed(f[1]);
      if (!words && f[1] === 'tax_rate') { edited(withCard({ tax_rate: null })); return; }
      raw[f[1].replace('_rate', '')] = words || '0';
      var got = P.withRates(card, raw);
      if (got.error) { A.toast(got.error); renderCard(); return; }
      edited(got.card);
    });
  });
  /* Which of the rates are still the sample's. A person may well charge the same
   * 10%, so typing one makes it theirs, whatever it is. */
  var RATES = ['tax_rate', 'overhead_rate', 'profit_rate', 'mobilization_cents', 'currency'], madeUp = RATES.slice();
  function typed(k) { madeUp = madeUp.filter(function (r) { return r !== k; }); }
  $('card-mobilization').addEventListener('change', function () {
    if (!card) return renderCard();
    typed('mobilization_cents');
    var got = P.withRates(card, { mobilization: this.value.trim() || '0' });
    if (got.error) { A.toast(got.error); renderCard(); return; }
    edited(got.card);
  });
  $('card-currency').addEventListener('change', function () {
    if (!card) return renderCard();
    typed('currency');
    var got = P.withRates(card, { currency: this.value.trim().toUpperCase() });
    if (got.error) { A.toast(got.error); renderCard(); return; }
    edited(got.card);
  });
  ['material', 'installed'].forEach(function (b) {
    $('basis-' + b).addEventListener('click', function () { doc.basis = b; renderCard(); A.changed(); });
  });

  function loadCard(file) {
    if (file.size > 5e6) { A.toast('That file is too large to be a price list.'); return; }
    file.text().then(function (words) {
      var got = P.parseCard(words, file.name, true), was = cardNow(), dropped = [], kept = got.filled ? carry(got.card, dropped) : [];
      if ($('items-dialog').open) $('items-dialog').close();   // what comes next is on the page behind it
      $('item-form').hidden = true;
      cardFault = '';
      card = got.card;
      home = 'mine';
      madeUp = !got.filled && P.isSample(card) ? RATES.slice() : [];
      keepCard();
      renderCard();
      A.changed();
      tab('quote');
      var said = Object.keys(card.items).length + ' prices loaded, in ' + card.currency + '.';
      if (got.filled && got.filled.length) said += ' There is no column for ' + got.filled.map(function (k) { return k.replace(/_dollars|_factor|_billable_qty/, '').replace('min', 'the least you can order'); }).join(', ') + ', so 0 was used.';
      if (kept.length) said += ' Kept from before: ' + kept.join(', ') + '. Check them.';
      if (dropped.length) said += ' ' + dropped.join(' and ').replace(/^./, function (c) { return c.toUpperCase(); }) + (dropped.length > 1 ? ' were' : ' was') + ' the made-up amount' + (dropped.length > 1 ? 's' : '') + ' from the sample, so now 0. Set what you charge.';
      else if (got.filled && !kept.length) said += ' A spreadsheet does not say your currency, overhead, profit or fixed charge, so set those too.';
      if (!card.tax_rate) { said += ' Now type your tax rate.'; $('card-tax').focus(); }
      A.toast(said, 'Undo', function () { cardBack(was); });
    }).catch(function (err) {
      if ($('items-dialog').open) $('items-dialog').close();
      tab('quote');
      cardFault = 'That price list was not loaded. ' + String((err && err.message) || err);
      renderCard();
      A.toast('That price list was not loaded. The reasons are under Price list.');
      $('card-warn').scrollIntoView({ block: 'nearest' });
    });
  }
  /* A spreadsheet of prices says nothing about tax, markup or currency, so those
   * stay as they were typed. The made-up ones of the sample do not. */
  /* The person's own list, while a project's is in use. */
  function ownCard() { try { return P.parseCard(A.store('qe-card') || '', 'price-list.json').card; } catch (err) { return null; } }
  function ownRates() {
    var kept = A.store('qe-card-rates');
    return kept === null ? [] : kept.split(' ').filter(function (r) { return RATES.indexOf(r) >= 0; });
  }
  function carry(next, dropped) {
    /* Over someone's project, the settings to keep are still one's own. */
    var from = home === 'mine' ? card : home === 'project' ? ownCard() : null, kept = [], fake = home === 'project' ? ownRates() : madeUp;
    if (!from) return [];
    FIELDS.forEach(function (f) {
      var v = from[f[1]];
      if (!v || fake.indexOf(f[1]) >= 0) {
        if (v && f[1] !== 'tax_rate' && X.cmp(v, X.ZERO)) dropped.push(f[1].replace('_rate', ''));
        return;
      }
      next[f[1]] = v;
      if (f[1] === 'tax_rate' || X.cmp(v, X.ZERO)) kept.push(f[1].replace('_rate', '') + ' ' + X.tidy(X.mul(v, X.q(100)), 3) + '%');
    });
    if (from.mobilization_cents > 0n && fake.indexOf('mobilization_cents') < 0) {
      next.mobilization_cents = from.mobilization_cents;
      kept.push('fixed charge ' + dollars(from.mobilization_cents));
    } else if (from.mobilization_cents > 0n) dropped.push('the fixed charge');
    if (fake.indexOf('currency') < 0) { if (next.currency !== from.currency) kept.push(from.currency); next.currency = from.currency; }
    next.rounding = from.rounding;
    return kept;
  }
  function trouble(title, err) {
    A.toast(title + ' ' + String((err && err.message) || err));
  }
  $('card-load').addEventListener('click', function () { $('card-file').click(); });
  $('card-file').addEventListener('change', function () { if (this.files[0]) loadCard(this.files[0]); this.value = ''; });
  $('card-keep').addEventListener('click', function () {
    if (home === 'mine' && !window.confirm('Have you checked every price in the list? Quotes will no longer be marked as samples.')) return;
    var was = cardNow(), old = home === 'project' && ownCard();
    if (old && !window.confirm('This puts the ' + count(card) + ' from the project in place of your own list of ' + count(old) + '. Go ahead?')) return;
    madeUp = [];
    if (home === 'mine') card = withCard({ source: 'TYPED IN THE APP' });
    home = 'mine';
    keepCard();
    renderCard();
    A.changed();
    A.toast(was.home === 'project' && was.kept ? 'Kept as your prices on this device, in place of the list you had.' : 'Kept as your prices on this device.', 'Undo', function () { cardBack(was); });
  });

  function count(c) { var n = Object.keys(c.items).length; return n + (n === 1 ? ' item' : ' items'); }
  $('card-own').addEventListener('click', function () {
    var was = cardNow();
    myCard();
    renderCard();
    A.changed();
    A.toast('This quote now uses your own prices.', 'Undo', function () { cardBack(was); });
  });

  /* The price list, item by item. */
  var editingItem = null;
  function renderItems() {
    var body = $('items').tBodies[0];
    body.textContent = '';
    A.text('items-title', card && P.isSample(card) ? 'Sample price list' : 'Price list');
    (card ? P.list(card) : []).forEach(function (item) {
      var code = item.code, tr = el('tr'), name = el('td');
      name.appendChild(el('span', '', item.description));
      name.appendChild(el('small', '', code));
      tr.appendChild(name);
      tr.appendChild(el('td', '', unitName(item.unit)));
      ['material_cents', 'labour_cents', 'equipment_cents'].forEach(function (k) { tr.appendChild(el('td', 'r', X.money(item[k]))); });
      tr.appendChild(el('td', 'r', X.tidy(X.mul(item.waste_factor, X.q(100)), 2) + '%'));
      tr.appendChild(el('td', 'r', X.cmp(item.order_multiple, X.ZERO) ? X.tidy(item.order_multiple, 3) : 'any'));
      var acts = el('td', 'r'), edit = el('button', 'link', 'Edit'), gone = el('button', 'link', 'Remove');
      edit.setAttribute('aria-label', 'Edit ' + item.description);
      gone.setAttribute('aria-label', 'Remove ' + item.description);
      edit.addEventListener('click', function () { editItem(code); });
      gone.addEventListener('click', function () {
        var items = {};
        Object.keys(card.items).forEach(function (c) { if (c !== code) items[c] = card.items[c]; });
        if (!Object.keys(items).length) { A.toast('A price list needs at least one item.'); return; }
        var was = cardNow();
        if (editingItem === code) { editingItem = ''; $('item-form').hidden = true; }
        edited(withCard({ items: items }));
        renderItems();
        A.toast(item.description + ' removed.', 'Undo', function () { cardBack(was); });
      });
      acts.appendChild(edit);
      acts.appendChild(gone);
      tr.appendChild(acts);
      body.appendChild(tr);
    });
  }
  function editItem(code) {
    var form = $('item-form'), f = form.elements, item = code && card.items[code];
    editingItem = code || '';
    form.hidden = false;
    A.text('item-form-title', item ? 'Edit item' : 'New item');
    A.text('item-error', '');
    if (!f.unit.options.length) ['ea', 'lf', 'ft', 'm', 'sqft', 'm2', 'cuft', 'cy', 'm3', 'kg', 'lb', 'ton', 't', 'sqyd'].forEach(function (u) { f.unit.appendChild(new Option(unitName(u), u)); });
    f.code.value = item ? item.code : '';
    f.description.value = item ? item.description : '';
    f.unit.value = item ? item.unit : 'ea';
    f.material.value = item ? X.money(item.material_cents, true) : '';
    f.labour.value = item ? X.money(item.labour_cents, true) : '';
    f.equipment.value = item ? X.money(item.equipment_cents, true) : '';
    f.waste.value = f.waste.dataset.was = item ? X.tidy(X.mul(item.waste_factor, X.q(100)), 4, true) : '';
    f.min.value = item && X.cmp(item.min_billable_qty, X.ZERO) ? X.tidy(item.min_billable_qty, 6, true) : '';
    f.multiple.value = item ? (X.cmp(item.order_multiple, X.ZERO) ? X.tidy(item.order_multiple, 6, true) : '') : '1';
    form.scrollIntoView({ block: 'nearest' });
    (item ? f.material : f.code).focus();
  }
  $('item-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = this.elements;
    if (editingItem && !card.items[editingItem]) editingItem = '';   // removed meanwhile, so it goes back in as new
    var money = function (v) { return v.trim() || '0'; };
    var code = f.code.value.trim().toUpperCase().replace(/\s+/g, '_');
    if (code !== editingItem && card.items[code]) { A.text('item-error', 'There is already an item with that code.'); f.code.focus(); return; }
    var raw = { code: code, description: f.description.value.trim(), unit: f.unit.value, material_dollars: money(f.material.value), labour_dollars: money(f.labour.value),
      equipment_dollars: money(f.equipment.value), min_billable_qty: f.min.value.trim() || '0', order_multiple: f.multiple.value.trim() || '0' };
    /* Waste nobody touched is kept as it is, even where typing it would look like a slip. */
    if (editingItem && f.waste.value === f.waste.dataset.was) raw.waste_factor = P.rawItem(card.items[editingItem]).waste_factor; else raw.waste_percent = f.waste.value.trim();
    var got = P.checkItem(raw);
    if (got.error) {
      A.text('item-error', got.error);
      var bad = { material_dollars: 'material', labour_dollars: 'labour', equipment_dollars: 'equipment', waste_percent: 'waste', min_billable_qty: 'min', order_multiple: 'multiple' }[got.field] || got.field;
      if (f[bad]) f[bad].focus();
      return;
    }
    var items = {}, put = false;
    Object.keys(card.items).forEach(function (c) { if (c === editingItem) { items[code] = got.item; put = true; } else items[c] = card.items[c]; });
    if (!put) items[code] = got.item;
    if (editingItem && editingItem !== code) doc.lines.forEach(function (l) { if (l.code === editingItem) l.code = code; if (l.per && l.per.item === editingItem) l.per.item = code; });
    edited(withCard({ items: items, order: P.list(card).map(function (i) { return i.code === editingItem ? code : i.code; }).concat(code) }));
    $('item-form').hidden = true;
    renderItems();
  });
  $('item-cancel').addEventListener('click', function () { $('item-form').hidden = true; });
  $('item-add').addEventListener('click', function () { editItem(''); });
  $('card-items').addEventListener('click', function () { if (!card) return; renderItems(); $('items-dialog').showModal(); });
  $('card-csv').addEventListener('click', function () { A.save('price-list.csv', P.cardToCsv(card), 'text/csv'); });
  $('card-json').addEventListener('click', function () { A.save('price-list.json', P.serializeCard(card), 'application/json'); });
  $('card-forget').addEventListener('click', function () {
    if (home !== 'sample' && !window.confirm('Remove your price list, tax and markup from this device?')) return;
    var was = cardNow();
    drop('qe-card');
    drop('qe-card-rates');
    madeUp = RATES.slice();
    card = sampleCard;
    home = 'sample';
    cardLost = false;
    cardFault = '';
    $('item-form').hidden = true;
    renderCard();
    renderItems();
    A.changed();
    A.toast('Your prices are gone from this device. Sample prices are back.', 'Undo', function () { cardBack(was); });
  });
  Array.prototype.forEach.call(document.querySelectorAll('dialog'), function (d) {
    d.querySelector('[data-close]').addEventListener('click', function () { d.close(); });
    /* Only a press that began outside closes it, not the end of a drag. */
    var began = null;
    d.addEventListener('pointerdown', function (e) { began = e.target; });
    d.addEventListener('click', function (e) { if (e.target === d && began === d) d.close(); });
  });

  /* ---- Recipes ------------------------------------------------------------------------ */

  function applyRecipe(template) {
    bind(false);
    var all = T.fromTemplate(template, sources, state.current), here = doc.lines.slice(), changed = [], waits = 0;
    /* Nothing by that name anywhere yet, so any sheet will do: a set opens on
     * its cover, and the slab is on a later page. Once one floor has it, a line
     * asked for on another floor waits for that floor. */
    all.forEach(function (l) { if (!l.source && l.role && state.pages > 1 && !finds(l, pagesAll()).length) delete l.page; });
    /* Each line already here answers for one in the recipe. First those that say
     * exactly the same, then those someone has since adjusted. */
    function answered(lines, test, then) {
      return lines.filter(function (l) {
        for (var i = 0; i < here.length; i++) if (test(l, here[i])) { then(l, here.splice(i, 1)[0]); return false; }
        return true;
      });
    }
    var lines = answered(all, function (l, h) { return same(l) === same(h); }, function (l) { if (!l.source) waits++; });
    lines = answered(lines, function (l, h) { return l.code === h.code && goal(l) === goal(h); }, function (l) { changed.push(l.code); });
    lines.forEach(function (l) { l.id = id(); own(l); });
    doc.lines = doc.lines.concat(lines);
    A.changed();
    return { added: lines.map(function (l) { return l.id; }), here: all.length - lines.length, changed: changed, waits: waits, merged: all.merged };
  }
  function goal(l) { return l.source || 'wants ' + (l.wanted || '') + ' on ' + l.page; }
  function pagesAll() { var all = []; for (var i = 0; i < state.pages; i++) all.push(i); return all; }
  /* What a waiting line could mean, looking only at these sheets. */
  function finds(l, pages) { return pages.map(function (p) { return T.find(l.role, l.wanted, sources, p); }).filter(Boolean); }
  /* Two lines that would order the same thing for the same reason. */
  function same(l) {
    return JSON.stringify([l.code, tidyName(l.batch).toLowerCase(), goal(l), l.times, l.by, l.per && [l.per.count, l.per.amount, l.per.unit], l.note || '']);
  }
  /* Recipe lines still waiting for a measurement take it once it is there. */
  function bind(tracedOnly) {
    var n = 0;
    doc.lines.forEach(function (l) {
      if (l.source || !l.role) return;
      /* On the sheet it was meant for, not whichever happens to be showing. */
      var hits = finds(l, l.page === undefined ? pagesAll() : [l.page]), key = hits.length === 1 ? hits[0] : '';
      if (!key || tracedOnly && key.indexOf('hand:') !== 0) return;
      l.source = key;
      delete l.wanted;
      delete l.role;
      delete l.page;
      n++;
    });
    return n;
  }
  $('recipe-save').addEventListener('click', function () {
    if (!doc.lines.length) { A.toast('Add some materials first.'); return; }
    if (keep('qe-recipe', JSON.stringify(T.toTemplate(doc.lines, sources)))) {
      var vague = doc.lines.filter(function (l) { return /^hand:/.test(l.source) && sources.some(function (s) { return s.key === l.source && !s.role; }); }).map(function (l) { return sources.filter(function (s) { return s.key === l.source; })[0].label; });
      vague = vague.filter(function (w, i) { return vague.indexOf(w) === i; });
      A.toast(vague.length ? 'Saved. ' + vague.slice(0, 3).join(', ') + (vague.length > 3 ? ' and ' + (vague.length - 3) + ' more' : '') + ' cannot be matched on the next drawing: give each a name that says what it is, then save again.'
        : 'Saved. On the next drawing, trace the same things with the same names and use it there.');
    }
  });
  $('recipe-apply').addEventListener('click', function () {
    var saved = A.store('qe-recipe'), t = null;
    try { t = saved && T.parseTemplate(saved); } catch (err) { trouble('Your saved recipe could not be read.', err); return; }
    if (!t && card && P.isSample(card)) t = sampleRecipe;
    if (!t) { A.toast('No recipe yet. Fill in one drawing, then press Save as my recipe.'); return; }
    var did = null;
    try { did = applyRecipe(t); } catch (err) { trouble('That recipe could not be used.', err); return; }
    var n = did.added.length;
    var more = did.changed.length ? ' ' + did.changed.slice(0, 3).join(', ') + (did.changed.length > 3 ? ' and ' + (did.changed.length - 3) + ' more' : '') + ' already here with different numbers, so left alone.' : '';
    if (did.merged) more += ' The recipe came from more than one sheet, so what they repeat was added once.';
    if (!n && did.waits) { A.toast('Nothing added: these lines are already here, waiting for their measurements. They fill in when you trace them. For another floor, press this again after that.' + more); return; }
    if (!n) { A.toast('Nothing added: all ' + did.here + ' materials are already here.' + more); return; }
    var twins = did.here - did.changed.length;
    A.toast(n + (n === 1 ? ' material' : ' materials') + ' added.' + (twins ? ' ' + twins + (twins === 1 ? ' was' : ' were') + ' already here.' : '') + more, 'Undo', function () {
      doc.lines = doc.lines.filter(function (l) { return did.added.indexOf(l.id) < 0; });
      A.changed();
    });
  });

  /* ---- Customer and terms --------------------------------------------------------------- */

  var details = document.querySelectorAll('[data-detail]');
  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function renderDetails() {
    Array.prototype.forEach.call(details, function (i) { i.value = doc.details[i.dataset.detail] || ''; });
  }
  Array.prototype.forEach.call(details, function (i) {
    i.addEventListener('change', function () {
      var k = i.dataset.detail, v = i.value.trim();
      if (k === 'validDays' && v && !/^[1-9]\d{0,2}$/.test(v)) { A.toast('Type a number of days, like 30.'); i.value = doc.details[k] || ''; return; }
      doc.details[k] = v;
      if (!cleared && k === 'company') keep('qe-company', v);
      if (!cleared && k === 'contact') keep('qe-company-contact', v);
      A.changed();
    });
    /* Kept while it is typed, so closing the page does not lose it. */
    i.addEventListener('input', function () {
      if (i.dataset.detail === 'validDays') return;
      doc.details[i.dataset.detail] = i.value.trim();
      if (!cleared && i.dataset.detail === 'company') keep('qe-company', i.value.trim());
      if (!cleared && i.dataset.detail === 'contact') keep('qe-company-contact', i.value.trim());
      saveSoon();
    });
  });

  /* ---- The paper quote -------------------------------------------------------------------- */

  function until(date, days) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    if (!m || !/^[1-9]\d{0,2}$/.test(days || '')) return '';
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + Number(days)));
    return isNaN(d) ? '' : d.toISOString().slice(0, 10);
  }
  function renderPaper() {
    var paper = $('paper'), d = doc.details, sample = P.isSample(card);
    paper.textContent = '';
    if (sample) paper.appendChild(el('p', 'paper-sample', 'Sample prices. Not a real quote.'));
    var head = el('header');
    if (d.company) head.appendChild(el('p', 'paper-from', d.company));
    if (d.contact) head.appendChild(el('p', 'paper-contact', d.contact));
    head.appendChild(el('h1', '', 'Quote'));
    var facts = el('dl');
    [['Quote no.', d.number], ['Date', d.date], ['Good until', until(d.date, d.validDays)], ['Customer', d.customer], ['Project', d.project],
      ['Drawing', doc.file.name + (state.pages > 1 ? ' (' + state.pages + ' sheets)' : '')]].forEach(function (f) {
      if (!f[1]) return;
      facts.appendChild(el('dt', '', f[0]));
      facts.appendChild(el('dd', '', f[1]));
    });
    head.appendChild(facts);
    paper.appendChild(head);
    var table = el('table'), h = el('tr');
    ['Material', 'Quantity', 'Price'].forEach(function (w, i) { h.appendChild(el('th', i ? 'r' : '', w)); });
    table.appendChild(el('thead')).appendChild(h);
    result.batches.forEach(function (b) {
      var body = el('tbody'), top = el('tr', 'paper-batch');
      top.appendChild(el('td', '', b.name));
      top.appendChild(el('td'));
      top.appendChild(el('td', 'r', dollars(b.sell_cents)));
      body.appendChild(top);
      result.lines.forEach(function (l) {
        if (l.batch !== b.name) return;
        var tr = el('tr');
        tr.appendChild(el('td', '', l.description));
        tr.appendChild(el('td', 'r', amountOf(l.billable, l.unit)));
        tr.appendChild(el('td'));
        body.appendChild(tr);
      });
      table.appendChild(body);
    });
    var foot = el('tbody', 'paper-sums');
    [['Before tax', result.subtotal_cents], ['Tax ' + X.tidy(X.mul(result.tax_rate, X.q(100)), 3) + '%', result.tax_cents]]
      .concat(result.rounding_cents !== 0n ? [['Rounding', result.rounding_cents]] : [])
      .concat([['Total, ' + result.currency, result.total_cents]]).forEach(function (f, i, all) {
        var tr = el('tr', i === all.length - 1 ? 'grand' : '');
        tr.appendChild(el('td', '', f[0]));
        tr.appendChild(el('td'));
        tr.appendChild(el('td', 'r', dollars(f[1])));
        foot.appendChild(tr);
      });
    table.appendChild(foot);
    paper.appendChild(table);
    var terms = el('section');
    terms.appendChild(el('h2', '', 'What this covers'));
    var list = el('ul');
    [doc.basis === 'material' ? 'Supply of materials only. Installation is not included.' : 'Supply and installation.']
      .concat(result.notes, sample ? ['Prices are samples and are not an offer.'] : [])
      .forEach(function (w) { list.appendChild(el('li', '', w)); });
    terms.appendChild(list);
    if (d.notes) terms.appendChild(el('p', 'paper-notes', d.notes));
    paper.appendChild(terms);
  }

  var title = document.title;
  A.hooks.print = function (on) {
    /* A box still being typed in counts before the paper is made. */
    var at = document.activeElement;
    if (on && at && /^(INPUT|TEXTAREA)$/.test(at.tagName)) at.blur();
    var quote = on && state.tab === 'quote' && !!result;
    /* Browsers offer the page's title as the name of the PDF. */
    if (quote) document.title = ['Quote', doc.details.number, doc.details.customer, doc.details.project].filter(Boolean).join(' ').slice(0, 120);
    else document.title = title;
    document.body.dataset.print = quote ? 'quote' : '';
    if (quote) renderPaper();
    return quote;
  };
  function ready() {
    if (result) return true;
    A.toast(problems.length ? 'Not yet. ' + problems[0].words : 'There is no total to print yet.');
    return false;
  }
  $('quote-print').addEventListener('click', function () {
    if (!ready()) return;
    if (!doc.details.customer) $('details-box').open = true;
    window.print();
  });

  $('quote-csv').addEventListener('click', function () {
    if (!ready()) return;
    var plain = function (q, n) { return X.tidy(q, n === undefined ? 4 : n, true); }, cents = function (c) { return X.money(c, true); }, d = doc.details;
    var rows = [['Order list'], ['Drawing', doc.file.name], ['Customer', d.customer || ''], ['Project', d.project || ''], ['Quote no.', d.number || ''], ['Date', d.date || ''],
      ['Price list', card.source], ['Quoted as', doc.basis === 'material' ? 'Supply only' : 'Supply and install'], [],
      ['Delivery', 'Code', 'Material', 'Needed', 'Waste %', 'Order', 'Unit', 'Unit cost', 'Cost']];
    result.lines.forEach(function (l) {
      rows.push([l.batch, l.code, l.description, plain(l.net), plain(X.mul(l.waste, X.q(100)), 2), plain(l.billable), unitName(l.unit), cents(l.unit_rate_cents), cents(l.line_cents)]);
    });
    /* The total is rounded once, from exact amounts, so the column can be a cent out. */
    var gap = result.lines.reduce(function (left, l) { return left - l.line_cents; }, result.direct_cents - result.mobilization_cents);
    rows.push([], ['Fixed charge', cents(result.mobilization_cents)]);
    if (gap !== 0n) rows.push(['Cents from rounding each line', cents(gap)]);
    rows.push(['Direct cost', cents(result.direct_cents)], ['Overhead', cents(result.overhead_cents)], ['Profit', cents(result.profit_cents)],
      ['Before tax', cents(result.subtotal_cents)], ['Tax', cents(result.tax_cents)], ['Rounding', cents(result.rounding_cents)], ['Total ' + result.currency, cents(result.total_cents)], [],
      ['Price by delivery, markup included']);
    result.batches.forEach(function (b) { rows.push([b.name, cents(b.sell_cents)]); });
    rows.push([], ['How each quantity was worked out'], ['Delivery', 'Code', 'Measurement', 'How it was got', 'Working', 'Note']);
    doc.lines.forEach(function (l) { rows.push([batchOf(l), l.code, l.source === 'typed' ? 'Typed in' : sources.filter(function (s) { return s.key === l.source; }).map(function (s) { return (state.pages > 1 ? s.name + ': ' : '') + s.label; })[0], solved[l.id].how, solved[l.id].steps.join('  '), l.note || '']); });
    rows.push([]);
    result.notes.forEach(function (n) { rows.push(['Condition', n]); });
    A.save(A.stem().replace(/-sheet-\d+$/, '') + '-order-list.csv', '\ufeff' + rows.map(function (r) { return r.map(A.csvCell).join(','); }).join('\r\n') + '\r\n', 'text/csv');
  });

  /* ---- Keeping the work --------------------------------------------------------------------- */

  function keep(key, value) {
    try { localStorage.setItem(key, value); return true; } catch (err) { broken = true; saved(); return false; }
  }
  function drop(key) { try { localStorage.removeItem(key); } catch (err) { /* nothing was kept */ } }

  function project(withPrices, slim) {
    var prices = withPrices && card ? P.serializeCard(card) : '';
    /* A supplier's whole catalogue would not open again, so a long list goes
     * into the file as the items this quote uses. */
    if (slim && prices.length > 1e6) {
      var items = {}, all = Object.keys(card.items);
      doc.lines.forEach(function (l) { [l.code, l.per && l.per.item].forEach(function (c) { if (c && card.items[c]) items[c] = card.items[c]; }); });
      if (!Object.keys(items).length) items[all[0]] = card.items[all[0]];
      slim.used = Object.keys(items).length;
      prices = P.serializeCard(withCard({ items: items, order: all.filter(function (c) { return items[c]; }) }));
    }
    return T.serializeProject({ file: { name: doc.file.name, hash: doc.file.hash, pages: state.pages }, sheets: doc.sheets, lines: doc.lines, details: doc.details,
      basis: doc.basis, card: prices ? JSON.parse(prices) : null, savedAt: new Date().toISOString() });
  }
  function touched() {
    var d = doc.details;
    return doc.lines.length > 0 || doc.basis !== 'material' || ['customer', 'project', 'number', 'notes'].some(function (k) { return d[k]; }) ||
      Object.keys(doc.sheets).some(function (i) { var s = doc.sheets[i]; return s.groups.length || s.scale || s.walls || s.weight; });
  }
  var timer = 0;
  function saveSoon() { clearTimeout(timer); timer = setTimeout(saveNow, 400); }
  function saveNow() {
    clearTimeout(timer);
    timer = 0;
    if (state.sample || !doc.file.hash) { saved(); return; }
    if (cleared || elsewhere) { unkept = true; saved(); return; }
    var key = 'qe-work-' + doc.file.hash, there = A.store(key);
    /* Someone else, most likely another tab, has written here since. */
    if (there !== null && there !== stored) { elsewhere = unkept = true; saved(); return; }
    broken = unkept = false;
    if (!touched()) { drop(key); stored = null; saved(); return; }
    var body = '';
    try { body = project(home === 'project'); } catch (err) { broken = true; saved(); trouble('Your work could not be kept.', err); return; }
    if (keep(key, body)) stored = body; else unkept = true;
    saved();
  }
  var warned = false;
  function saved() {
    var bad = (broken || elsewhere || clearedThere && touched()) && !state.sample;
    /* At the top, where it is seen. The line at the bottom is not. */
    var loud = !bad ? '' : clearedThere ? 'Everything kept here was cleared from another tab. This drawing is now only on your screen: press Save project to keep it.' : elsewhere ? 'Not being saved: this drawing was changed in another tab. Reload to get that version, or press Save project to keep this one.'
      : 'Not being saved: this browser will not keep your work. Press Save project before you close the page.';
    if ($('keep-warn').textContent !== loud) A.text('keep-warn', loud);
    $('keep-warn').hidden = !loud;
    if (loud && !warned) A.toast(loud);
    warned = !!loud;
    $('saved').classList.toggle('bad', bad || cardLost);
    A.text('saved', state.sample ? 'This is the sample. Changes to it are not kept.' + (cardLost ? ' Your price list is too large to keep here.' : '')
      : cleared ? 'Not being kept, since you cleared this device. Use Save project to keep it.'
      : elsewhere ? 'This drawing was changed in another tab, so this tab has stopped saving. Reload to get that version, or use Save project to keep this one.'
      : broken ? 'This browser will not keep your work. Use Save project before you close the page.'
      : (touched() ? 'Kept on this device as you work. Open the same PDF again to carry on.' : '') + (cardLost ? ' Your price list is too large to keep here: load it again next time.' : ''));
  }
  A.changed = function () {
    sources = gather();
    var filled = bind(true);
    refresh();
    A.renderHand();
    A.requestDraw();
    saveSoon();
    if (filled) A.toast(filled === 1 ? 'A recipe line was waiting for this. It is filled in.' : filled + ' recipe lines were waiting for this. They are filled in.');
  };
  /* A box counts once it is left. Closing the page is leaving it. */
  var typing = { el: null, was: '' };
  document.addEventListener('focusin', function (e) { typing = { el: e.target, was: e.target.value }; });
  function commit() {
    var at = document.activeElement;
    if (!at || at !== typing.el || !/^(INPUT|TEXTAREA)$/.test(at.tagName) || !at.closest('#lines, #groups, #card-fields, #details-fields')) return;
    if (at.value === typing.was && !at.dataset.half) return;
    typing.was = at.value;
    delete at.dataset.half;
    at.dispatchEvent(new Event('change', { bubbles: true }));
  }
  A.hooks.leaving = function () { commit(); if (timer) saveNow(); };
  window.addEventListener('pagehide', A.hooks.leaving);
  document.addEventListener('visibilitychange', function () { if (document.hidden) A.hooks.leaving(); });
  A.hooks.stay = function () {
    A.hooks.leaving();
    return unkept && touched() && !window.confirm('This browser is not keeping your work on the drawing that is open. Open another one and lose it?\n\nTo keep it, press Cancel, then Save project.');
  };
  window.addEventListener('beforeunload', function (e) { if (unkept && touched()) { e.preventDefault(); e.returnValue = ''; } });
  /* Another tab has saved something. Prices are saved with every edit, so theirs
   * are simply newer. Work on a drawing may differ here, so that is said. */
  window.addEventListener('storage', function (e) {
    if (e.key === 'qe-card' && home !== 'project') {
      myCard();
      renderCard();
      if ($('items-dialog').open) renderItems();
      refresh();
    } else if (e.key === 'qe-work-' + doc.file.hash && !state.sample && !cleared) {
      elsewhere = e.newValue !== stored;   // an Undo there can put back what this tab knows
      if (!elsewhere && unkept) saveSoon();
      saved();
    } else if (e.key === 'qe-cleared' && e.newValue !== null) {
      cleared = clearedThere = true;
      elsewhere = false;
      unkept = touched();
      saved();
    }
  });

  function put(p) {
    /* A trace under way, or an Undo still on offer, belongs to what is replaced. */
    A.hooks.left(true);
    A.hush();
    $('item-form').hidden = true;
    doc.sheets = p.sheets;
    doc.lines = p.lines;
    doc.details = p.details;
    doc.basis = p.basis;
    if (p.card) { card = P.parseCard(JSON.stringify(p.card), 'project.json').card; home = 'project'; }
    doc.lines.forEach(own);   // saved before this was kept with the line
    A.reread();
  }
  function core(p) { return JSON.stringify([p.sheets, p.lines, p.details, p.basis]); }
  /* Opening a project over work on the same drawing: the work steps aside. */
  function instead(p, before) {
    var was = null, prices = { card: card, home: home }, cost = function () { return card ? P.serializeCard(card) : ''; }, old = cost();
    try { was = before && T.parseProject(before); } catch (err) { was = null; }
    var differs = was && core(was) !== core(p);
    put(p);
    if (!was || !differs && cost() === old) { A.toast('Project opened.'); return; }
    keep('qe-work-before', before);
    A.toast(differs ? 'Project opened. It replaced the work you had on this drawing.' : 'Project opened. Its prices replaced the ones in use.', 'Undo', function () {
      put(was);
      if (!was.card) { card = prices.card; home = prices.home; }   // else its own prices came back with it
      renderCard();
      renderDetails();
      A.changed();
    });
  }
  function myCard() {
    var mineToo = A.store('qe-card');
    card = sampleCard;
    home = 'sample';
    madeUp = RATES.slice();
    if (!mineToo) return;
    try { card = P.parseCard(mineToo, 'price-list.json').card; home = 'mine'; madeUp = ownRates(); } catch (err) {
      keep('qe-card-kept', mineToo);   // a later version may be able to read it
      trouble('Your saved prices could not be read.', err);
    }
  }

  A.hooks.opened = function (file) {
    if (home === 'project') myCard();
    A.hush();
    cardFault = '';
    cleared = clearedThere = elsewhere = broken = unkept = warned = false;
    coverIn = {};
    stored = null;
    doc.file = { name: file.name, hash: file.hash, pages: 0 };
    doc.sheets = {};
    doc.lines = [];
    doc.basis = 'material';
    doc.details = { company: A.store('qe-company') || '', contact: A.store('qe-company-contact') || '', date: today(), validDays: '30' };
    openLine = '';
    wantSample = file.sample;
    var kept = file.sample ? null : A.store('qe-work-' + file.hash);
    stored = kept;
    if (waiting && waiting.file.hash === file.hash) {
      instead(waiting, kept);
      waiting = null;
      saveSoon();
    } else if (kept) {
      try { put(T.parseProject(kept)); A.toast('Welcome back. Your work on this drawing is here.'); } catch (err) {
        keep('qe-work-kept-' + file.hash, kept);   // a later version may be able to read it
        trouble('Your earlier work on this drawing could not be read. It has been set aside.', err);
      }
    }
    renderWaiting(!file.sample);
    renderCard();
    renderDetails();
    refresh();
    saved();
  };
  function renderWaiting(other) {
    $('waiting').hidden = !waiting;
    if (!waiting) return;
    A.text('waiting-what', 'Now open the drawing: ' + waiting.file.name);
    A.text('waiting-why', other ? 'The drawing you opened is not the one this project was made from, so its traces would not line up. If the drawing was revised, trace it again and use your recipe.'
      : 'A project file holds your traces, materials and prices. It does not hold the drawing itself.');
    $('waiting-sample').hidden = !sampleButton();
  }
  function sampleButton() { return Array.prototype.filter.call(document.querySelectorAll('[data-sample]'), function (b) { return b.dataset.name === waiting.file.name; })[0]; }
  $('waiting-sample').addEventListener('click', function () { if (waiting && sampleButton()) sampleButton().click(); });
  $('waiting-drop').addEventListener('click', function () { waiting = null; renderWaiting(); });

  A.hooks.sheet = function (page) {
    /* A sheet that proves its own scale has no use for one set by hand, and an
     * old wrong one must not come back later. */
    var s = state.sheets[page], d = doc.sheets[page];
    if (s && s.ok && d && d.scale) d.scale = null;
    if (wantSample && !doc.lines.length && sampleRecipe && P.isSample(card) && state.sheets[0]) {
      wantSample = false;
      sources = gather();
      doc.lines = T.fromTemplate(sampleRecipe, sources, 0);
      doc.lines.forEach(function (l) { l.id = id(); });
    }
    refresh();
    A.renderHand();
  };
  A.hooks.done = refresh;

  $('project-save').addEventListener('click', function () {
    A.hooks.leaving();
    var body = '', slim = { used: 0 };
    try { body = project(true, slim); T.parseProject(body); } catch (err) { trouble('The project was not saved.', err); return; }
    A.save(A.stem().replace(/-sheet-\d+$/, '') + '.qproject.json', body, 'application/json');
    unkept = false;
    A.toast('Saved. It holds your prices, markup, customer details and traces, so send it only to people who may see them.' + (slim.used ? ' Your price list is long, so only the items this quote uses are in it.' : ''));
  });
  function openProject(file) {
    if (file.size > 2e7) { A.toast('That file is too large to be a project.'); return; }
    return file.text().then(function (words) {
      var p = T.parseProject(words);
      if (p.card) P.parseCard(JSON.stringify(p.card), 'project.json');
      if (p.file.hash === doc.file.hash) {
        A.hooks.leaving();
        cleared = clearedThere = false;
        instead(p, touched() ? project(home === 'project') : '');
        renderCard();
        renderDetails();
        A.changed();
        return;
      }
      waiting = p;
      tab('measure');
      renderWaiting();
      $('waiting').scrollIntoView({ block: 'nearest' });
    }).catch(function (err) { trouble('That project was not opened.', err); });
  }
  $('project-open').addEventListener('click', function () { $('project-file').click(); });
  $('project-file').addEventListener('change', function () { if (this.files[0]) openProject(this.files[0]); this.value = ''; });
  A.hooks.file = function (file) {
    var name = (file.name || '').toLowerCase();
    if (/\.csv$/.test(name)) { loadCard(file); return true; }
    if (/\.json$/.test(name)) {
      file.slice(0, 200).text().then(function (start) { if (start.indexOf('q-engine-project') >= 0) openProject(file); else loadCard(file); });
      return true;
    }
    if (/\.(xlsx?|ods|numbers)$/.test(name)) { A.toast('Save the spreadsheet as CSV first, then drop it here.'); return true; }
    if (/\.(dwg|dxf|rvt)$/.test(name)) { A.toast('Plot the drawing to PDF first, then drop it here.'); return true; }
    return false;
  };
  $('clear-all').addEventListener('click', function () {
    if (!window.confirm('Remove your prices, recipe and all saved work from this device? Files you downloaded stay.')) return;
    try { localStorage.setItem('qe-cleared', String(Date.now())); localStorage.removeItem('qe-cleared'); } catch (err) { /* no other tab to tell */ }
    try { Object.keys(localStorage).forEach(function (k) { if (/^qe-(card|recipe|company|work)/.test(k)) localStorage.removeItem(k); }); } catch (err) { /* nothing kept */ }
    clearTimeout(timer);
    timer = 0;
    card = sampleCard;
    home = 'sample';
    cleared = true;
    unkept = clearedThere = false;
    madeUp = RATES.slice();
    cardLost = false;
    cardFault = '';
    renderCard();
    refresh();
    saved();
    A.toast('Everything kept here is gone. What is on screen stays until you close the page or open another drawing. Save project keeps it.');
  });

  /* ---- Tabs ---------------------------------------------------------------------------------- */

  function tab(name) {
    state.tab = name;
    ['measure', 'quote'].forEach(function (t) {
      $('tab-' + t).setAttribute('aria-selected', String(t === name));
      $('tab-' + t).tabIndex = t === name ? 0 : -1;
      $('pane-' + t).hidden = t !== name;
    });
    document.body.dataset.tab = name;
    $('panel').scrollTop = 0;
  }
  A.tab = tab;
  ['measure', 'quote'].forEach(function (t, i, all) {
    $('tab-' + t).addEventListener('click', function () { tab(t); });
    $('tab-' + t).addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      tab(all[1 - i]);
      $('tab-' + all[1 - i]).focus();
    });
  });

  /* ---- Report a problem --------------------------------------------------------------------------- */

  function facts() {
    var out = { app: A.VERSION, browser: navigator.userAgent, window: window.innerWidth + 'x' + window.innerHeight, pages: state.pages, sheets: [] };
    state.sheets.slice(0, 60).forEach(function (s, i) {
      if (!s) return;
      var r = s.report, d = doc.sheets[i], row = { sheet: i + 1, status: r.status, ms: Math.round(s.ms), lines: s.count, turned: s.rot,
        size: s.box.map(function (v) { return Math.round(v); }) };
      if (!s.ok) { row.stage = r.review[0].stage; row.reason = r.review[0].reason; row.found = r.found; }
      if (s.info) { row.typedText = !!s.info.hasText; row.userUnit = s.info.userUnit; row.picture = !!s.wasPictured; }
      if (d) row.byHand = { scale: d.scale ? d.scale.how : 'none', checked: d.scale && d.scale.check ? d.scale.check.ok : null, traces: d.groups.map(function (g) { return g.kind + ' x' + g.shapes.length; }) };
      out.sheets.push(row);
    });
    out.quote = { lines: doc.lines.length, prices: home, total: !!result, waitingOn: problems.length };
    return JSON.stringify(out, null, 1);
  }
  function report() { return ($('report-text').value.trim() || '(nothing written)') + '\n\n' + $('report-facts').textContent + '\n'; }
  $('report-open').addEventListener('click', function () { A.text('report-facts', facts()); $('report-dialog').showModal(); $('report-text').focus(); });
  $('report-copy').addEventListener('click', function () { A.copy(report(), 'Report copied'); });
  $('report-save').addEventListener('click', function () { A.save('q-engine-report.txt', report(), 'text/plain'); });

  /* ---- Start --------------------------------------------------------------------------------------- */

  function sampleFile(name) {
    return fetch(A.asset('samples/' + name)).then(function (r) { if (!r.ok) throw new Error('missing'); return r.text(); });
  }
  tab('measure');
  Promise.all([sampleFile('price-list.json'), sampleFile('recipes.json')]).then(function (got) {
    sampleCard = P.parseCard(got[0], 'price-list.json').card;
    sampleRecipe = JSON.parse(got[1]);
  }).catch(function () { /* the samples are a convenience, not a need */ }).then(function () {
    myCard();
    renderCard();
    renderDetails();
    refresh();
    A.start();
  });
})();
