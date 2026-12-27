/* pricing.js: a price list, and quotes that are right to the cent.
 *
 * Quantities and rates are QExact fractions, money is whole cents as BigInt.
 * The rules are those of blueprint-quote-engine's rate_card.py and
 * quote_engine.py; tools/quote_parity.py holds the two together. Anything
 * missing or unclear stops the quote with a reason and no total. */
var QPricing = (function () {
  'use strict';

  var X = typeof QExact !== 'undefined' ? QExact : require('./exact.js');

  var UNITS = ['m', 'm2', 'm3', 'ft', 'lf', 'sqft', 'cuft', 'cy', 'ea', 'kg', 'lb', 't', 'ton', 'sqyd'];
  var ROUNDING = ['half_up_cent', 'ceil_cent', 'ceil_dollar'];
  var CARD_KEYS = ['schema_version', 'source', 'currency', 'tax_rate', 'overhead_rate', 'profit_rate',
    'mobilization_cents', 'rounding', 'items'];
  var ITEM_KEYS = ['code', 'description', 'unit', 'material_cents', 'labour_cents', 'equipment_cents',
    'waste_factor', 'min_billable_qty', 'order_multiple'];
  var CSV_KEYS = ['code', 'description', 'unit', 'material_dollars', 'labour_dollars', 'equipment_dollars',
    'waste_factor', 'min_billable_qty', 'order_multiple'];
  var MONEY = ['material', 'labour', 'equipment'];
  var MAX_TEXT = 5000000, MAX_DIGITS = 30;
  var TWO = X.q(2);
  /* Amounts with bottoms longer than this come from a damaged file, and adding
   * them up would hang the page. Real ones need about a tenth of it. */
  var LONGEST = 1n << 2000n;

  /* What people call these things in a spreadsheet, for the app's own loader. */
  var ALSO = { ea: 'each pc pcs piece pieces unit units sheet sheets roll rolls bag bags box boxes pail pails bundle bundles', lf: 'linft linealft lnft linearft linearfoot linearfeet', ft: 'foot feet', sqft: 'sf ft2 sqfeet squarefeet squarefoot squareft',
    cuft: 'cf ft3 cubicfeet cubicfoot', cy: 'cuyd yd3 cubicyard cubicyards', m: 'metre metres meter meters lm', m2: 'sqm squaremetre squaremetres squaremeter squaremeters',
    m3: 'cum cubicmetre cubicmetres cubicmeter cubicmeters', kg: 'kgs kilogram kilograms', lb: 'lbs pound pounds', t: 'tonne tonnes metricton metrictons',
    ton: 'tons shortton shorttons uston ustons', sqyd: 'sy sqyds yd2 squareyard squareyards' };
  var HEADS = { material: 'material_dollars', price: 'material_dollars', unitprice: 'material_dollars', labordollars: 'labour_dollars', labour: 'labour_dollars', labor: 'labour_dollars',
    equipment: 'equipment_dollars', waste: 'waste_factor', itemcode: 'code', sku: 'code' };

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function fail(message) { throw new Error(message); }
  function show(v) {
    var s = typeof v === 'string' ? v : v === null || v === undefined ? 'nothing' : typeof v === 'object' ? 'a list or group' : String(v);
    return '"' + (s.length > 40 ? s.slice(0, 40) + '...' : s) + '"';
  }
  /* Trims what Python's strip() trims. A hidden byte-order mark inside a value
   * would read differently there, and a letter that was lost on the way here
   * would make the saved price list unreadable, so both are refused. */
  var BROKEN = /[\ufeff\ufffd\0\p{Cs}]/u;
  function strip(s, where) {
    if (BROKEN.test(s)) fail(where + ' contains a character that cannot be read. Delete it and type the value again.');
    return s.replace(/^[\s\x1c-\x1f\x85]+/, '').replace(/[\s\x1c-\x1f\x85]+$/, '');
  }

  /* ---- Reading single values --------------------------------------------- */

  function readText(v, where) {
    if (typeof v !== 'string') fail(where + ' must be text in quotes, not ' + show(v) + '.');
    return strip(v, where);
  }
  function readCode(v, where) {
    if (!v) fail(where + ' has no code. Give it a short code such as DRYWALL_4X8.');
    if (!/^[A-Z0-9_.-]{2,64}$/.test(v)) {
      fail(where + ' has the code ' + show(v) + '. Use 2 to 64 characters: capital letters, digits, dash, dot or underscore, no spaces.');
    }
    return v;
  }
  function readUnit(v, where) {
    var u = v.toLowerCase();
    if (UNITS.indexOf(u) < 0) fail(where + ' has the unit ' + show(v) + '. Use one of: ' + UNITS.join(', ') + '.');
    return u;
  }
  function readDescription(v, where) {
    if (!v) fail(where + ' has no description. Add a few words saying what it is.');
    if (v.length > 500) fail(where + ' has a description over 500 characters. Shorten it.');
    return v;
  }
  function readNumber(v, where, max, maxWords) {
    var f = null;
    if (typeof v === 'bigint') f = v >= 0n && v.toString().length <= MAX_DIGITS ? X.q(v) : null;
    else if (typeof v === 'string') f = X.parse(strip(v, where));
    if (!f) fail(where + ' is ' + show(v) + '. Use a plain number such as "0.05", with at most 6 decimals and no minus sign.');
    if (max && X.cmp(f, max) > 0) fail(where + ' is ' + show(v) + ', which is more than ' + maxWords + '. Write 5% as 0.05.');
    return f;
  }
  function readCents(v, where) {
    if (typeof v !== 'bigint') {
      fail(where + ' is ' + show(v) + '. Write it as a whole number of cents without quotes: $12.50 is 1250.');
    }
    if (v < 0n) fail(where + ' is negative (' + v + '). Prices cannot be below zero.');
    if (v.toString().length > MAX_DIGITS) fail(where + ' is too large to be a price.');
    return v;
  }
  /* '12.50', '$1,200.50'. Commas count only as proper thousands separators. */
  function readDollars(v, where) {
    var s = strip(v, where), m = /^\$? ?(?=\.?[0-9])((?:[1-9][0-9]{0,2}(?:,[0-9]{3})+|[0-9]*)(?:\.[0-9]{1,2})?)$/.exec(s);
    var f = m && X.parse(m[1].replace(/,/g, ''), 2);
    if (!f) {
      fail(where + (s ? ' is ' + show(v) + '. Write dollars and cents, such as 12.50.' : ' is blank. ' + (/material/.test(where) ? 'Type the price, or 0 if only labour or equipment is charged.' : 'Type 0 if there is none.')));
    }
    return readCents(X.mul(f, X.q(100))[0], where);
  }
  function checkPriced(item, where) {
    if (unitRate(item) <= 0n) fail(where + ' has no price. Put a material, labour or equipment price above zero.');
    return item;
  }

  /* ---- JSON price lists -------------------------------------------------- */

  /* JSON.parse turns 12.5 and 1e3 into floating point and quietly keeps the
   * last of two equal names. This second reading keeps whole numbers exact and
   * refuses the rest. It runs only on text JSON.parse has already accepted. */
  function readJson(text) {
    try { JSON.parse(text); } catch (e) {
      fail('This price list is not readable JSON (' + e.message + '). Export it again, or use a CSV price list.');
    }
    var i = 0;
    function space() { while (i < text.length && ' \t\r\n'.indexOf(text[i]) >= 0) i++; }
    function string() {
      var re = /"[^"\\]*(?:\\[^][^"\\]*)*"/g;
      re.lastIndex = i;
      var s = re.exec(text)[0];
      i += s.length;
      return JSON.parse(s);
    }
    function value(where, depth) {
      space();
      if (depth > 8) fail('This file is nested too deeply to be a price list.');
      var c = text[i], out, key, n;
      if (c === '"') return string();
      if (c === '{') {
        out = Object.create(null);
        for (i++, space(); text[i] !== '}'; space()) {
          if (text[i] === ',') { i++; space(); }
          key = string();
          if (key in out) fail(where + ' has "' + key + '" twice. Delete one of them.');
          space(); i++;
          out[key] = value(where === 'The price list' ? key : where + ', ' + key, depth + 1);
        }
        i++;
        return out;
      }
      if (c === '[') {
        out = [];
        for (i++, space(); text[i] !== ']'; space()) {
          if (text[i] === ',') i++;
          n = out.length + 1;
          out.push(value(where === 'items' ? 'Item ' + n : where + ' ' + n, depth + 1));
        }
        i++;
        return out;
      }
      var re = /true|false|null|-?\d+(\.\d+)?([eE][+-]?\d+)?/g;
      re.lastIndex = i;
      var m = re.exec(text);
      i += m[0].length;
      if (m[1] || m[2]) fail(where + ' is written as ' + m[0] + '. Put quotes around it ("' + m[0] + '"), or write a price in whole cents: $12.50 is 1250.');
      return m[0] === 'true' ? true : m[0] === 'false' ? false : m[0] === 'null' ? null : BigInt(m[0]);
    }
    return value('The price list', 0);
  }

  function isGroup(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  /* A misspelled name would otherwise be ignored and its value lost. */
  function onlyKeys(o, allowed, where) {
    Object.keys(o).forEach(function (k) {
      if (allowed.indexOf(k) < 0) fail(where + ' has "' + k + '", which is not part of a price list. Check the spelling or delete it.');
    });
  }

  function fromJson(text) {
    var raw = readJson(text), needs = [];
    if (!isGroup(raw)) fail('This file is not a price list. It should start with { and hold an "items" list.');
    if (raw.schema_version !== undefined && readText(raw.schema_version, 'schema_version') !== '1.0' || raw.schema_version === undefined) {
      fail('This file is not a version 1.0 price list. It needs "schema_version": "1.0".');
    }
    onlyKeys(raw, CARD_KEYS, 'The price list');
    var card = newCard();
    if (raw.source !== undefined) card.source = readText(raw.source, 'source') || card.source;
    if (raw.currency !== undefined) card.currency = readText(raw.currency, 'currency');
    card.currency = readCurrency(card.currency);
    if (raw.rounding !== undefined) card.rounding = readText(raw.rounding, 'rounding');
    if (ROUNDING.indexOf(card.rounding) < 0) fail('rounding is ' + show(card.rounding) + '. Use one of: ' + ROUNDING.join(', ') + '.');
    if (raw.tax_rate === undefined || raw.tax_rate === null) needs.push('tax_rate');
    else card.tax_rate = readNumber(raw.tax_rate, 'tax_rate', X.ONE, '100%');
    if (raw.overhead_rate !== undefined) card.overhead_rate = readNumber(raw.overhead_rate, 'overhead_rate', TWO, '200%');
    if (raw.profit_rate !== undefined) card.profit_rate = readNumber(raw.profit_rate, 'profit_rate', TWO, '200%');
    if (raw.mobilization_cents !== undefined) card.mobilization_cents = readCents(raw.mobilization_cents, 'mobilization_cents');
    if (!Array.isArray(raw.items) || !raw.items.length) fail('This price list has no items.');
    raw.items.forEach(function (entry, n) {
      var where = 'Item ' + (n + 1);
      if (!isGroup(entry)) fail(where + ' is not a price list item. It should be a group in { }.');
      var code = readCode(entry.code === undefined ? '' : readText(entry.code, where + ', code'), where);
      where += ' (' + code + ')';
      onlyKeys(entry, ITEM_KEYS, where);
      function get(key, blank) { return entry[key] === undefined ? blank : entry[key]; }
      addItem(card, checkPriced({
        code: code,
        description: readDescription(readText(get('description', ''), where + ', description'), where),
        unit: readUnit(readText(get('unit', ''), where + ', unit'), where),
        material_cents: readCents(get('material_cents', 0n), where + ', material_cents'),
        labour_cents: readCents(get('labour_cents', 0n), where + ', labour_cents'),
        equipment_cents: readCents(get('equipment_cents', 0n), where + ', equipment_cents'),
        waste_factor: readNumber(get('waste_factor', '0'), where + ', waste_factor', X.ONE, '100%'),
        min_billable_qty: readNumber(get('min_billable_qty', '0'), where + ', min_billable_qty'),
        order_multiple: readNumber(get('order_multiple', '0'), where + ', order_multiple')
      }, where), where);
    });
    return { card: card, needs: needs };
  }

  function readCurrency(v) {
    if (!/^[A-Za-z]{3}$/.test(v)) fail('currency is ' + show(v) + '. Use the three-letter code, such as CAD or USD.');
    return v.toUpperCase();
  }
  function newCard() {
    return { schema_version: '1.0', source: 'LOCAL_PRIVATE_RATE_CARD', currency: 'CAD', tax_rate: null, overhead_rate: X.ZERO,
      profit_rate: X.ZERO, mobilization_cents: 0n, rounding: 'half_up_cent', items: {}, order: [] };
  }
  function addItem(card, item, where) {
    if (has(card.items, item.code)) fail(where + ' uses a code that is already in the list: ' + item.code + '. Every code must be different.');
    card.items[item.code] = item;
    card.order.push(item.code);
  }

  /* ---- CSV price lists --------------------------------------------------- */

  /* Rows of cells. A quote opens a quoted cell only at its start, so
   * 1/2" drywall needs no quoting. Lines are numbered as a text editor does. */
  function readCsv(text) {
    var rows = [], cells = [], line = 1, start = 1, i = 0, n = text.length;
    function endRow() { rows.push({ line: start, cells: cells }); cells = []; }
    while (i < n) {
      if (!cells.length) start = line;
      var cell = '', c;
      if (text[i] === '"') {
        for (i++; ; i++) {
          if (i >= n) fail('Row ' + start + ' has a quote mark (") that is never closed. Put a second one at the end of that cell.');
          c = text[i];
          if (c === '"') { if (text[i + 1] !== '"') break; i++; }
          else if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line++;
          cell += c;
        }
        i++;
        if (i < n && ',\r\n'.indexOf(text[i]) < 0) fail('Row ' + start + ' has text after a closing quote mark ("). Write an inch mark inside a quoted cell as two quote marks.');
      } else {
        var from = i;
        while (i < n && ',\r\n'.indexOf(text[i]) < 0) i++;
        cell = text.slice(from, i);
      }
      if (cell.length > 10000) fail('Row ' + start + ' has a cell over 10,000 characters. Check for a missing quote mark (").');
      cells.push(cell);
      if (i >= n) break;
      if (text[i] === ',') { i++; if (i >= n) cells.push(''); continue; }
      if (text[i] === '\r' && text[i + 1] === '\n') i++;
      i++; line++;
      /* A lone empty cell is an empty line, which is skipped. */
      if (cells.length === 1 && cells[0] === '') { cells = []; if (!rows.length) endRow(); }
      else endRow();
    }
    if (cells.length > 1 || (cells.length && cells[0] !== '')) endRow();
    return rows;
  }

  /* Excel saves 16 rows at a time and leaves off the last columns when they are
   * blank in all 16, so a whole block of rows can be short. A row that is short
   * by itself has lost a cell, and its prices may be in the wrong columns. */
  function shortBlock(rows, n) {
    var block = rows.slice(n - n % 16, n - n % 16 + 16);
    return n >= 16 && block.length > 1 && block.every(function (r) { return r.cells.length === rows[n].cells.length; });
  }

  /* Reads what a person plainly meant, so the strict reader below can stay
   * strict: Each for ea, 5% for 0.05, a blank labour price for none. A blank
   * material price stays a fault: a missing price must not become free. */
  function loosen(rows) {
    var own = rows[0].cells.slice(), head = own.map(function (h) {
      var k = h.toLowerCase().replace(/\u00b2/g, '2').replace(/[^a-z0-9]+/g, '');
      return CSV_KEYS.filter(function (c) { return c.replace(/_/g, '') === k; })[0] || (has(HEADS, k) ? HEADS[k] : h);
    });
    /* 'Material' heads the price in some lists and the name of the thing in others. */
    if (head.indexOf('description') < 0) own.forEach(function (h, i) { if (/^\s*materials?\s*$/i.test(h) && head.filter(function (k) { return k === 'material_dollars'; }).length > 1) head[i] = 'description'; });
    rows[0].cells = head;
    rows[0].own = own;
    rows.slice(1).forEach(function (r) {
      var full = r.cells.filter(function (v) { return v.trim(); }).length;
      r.blank = !full;                                             // a gap between groups of items
      r.note = full === 1 && r.cells.some(function (v) { return v.trim()[0] === '#'; });
      if (r.blank || r.note) return;
      head.forEach(function (k, i) {
        var v = r.cells[i], s = v === undefined ? '' : v.trim(), m;
        if (v === undefined) return;
        if (k === 'code') { if (s[0] !== '#') r.cells[i] = s.toUpperCase().replace(/\s+/g, '_'); }
        else if (k === 'unit') {
          var u = s.toLowerCase().replace(/\u00b2/g, '2').replace(/\u00b3/g, '3').replace(/[^a-z0-9]+/g, '');
          r.cells[i] = Object.keys(ALSO).filter(function (o) { return o === u || ALSO[o].split(' ').indexOf(u) >= 0; })[0] || v;
        } else if (/^(labour|equipment)_dollars$/.test(k)) { if (/^(\$ ?)?-?$/.test(s)) r.cells[i] = '0'; }
        else if (k === 'waste_factor' && (m = /^((?:\d{1,3}|(?=\.))(?:\.\d{1,4})?) ?%$/.exec(s))) r.cells[i] = X.str(X.div(X.parse(m[1]), X.q(100)));
        else if (/^(min_billable_qty|order_multiple)$/.test(k) && /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(s)) r.cells[i] = s.replace(/,/g, '');
      });
    });
    return ['labour_dollars', 'equipment_dollars', 'waste_factor', 'min_billable_qty'].filter(function (k) { return head.indexOf(k) < 0; });
  }

  function fromCsv(text, name, loose) {
    if (/^"?sep=/i.test(text)) fail('Delete the first line (sep=...), so the file starts with the column names.');
    var first = text.split(/\r\n|\r|\n/, 1)[0];
    [[';', 'semicolons'], ['\t', 'tabs']].forEach(function (s) {
      var parts = first.split(s[0]);
      if (parts.length > 1 && parts.map(function (h) { return h.replace(/["\s]/g, '').toLowerCase(); }).indexOf('code') >= 0 || parts.length > 2 && first.indexOf(',') < 0) {
        fail('This file is separated by ' + s[1] + ', not commas. In your spreadsheet choose Save As, then "CSV UTF-8 (Comma delimited)". ' +
          'If it still uses ' + s[1] + ', your computer writes 12,50 where this app needs 12.50. Set the spreadsheet to English (Canada or United States) and save it again. Do not swap the ' + s[1] + ' for commas by hand: the prices would split in two.');
      }
    });
    var rows = readCsv(text), filled = loose && rows.length ? loosen(rows) : [], head = rows.length ? rows[0].cells : [], at = {}, faults = [];
    head.forEach(function (h, n) {
      if (CSV_KEYS.indexOf(h) < 0) {
        var letters = h.toLowerCase().replace(/[^a-z0-9]+/g, '');
        CSV_KEYS.forEach(function (k) { if (k.replace(/_/g, '') === letters) fail('Rename the column "' + h + '" to ' + k + ', exactly like that.'); });
        return;
      }
      if (has(at, h)) {
        var named = rows[0].own ? [rows[0].own[at[h]], rows[0].own[n]] : [h, h];
        fail(named[0] === named[1] ? 'The column ' + h + ' is there twice. Delete one of them.'
          : 'The columns "' + named[0] + '" and "' + named[1] + '" both read as ' + h + '. Rename or delete one of them.');
      }
      at[h] = n;
    });
    var missing = CSV_KEYS.filter(function (k) { return k !== 'order_multiple' && !has(at, k) && filled.indexOf(k) < 0; });
    if (missing.length) {
      fail('This price list is missing ' + (missing.length > 1 ? 'the columns ' : 'the column ') + missing.join(', ') +
        '. The first row must name the columns: ' + CSV_KEYS.join(',') + ' (order_multiple is optional).');
    }
    var card = newCard();
    card.source = strip((name || '').replace(new RegExp(BROKEN.source, 'gu'), ''), 'The file name') || 'LOCAL_PRIVATE_CSV_RATE_CARD';
    /* Every bad row is named at once: fixing a spreadsheet one message at a time
     * means saving and loading it again for each. */
    rows.forEach(function (row, n) {
      if (!n) return;
      try { read(row, n); } catch (e) { faults.push(e.message); }
    });
    if (faults.length) fail(faults.slice(0, 8).join('\n') + (faults.length > 8 ? '\nand ' + (faults.length - 8) + ' more rows.' : ''));
    if (!card.order.length) fail('This price list has column names but no items under them.');
    return { card: card, needs: ['tax_rate'], filled: filled };

    function read(row, n) {
      var where = 'Row ' + row.line, cells = row.cells;
      function get(key) { var v = has(at, key) ? cells[at[key]] : filled.indexOf(key) >= 0 ? '0' : ''; return v === undefined ? '' : v; }
      if (row.blank) return;
      var code = strip(get('code'), where);
      if (code[0] === '#' && loose && !row.note) fail(where + ' has the code ' + show(code) + '. A row that starts with # is read as a note, not an item. Write the code another way, like ' + show(code.replace(/^#\s*/, 'NO_')) + '.');
      if (code[0] === '#') {
        /* cardToCsv notes where the prices came from, so a sample stays marked. */
        var from = /^#\s*source:\s*(\S.*)$/.exec(code);
        if (from) card.source = from[1];
        return;
      }
      if (!code) {
        MONEY.forEach(function (k) { if (has(at, k + '_dollars') && get(k + '_dollars').trim()) fail(where + ' has a price but no code. Give it a code, or clear the row.'); });
        return;
      }
      readCode(code, where);
      where += ' (' + code + ')';
      if (loose ? cells.length > head.length : cells.slice(head.length).some(function (v) { return v.trim(); })) {
        fail(where + ' has more cells than there are columns. An amount with a comma needs quote marks around it: "1,200.50".');
      }
      if (cells.length < head.length && !shortBlock(rows, n)) {
        fail(where + ' has ' + cells.length + ' cells but there are ' + head.length + ' columns. Fill in the row, with 0 where nothing applies.');
      }
      /* A spreadsheet saves what the cell shows (5%, 1,000 or $ - for zero), so
       * typing the number again changes nothing until the format is changed. */
      function shown(v, read) {
        try { return read(); } catch (e) {
          return fail(e.message + (/[%$,()]|^\s*-\s*$/.test(v) ? ' If the spreadsheet shows it that way by itself, set the column to the General format first.' : ''));
        }
      }
      function dollars(k) {
        var v = get(k + '_dollars');
        return shown(v, function () { return readDollars(v, where + ', ' + k + '_dollars'); });
      }
      function number(k, max, words) {
        var v = get(k) || '0';
        return shown(v, function () { return readNumber(v, where + ', ' + k, max, words); });
      }
      addItem(card, checkPriced({
        code: code,
        description: readDescription(strip(get('description').replace(/^'(?=[=+\-@\t\r])/, ''), where), where),
        unit: readUnit(strip(get('unit'), where), where),
        material_cents: dollars('material'),
        labour_cents: dollars('labour'),
        equipment_cents: dollars('equipment'),
        waste_factor: number('waste_factor', X.ONE, '100%'),
        min_billable_qty: number('min_billable_qty'),
        order_multiple: number('order_multiple')
      }, where), where);
    }
  }

  /* text and file name -> {card, needs}. needs names what the file does not
   * say and the app must ask for. Throws an Error in plain words. With `loose`,
   * a CSV may say Each, 5% or leave labour blank; the rules it ends up under are
   * the same. */
  function parseCard(text, filename, loose) {
    var name = String(filename || '').split(/[\\/]/).pop(), kind = (/\.([a-z0-9]+)$/i.exec(name) || ['', ''])[1].toLowerCase();
    text = String(text);
    if (/^(xlsx?|xlsm|xlsb|ods|numbers)$/.test(kind) || text.slice(0, 2) === 'PK') {
      fail('This is a spreadsheet file. In your spreadsheet choose Save As, then "CSV UTF-8 (Comma delimited)", and open that file.');
    }
    if (text.length > MAX_TEXT) fail('This file is too large to be a price list.');
    if (text[0] === '\ufeff') text = text.slice(1);
    if (!text.trim()) fail('This file is empty.');
    if (text.indexOf('\ufffd') >= 0 || text.indexOf('\0') >= 0) {
      fail('Some letters in this file cannot be read. In your spreadsheet choose Save As, then "CSV UTF-8 (Comma delimited)", and open that file.');
    }
    if (kind && kind !== 'json' && kind !== 'csv' && kind !== 'txt') fail('A price list must be a .csv or .json file. This one is .' + kind + '.');
    return kind === 'json' || (kind !== 'csv' && /^\s*[{[]/.test(text)) ? fromJson(text) : fromCsv(text, name, loose);
  }

  /* ---- Cards ------------------------------------------------------------- */

  /* Items in file order. Objects move codes that look like whole numbers to
   * the front, so card.order remembers; codes added since come last. */
  function list(card) {
    var seen = {}, codes = (card.order || []).concat(Object.keys(card.items));
    return codes.filter(function (c) {
      if (has(seen, c) || !has(card.items, c)) return false;
      return (seen[c] = true);
    }).map(function (c) { return card.items[c]; });
  }
  function unitRate(item) { return item.material_cents + item.labour_cents + item.equipment_cents; }

  /* '0.05' when that is exact, else '1/3'. */
  function numberText(a) { return 1000000n % a[1] === 0n ? X.tidy(a, 6, true) : X.str(a); }

  function serializeCard(card) {
    function pair(k, v) { return JSON.stringify(k) + ': ' + v; }
    function text(v) { return JSON.stringify(v); }
    function num(v) { return text(numberText(v)); }
    var items = list(card).map(function (i) {
      return '    {\n      ' + [pair('code', text(i.code)), pair('description', text(i.description)), pair('unit', text(i.unit)),
        pair('material_cents', i.material_cents), pair('labour_cents', i.labour_cents), pair('equipment_cents', i.equipment_cents),
        pair('waste_factor', num(i.waste_factor)), pair('min_billable_qty', num(i.min_billable_qty)),
        pair('order_multiple', num(i.order_multiple))].join(',\n      ') + '\n    }';
    });
    /* An unset tax rate is written as null: left out, rate_card.py would take it as 0. */
    return '{\n  ' + [pair('schema_version', text(card.schema_version)), pair('source', text(card.source)), pair('currency', text(card.currency)),
      pair('tax_rate', card.tax_rate ? num(card.tax_rate) : 'null'), pair('overhead_rate', num(card.overhead_rate)),
      pair('profit_rate', num(card.profit_rate)), pair('mobilization_cents', card.mobilization_cents), pair('rounding', text(card.rounding)),
      pair('items', '[\n' + items.join(',\n') + '\n  ]')].join(',\n  ') + '\n}\n';
  }

  /* An item as the strings a CSV row or the item editor holds. */
  function rawItem(item) {
    var raw = { code: item.code, description: item.description, unit: item.unit };
    MONEY.forEach(function (k) { raw[k + '_dollars'] = X.money(item[k + '_cents'], true); });
    raw.waste_factor = numberText(item.waste_factor);
    raw.min_billable_qty = numberText(item.min_billable_qty);
    raw.order_multiple = numberText(item.order_multiple);
    return raw;
  }
  /* Starts with a byte-order mark so a spreadsheet reads the accents. */
  function cardToCsv(card) {
    function cell(v) { return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
    var note = CSV_KEYS.map(function (k, n) { return n ? '' : cell('# source: ' + card.source.replace(/[\r\n]+/g, ' ')); });
    return '\ufeff' + [CSV_KEYS, note].concat(list(card).map(function (i) {
      var raw = rawItem(i);
      /* A description a spreadsheet would run as a formula goes out as words. */
      if (/^[=+\-@\t\r]/.test(raw.description)) raw.description = "'" + raw.description;
      return CSV_KEYS.map(function (k) { return cell(raw[k]); });
    })).map(function (r) { return r.join(','); }).join('\r\n') + '\r\n';
  }

  function copy(o) { var out = {}; Object.keys(o).forEach(function (k) { out[k] = o[k]; }); return out; }

  /* 'material' is supply only: labour and equipment come off every item. An
   * item left with no price stays in the list and stops a quote that uses it. */
  function forBasis(card, basis) {
    if (basis !== 'material' && basis !== 'installed') throw new RangeError('basis must be material or installed');
    var out = copy(card);
    out.items = {};
    out.order = list(card).map(function (i) {
      var item = copy(i);
      if (basis === 'material') item.labour_cents = item.equipment_cents = 0n;
      out.items[item.code] = item;
      return item.code;
    });
    return out;
  }

  function trying(field, read) {
    try { return read(); } catch (e) { e.field = field; throw e; }
  }
  /* The whole-number percent people type: 13, 9.975, 5%. */
  function readPercent(v, where, max, maxWords) {
    var s = strip(String(v), where).replace(/ ?%$/, ''), f = s ? X.parse(s) : null;
    if (!f) fail(where + (s ? ' is ' + show(v) + '. Type a percent such as 5.' : ' is blank. Type 0 if there is none.'));
    if (f[0] > 0n && X.cmp(f, X.ONE) < 0) {
      fail(where + ' is ' + show(v) + ', which is less than one percent. Type 13 for 13%.');
    }
    f = X.div(f, X.q(100));
    if (X.cmp(f, max) > 0) fail(where + ' cannot be more than ' + maxWords + '.');
    return f;
  }

  /* What someone typed in the item editor -> {item} or {error, field}. Same
   * names as the CSV columns; waste may come as waste_percent ('5') instead. */
  function checkItem(raw) {
    function text(k) { return raw[k] === undefined || raw[k] === null ? '' : String(raw[k]); }
    try {
      var item = {};
      item.code = trying('code', function () { return readCode(strip(text('code'), 'The code').toUpperCase(), 'This item'); });
      item.description = trying('description', function () { return readDescription(strip(text('description'), 'The description'), 'This item'); });
      item.unit = trying('unit', function () { return readUnit(strip(text('unit'), 'The unit'), 'This item'); });
      MONEY.forEach(function (k) {
        item[k + '_cents'] = trying(k + '_dollars', function () { return readDollars(text(k + '_dollars'), 'The ' + k + ' price'); });
      });
      if (has(raw, 'waste_percent')) {
        item.waste_factor = trying('waste_percent', function () { return readPercent(text('waste_percent') || '0', 'Waste', X.ONE, '100%'); });
      } else {
        item.waste_factor = trying('waste_factor', function () { return readNumber(text('waste_factor') || '0', 'Waste', X.ONE, '100%'); });
      }
      item.min_billable_qty = trying('min_billable_qty', function () { return readNumber(text('min_billable_qty') || '0', 'The minimum order'); });
      item.order_multiple = trying('order_multiple', function () { return readNumber(text('order_multiple') || '0', 'The pack size'); });
      trying('material_dollars', function () { checkPriced(item, 'This item'); });
      return { item: item };
    } catch (e) {
      if (!e.field) throw e;
      return { error: e.message, field: e.field };
    }
  }

  /* Job rates as typed -> {card} (a new card) or {error, field}. Percents for
   * tax, overhead and profit, dollars for mobilization. Names left out keep
   * the card's own value. */
  function withRates(card, raw) {
    var out = copy(card);
    try {
      [['tax', 'tax_rate', 'Tax', X.ONE, '100%'], ['overhead', 'overhead_rate', 'Overhead', TWO, '200%'], ['profit', 'profit_rate', 'Profit', TWO, '200%']]
        .forEach(function (r) {
          if (has(raw, r[0])) out[r[1]] = trying(r[0], function () { return readPercent(raw[r[0]], r[2], r[3], r[4]); });
        });
      if (has(raw, 'mobilization')) {
        out.mobilization_cents = trying('mobilization', function () { return readDollars(String(raw.mobilization), 'The fixed charge'); });
      }
      if (has(raw, 'currency')) out.currency = trying('currency', function () { return readCurrency(strip(String(raw.currency), 'Currency')); });
      return { card: out };
    } catch (e) {
      if (!e.field) throw e;
      return { error: e.message, field: e.field };
    }
  }

  function isSample(card) { return /SYNTHETIC|DO_NOT_BID/.test(card.source); }

  /* ---- Quotes ------------------------------------------------------------ */

  /* Two ways to the same cents. The first adds fractions; the second clears
   * every denominator and works in whole numbers. */
  function gcd(a, b) { while (b) { var t = a % b; a = b; b = t; } return a; }
  function checkerFractions(pairs, tax) {
    var sum = X.ZERO;
    pairs.forEach(function (p) { sum = X.add(sum, X.mul(p[0], X.q(p[1]))); });
    var sub = X.halfUp(sum), taxed = X.halfUp(X.mul(X.q(sub), tax));
    return [sub, taxed, sub + taxed];
  }
  function checkerWhole(pairs, tax) {
    var den = 1n, sum = 0n, i, a, b, t;
    for (i = 0; i < pairs.length; i++) {
      a = den; b = pairs[i][0][1];
      while (b) { t = a % b; a = b; b = t; }
      den = den / a * pairs[i][0][1];
    }
    for (i = 0; i < pairs.length; i++) sum += pairs[i][0][0] * (den / pairs[i][0][1]) * pairs[i][1];
    var sub = (sum * 2n + den) / (den * 2n), taxed = (sub * tax[0] * 2n + tax[1]) / (tax[1] * 2n);
    return [sub, taxed, sub + taxed];
  }
  function agreed(pairs, tax) {
    var a = checkerFractions(pairs, tax), b = checkerWhole(pairs, tax);
    return a.every(function (v, i) { return v === b[i]; }) ? { sub: a[0], tax: a[1], total: a[2] } : null;
  }

  function isFraction(f) {
    return Array.isArray(f) && f.length === 2 && typeof f[0] === 'bigint' && typeof f[1] === 'bigint' && f[1] > 0n;
  }
  function isAmount(f) { return isFraction(f) && f[0] >= 0n; }
  function isCents(v) { return typeof v === 'bigint' && v >= 0n; }
  function goodItem(i) {
    return isCents(i.material_cents) && isCents(i.labour_cents) && isCents(i.equipment_cents) &&
      isAmount(i.waste_factor) && isAmount(i.min_billable_qty) && isAmount(i.order_multiple);
  }
  function goodCard(c) {
    return isAmount(c.overhead_rate) && isAmount(c.profit_rate) && isCents(c.mobilization_cents) && ROUNDING.indexOf(c.rounding) >= 0 &&
      (c.tax_rate === null || c.tax_rate === undefined || isAmount(c.tax_rate));
  }

  /* Up to a whole number of packs; a pack size of 0 means any quantity. */
  function packUp(qty, step) { return step[0] > 0n ? X.mul(step, X.q(X.ceil(X.div(qty, step)))) : qty; }

  /* Splits whole cents in proportion to the weights so the parts add up
   * exactly: everyone gets the whole cents, the largest leftovers one more. */
  function share(cents, weights) {
    var sum = weights.reduce(X.add, X.ZERO), left = cents;
    var parts = weights.map(function (w, i) {
      var exact = X.div(X.mul(X.q(cents), w), sum), whole = exact[0] / exact[1];
      left -= whole;
      return { i: i, whole: whole, rest: X.sub(exact, X.q(whole)) };
    });
    parts.slice().sort(function (a, b) { return X.cmp(b.rest, a.rest) || a.i - b.i; })
      .slice(0, Number(left)).forEach(function (p) { p.whole += 1n; });
    return parts.map(function (p) { return p.whole; });
  }

  /* lines [{code, qty, unit, batch, refs}] -> the priced quote, or a status
   * starting ABSTAIN_ with a reason and no money in it. */
  function quote(lines, card, options) {
    var notes = ((options && options.notes) || []).slice();
    function stop(status, reason, index, extra) {
      var out = { status: status, reason: reason };
      if (index !== undefined) out.line_index = index;
      Object.keys(extra || {}).forEach(function (k) { out[k] = extra[k]; });
      return out;
    }
    if (!card) return stop('ABSTAIN_NO_PRICE_LIST', 'no_price_list');
    if (!goodCard(card)) return stop('ABSTAIN_BAD_PRICE_LIST', 'invalid_rates');
    if (!lines || !lines.length) return stop('ABSTAIN_EMPTY_TAKEOFF', 'zero_verified_lines');

    /* Every line is checked by itself before any are added together, so a bad
     * one cannot hide inside a good one. */
    var pools = [], byKey = {}, i;
    for (i = 0; i < lines.length; i++) {
      var line = lines[i], code = String(line.code === undefined || line.code === null ? '' : line.code).trim();
      if (!has(card.items, code)) return stop('ABSTAIN_UNPRICED_ITEM', 'missing_rate_code:' + code, i, { code: code });
      var item = card.items[code];
      if (!goodItem(item)) return stop('ABSTAIN_BAD_PRICE_LIST', 'invalid_item:' + code, i, { code: code });
      if (unitRate(item) <= 0n) return stop('ABSTAIN_UNPRICED_ITEM', 'zero_unit_rate:' + code, i, { code: code });
      if (line.unit !== undefined && line.unit !== null && String(line.unit).trim().toLowerCase() !== item.unit) {
        return stop('ABSTAIN_UNIT_MISMATCH', code + ':expected_' + item.unit + '_got_' + line.unit, i,
          { code: code, expected: item.unit, unit: String(line.unit) });
      }
      if (!isFraction(line.qty) || line.qty[0] <= 0n) {
        return stop('ABSTAIN_INVALID_QUANTITY', code + ':qty_q must be positive Fraction', i, { code: code });
      }
      var batch = String(line.batch === undefined || line.batch === null ? '' : line.batch).trim(), key = JSON.stringify([batch, code]);
      if (!has(byKey, key)) pools.push(byKey[key] = { item: item, batch: batch, net: X.ZERO, refs: [] });
      byKey[key].net = X.add(byKey[key].net, line.qty);
      if (byKey[key].net[1] > LONGEST) return stop('ABSTAIN_UNWORKABLE', 'fraction_too_long:' + code, i, { code: code });
      if (line.refs) byKey[key].refs = byKey[key].refs.concat(line.refs);
    }
    if (!card.tax_rate) return stop('ABSTAIN_TAX_NOT_SET', 'tax_rate_not_set');

    var pairs = [], batches = [], byName = {};
    var priced = pools.map(function (p) {
      var it = p.item, rate = unitRate(it), needed = X.mul(p.net, X.add(X.ONE, it.waste_factor));
      if (X.cmp(needed, it.min_billable_qty) < 0) needed = X.q(it.min_billable_qty[0], it.min_billable_qty[1]);
      var billable = packUp(needed, it.order_multiple), exact = X.mul(billable, X.q(rate));
      pairs.push([billable, rate]);
      var name = '=' + p.batch;
      if (!has(byName, name)) batches.push(byName[name] = { name: p.batch, direct: X.ZERO, sell_cents: 0n });
      byName[name].direct = X.add(byName[name].direct, exact);
      return { code: it.code, description: it.description, unit: it.unit, batch: p.batch, net: p.net, waste: it.waste_factor,
        billable: billable, rounded_up: X.cmp(billable, needed) !== 0, unit_rate_cents: rate, line_cents: X.halfUp(exact), refs: p.refs };
    });
    if (card.mobilization_cents > 0n) pairs.push([X.ONE, card.mobilization_cents]);

    /* One bottom number for the whole sum, worked out here first so that it can
     * be refused before it grows. */
    var bottom = 1n;
    for (i = 0; i < pairs.length; i++) {
      bottom = bottom / gcd(bottom, pairs[i][0][1]) * pairs[i][0][1];
      if (bottom > LONGEST) return stop('ABSTAIN_UNWORKABLE', 'fraction_too_long');
    }
    var direct = agreed(pairs, X.ZERO);
    if (!direct) return stop('ABSTAIN_DUAL_CHECKER_DRIFT', 'checkers_disagree');
    var overhead = X.halfUp(X.mul(X.q(direct.sub), card.overhead_rate));
    var profit = X.halfUp(X.mul(X.q(direct.sub + overhead), card.profit_rate));
    var last = agreed([[X.ONE, direct.sub], [X.ONE, overhead], [X.ONE, profit]], card.tax_rate);
    if (!last) return stop('ABSTAIN_DUAL_CHECKER_DRIFT', 'checkers_disagree');
    /* Whole cents already, so only ceil_dollar can move the total. */
    var total = card.rounding === 'ceil_dollar' ? X.ceil(X.q(last.total, 100n)) * 100n : last.total;

    share(last.sub, batches.map(function (b) { return b.direct; })).forEach(function (c, n) { batches[n].sell_cents = c; });
    return { status: notes.length ? 'VERIFIED_QUOTE_WITH_CONDITIONS' : 'VERIFIED_EXACT_QUOTE',
      currency: card.currency, source: card.source, rounding: card.rounding, lines: priced, mobilization_cents: card.mobilization_cents,
      direct_cents: direct.sub, overhead_cents: overhead, profit_cents: profit, subtotal_cents: last.sub, tax_rate: card.tax_rate,
      tax_cents: last.tax, rounding_cents: total - last.sub - last.tax, total_cents: total, batches: batches, notes: notes };
  }

  /* What happened and what to do about it, in plain words. */
  function explain(result, card) {
    var item = card && result.code && has(card.items, result.code) ? card.items[result.code] : null;
    var name = item ? item.description + ' (' + item.code + ')' : result.code;
    var line = result.line_index === undefined ? 'A line' : 'Line ' + (result.line_index + 1);
    function unitName(u) { return has(X.UNITS, u) ? X.UNITS[u].name : u; }
    switch (result.status) {
      case 'VERIFIED_EXACT_QUOTE': return { title: 'Quote ready', detail: 'Every line is priced and the total was worked out twice.' };
      case 'VERIFIED_QUOTE_WITH_CONDITIONS': return { title: 'Quote ready, with notes', detail: 'The total is right for these quantities. Read the notes before you send it.' };
      case 'ABSTAIN_NO_PRICE_LIST': return { title: 'No price list yet', detail: 'Open your price list, then the quote can be worked out.' };
      case 'ABSTAIN_BAD_PRICE_LIST': return { title: 'The price list is damaged', detail: (name ? name + ' has a price or quantity that cannot be read. ' : 'One of its rates cannot be read. ') + 'Open the price list again.' };
      case 'ABSTAIN_EMPTY_TAKEOFF': return { title: 'Nothing to price yet', detail: 'Add at least one line to the quote.' };
      case 'ABSTAIN_UNPRICED_ITEM':
        if (!result.code) return { title: 'An item is missing', detail: line + ' has no item. Pick one from your price list.' };
        if (item) return { title: 'An item has no price', detail: line + ' uses ' + name + ', which has no price on this basis. Supply only quotes need a material price. Add one, or take the line out.' };
        return { title: 'An item is not in your price list', detail: line + ' uses ' + result.code + '. Add it to your price list, or pick another item.' };
      case 'ABSTAIN_UNIT_MISMATCH': return { title: 'The units do not match', detail: line + ' measures ' + name + ' in ' + unitName(result.unit) + ', but it is priced by ' + unitName(result.expected) + '. Change the line or the price list so they agree.' };
      case 'ABSTAIN_INVALID_QUANTITY': return { title: 'A quantity is missing', detail: line + ', ' + name + ', needs a quantity above zero.' };
      case 'ABSTAIN_UNWORKABLE': return { title: 'These amounts cannot be added up', detail: 'Some of them have far more digits than any real amount. The project file or price list is probably damaged.' };
      case 'ABSTAIN_TAX_NOT_SET': return { title: 'Set the tax rate', detail: 'Your price list does not say what tax to charge. Type the rate, or 0 if none applies.' };
      case 'ABSTAIN_DUAL_CHECKER_DRIFT': return { title: 'The total could not be confirmed', detail: 'The total is worked out twice and the two did not agree, so it is not shown. Please report this with your project file.' };
      default: return { title: 'No total', detail: 'The quote could not be worked out (' + (result.reason || result.status) + ').' };
    }
  }

  return { UNITS: UNITS, ROUNDING: ROUNDING, parseCard: parseCard, serializeCard: serializeCard, cardToCsv: cardToCsv, list: list, unitRate: unitRate,
    forBasis: forBasis, rawItem: rawItem, checkItem: checkItem, withRates: withRates, quote: quote, explain: explain, isSample: isSample };
})();
if (typeof module !== 'undefined') module.exports = QPricing;
