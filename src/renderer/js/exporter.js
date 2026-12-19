/**
 * VocabExporter — CSV, Anki TSV/Cloze, Printable Dictation Sheet & Importer
 * Zero-dependency vanilla IIFE module exposing window.VocabExporter.
 */
(function (global) {
  'use strict';

  const CSV_HEADERS = [
    '单词',
    '词性',
    '音节',
    '美式音标',
    '英式音标',
    '释义',
    '单元',
    '状态',
    '错拼次数',
    '误拼轮次',
    '上次误拼',
    '稳定性(天)',
    '下次复习'
  ];

  const CATEGORY_LABELS = {
    new: '新词',
    learning: '学习中',
    due: '待复习',
    review: '复习期',
    mastered: '已掌握'
  };

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeInlineText(value) {
    return String(value == null ? '' : value)
      .replace(/[\t\r\n]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function csvCell(value) {
    const str = String(value == null ? '' : value);
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function getCardFromMap(cardsMap, wordId) {
    if (!cardsMap || !wordId) return null;
    if (typeof cardsMap.get === 'function') {
      return cardsMap.get(wordId) || null;
    }
    return cardsMap[wordId] || null;
  }

  function getCategory(card, nowMs) {
    if (global.FSRS && typeof global.FSRS.getCardCategory === 'function') {
      return global.FSRS.getCardCategory(card, nowMs);
    }
    if (!card || !card.state) return 'new';
    if (card.state === 1 || card.state === 3) return 'learning';
    if (card.due <= nowMs) return 'due';
    if ((card.scheduled_days || 0) >= 14) return 'mastered';
    return 'review';
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatDateTime(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '-';
    const d = new Date(ms);
    return (
      d.getFullYear() + '-' +
      pad2(d.getMonth() + 1) + '-' +
      pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' +
      pad2(d.getMinutes())
    );
  }

  function formatUnitLabel(item) {
    const book = sanitizeInlineText(item && item.book);
    const unit = sanitizeInlineText(item && item.unit);
    if (book && unit) return book + ' ' + unit;
    return unit || book || '';
  }

  function formatTags(item) {
    const parts = [];
    const book = sanitizeInlineText(item && item.book).replace(/\s+/g, '_');
    const unit = sanitizeInlineText(item && item.unit).replace(/\s+/g, '_');
    if (book) parts.push(book);
    if (unit) parts.push(unit);
    return parts.join(' ');
  }

  function toCSV(words, cardsMap, nowMs) {
    const list = Array.isArray(words) ? words : [];
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const lines = [CSV_HEADERS.map(csvCell).join(',')];

    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w) continue;
      const card = getCardFromMap(cardsMap, w.id);
      const cat = getCategory(card, now);
      const statusLabel = CATEGORY_LABELS[cat] || cat;
      const phoneticUs = w.phoneticUs || w.phonetic || '';
      const phoneticUk = w.phoneticUk || '';
      const totalErrors = card && Number.isFinite(card.total_errors) ? card.total_errors : 0;
      const errorRounds = card && Number.isFinite(card.error_rounds) ? card.error_rounds : 0;
      const lastWrong = card && typeof card.last_wrong_input === 'string' ? card.last_wrong_input : '';
      const stability =
        card && card.state && Number.isFinite(card.stability) && card.stability > 0
          ? card.stability.toFixed(2)
          : '';
      const nextDue =
        card && card.state && Number.isFinite(card.due)
          ? formatDateTime(card.due)
          : '-';

      const row = [
        w.word || '',
        w.pos || '',
        w.syllables || '',
        phoneticUs,
        phoneticUk,
        w.meaning || '',
        formatUnitLabel(w),
        statusLabel,
        totalErrors,
        errorRounds,
        lastWrong,
        stability,
        nextDue
      ];
      lines.push(row.map(csvCell).join(','));
    }

    return '\uFEFF' + lines.join('\r\n');
  }

  function toAnkiTSV(words, cardsMap) {
    const list = Array.isArray(words) ? words : [];
    const lines = [];

    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w || !w.word) continue;
      const meaning = sanitizeInlineText(w.meaning);
      const pos = sanitizeInlineText(w.pos);
      const front = pos ? sanitizeInlineText(pos + ' ' + meaning) : meaning;

      const backParts = [sanitizeInlineText(w.word)];
      const phonetic = sanitizeInlineText(w.phoneticUs || w.phoneticUk || w.phonetic);
      if (phonetic) backParts.push(phonetic);
      const extra = sanitizeInlineText(w.extra);
      if (extra) backParts.push('（' + extra + '）');
      const back = backParts.join(' ');

      const tags = formatTags(w);
      // cardsMap accepted for API symmetry; keep card errors tag optional only if leech
      const card = getCardFromMap(cardsMap, w.id);
      const fullTags =
        card && global.FSRS && typeof global.FSRS.isLeech === 'function' && global.FSRS.isLeech(card)
          ? (tags ? tags + ' leech' : 'leech')
          : tags;

      lines.push([front, back, fullTags].join('\t'));
    }

    return lines.join('\n');
  }

  function toAnkiClozeTSV(words) {
    const list = Array.isArray(words) ? words : [];
    const lines = [];

    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w || !w.word) continue;
      const wordSafe = sanitizeInlineText(w.word).replace(/\}\}/g, '} }');
      const meaning = sanitizeInlineText(w.meaning);
      const pos = sanitizeInlineText(w.pos);
      const prompt = pos ? pos + ' ' + meaning : meaning;
      const clozeLine = prompt + '：{{c1::' + wordSafe + '}}';
      const tags = formatTags(w);
      lines.push(tags ? clozeLine + '\t' + tags : clozeLine);
    }

    return lines.join('\n');
  }

  function buildFirstLetterHint(word) {
    const str = String(word || '');
    let atWordStart = true;
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (/[a-zA-Z0-9]/.test(ch)) {
        if (atWordStart) {
          out += ch;
          atWordStart = false;
        } else {
          out += ' _';
        }
      } else if (ch === ' ') {
        out += '   ';
        atWordStart = true;
      } else {
        out += ' ' + ch + ' ';
        atWordStart = true;
      }
    }
    return out.trim();
  }

  function toDictationHTML(words, options) {
    const list = Array.isArray(words) ? words.filter((w) => w && w.word) : [];
    const opts = options && typeof options === 'object' ? options : {};
    const title = String(opts.title || '词汇听写纸');
    const mode = opts.mode === 'zh' ? 'zh' : 'en';
    const showHintFirst = Boolean(opts.showHintFirst);
    const includeKey = opts.includeKey !== false;
    const now = new Date();
    const dateStr = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());

    const rowsHtml = list
      .map((w, idx) => {
        const num = idx + 1;
        const unitLabel = formatUnitLabel(w);
        const phonetic = w.phoneticUs || w.phoneticUk || w.phonetic || '';

        if (mode === 'zh') {
          const promptMain = escapeHtml(w.word);
          const metaParts = [];
          if (w.pos) metaParts.push(escapeHtml(w.pos));
          if (phonetic) metaParts.push(escapeHtml(phonetic));
          if (unitLabel) metaParts.push(escapeHtml(unitLabel));
          return (
            '<div class="item">' +
              '<span class="num">' + num + '.</span>' +
              '<div class="prompt">' +
                '<div class="prompt-word">' + promptMain + '</div>' +
                (metaParts.length ? '<div class="prompt-meta">' + metaParts.join(' · ') + '</div>' : '') +
              '</div>' +
              '<div class="blank-wrap"><div class="blank-line"></div></div>' +
            '</div>'
          );
        }

        const promptMeaning = (w.pos ? '<span class="pos">' + escapeHtml(w.pos) + '</span> ' : '') + escapeHtml(w.meaning || '');
        const hintHtml = showHintFirst
          ? '<span class="hint-first">' + escapeHtml(buildFirstLetterHint(w.word)) + '</span>'
          : '';
        const unitHtml = unitLabel ? '<div class="prompt-meta">' + escapeHtml(unitLabel) + '</div>' : '';

        return (
          '<div class="item">' +
            '<span class="num">' + num + '.</span>' +
            '<div class="prompt">' +
              '<div class="prompt-meaning">' + promptMeaning + '</div>' +
              unitHtml +
            '</div>' +
            '<div class="blank-wrap">' +
              hintHtml +
              '<div class="blank-line"></div>' +
            '</div>' +
          '</div>'
        );
      })
      .join('\n');

    let keyHtml = '';
    if (includeKey && list.length > 0) {
      const keyRows = list
        .map((w, idx) => {
          const phonetic = w.phoneticUs || w.phoneticUk || w.phonetic || '';
          return (
            '<tr>' +
              '<td class="k-num">' + (idx + 1) + '</td>' +
              '<td class="k-word">' + escapeHtml(w.word) + '</td>' +
              '<td class="k-phon">' + escapeHtml(phonetic) + '</td>' +
              '<td class="k-pos">' + escapeHtml(w.pos || '') + '</td>' +
              '<td class="k-mean">' + escapeHtml(w.meaning || '') + '</td>' +
            '</tr>'
          );
        })
        .join('\n');

      keyHtml =
        '<section class="answer-key">' +
          '<h2>参考答案（Answer Key）</h2>' +
          '<table class="key-table">' +
            '<thead><tr><th>#</th><th>单词</th><th>音标</th><th>词性</th><th>释义</th></tr></thead>' +
            '<tbody>' + keyRows + '</tbody>' +
          '</table>' +
        '</section>';
    }

    const modeLabel = mode === 'zh' ? '看英默中' : '看中默英';

    return [
      '<!DOCTYPE html>',
      '<html lang="zh-CN">',
      '<head>',
      '<meta charset="UTF-8" />',
      '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      '<title>' + escapeHtml(title) + '</title>',
      '<style>',
      ':root {',
      '  --text: #18181b;',
      '  --text-secondary: #4b5563;',
      '  --text-muted: #63666a;',
      '  --border: #d4d4ce;',
      '  --primary: #0f766e;',
      '  --surface-subtle: #f4f4f0;',
      '  --font-mono: "JetBrains Mono", "Cascadia Mono", "SF Mono", "Consolas", monospace;',
      '}',
      '* { box-sizing: border-box; }',
      'body {',
      '  margin: 0;',
      '  padding: 28px 32px;',
      '  color: var(--text);',
      '  background: #ffffff;',
      '  font-family: "Inter", "PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;',
      '  font-size: 13px;',
      '  line-height: 1.5;',
      '}',
      '.sheet-header {',
      '  display: flex;',
      '  justify-content: space-between;',
      '  align-items: flex-end;',
      '  gap: 16px;',
      '  padding-bottom: 12px;',
      '  margin-bottom: 18px;',
      '  border-bottom: 2px solid var(--text);',
      '}',
      '.sheet-title { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }',
      '.sheet-sub { margin-top: 4px; font-size: 12px; color: var(--text-muted); }',
      '.student-fields { display: flex; gap: 18px; font-size: 12px; color: var(--text-secondary); white-space: nowrap; }',
      '.student-fields span { display: inline-flex; align-items: baseline; gap: 4px; }',
      '.field-line { display: inline-block; width: 72px; border-bottom: 1px solid var(--text-secondary); height: 14px; }',
      '.items-grid { display: grid; grid-template-columns: 1fr; gap: 0; }',
      '.item {',
      '  display: grid;',
      '  grid-template-columns: 28px 1fr 44%;',
      '  align-items: end;',
      '  gap: 12px;',
      '  padding: 11px 4px;',
      '  border-bottom: 1px dashed var(--border);',
      '  break-inside: avoid;',
      '  page-break-inside: avoid;',
      '}',
      '.num { font-family: var(--font-mono); color: var(--text-muted); font-size: 12px; padding-bottom: 2px; }',
      '.prompt-word { font-family: var(--font-mono); font-size: 15px; font-weight: 600; }',
      '.prompt-meaning { font-size: 13.5px; color: var(--text); }',
      '.prompt-meta { font-size: 11px; color: var(--text-muted); margin-top: 2px; font-family: var(--font-mono); }',
      '.pos { font-family: var(--font-mono); font-size: 11.5px; color: var(--primary); font-weight: 600; }',
      '.blank-wrap { display: flex; flex-direction: column; justify-content: flex-end; min-height: 26px; }',
      '.hint-first { font-family: var(--font-mono); font-size: 12px; letter-spacing: 0.08em; color: var(--text-muted); margin-bottom: 2px; }',
      '.blank-line { border-bottom: 1.5px solid var(--text-secondary); width: 100%; height: 2px; }',
      '.answer-key { margin-top: 32px; padding-top: 18px; border-top: 1px solid var(--border); page-break-before: always; break-before: page; }',
      '.answer-key h2 { margin: 0 0 12px; font-size: 15px; font-weight: 700; }',
      '.key-table { width: 100%; border-collapse: collapse; font-size: 12px; }',
      '.key-table th, .key-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }',
      '.key-table th { background: var(--surface-subtle); font-weight: 600; color: var(--text-secondary); }',
      '.k-num { width: 32px; font-family: var(--font-mono); color: var(--text-muted); }',
      '.k-word { font-family: var(--font-mono); font-weight: 600; }',
      '.k-phon { font-family: var(--font-mono); color: var(--text-muted); font-size: 11.5px; }',
      '.k-pos { font-family: var(--font-mono); color: var(--primary); white-space: nowrap; }',
      '.print-bar { margin-bottom: 16px; display: flex; justify-content: flex-end; }',
      '.print-btn {',
      '  border: 1px solid var(--primary); background: var(--primary); color: #fff;',
      '  padding: 6px 14px; border-radius: 6px; font-size: 12.5px; cursor: pointer;',
      '}',
      '.empty { padding: 28px; text-align: center; color: var(--text-muted); border: 1px dashed var(--border); border-radius: 8px; }',
      '@media print {',
      '  @page { margin: 14mm 12mm; }',
      '  body { padding: 0; font-size: 12px; }',
      '  .print-bar { display: none !important; }',
      '  .key-table th { background: transparent; border-bottom: 1.5px solid var(--text); }',
      '}',
      '</style>',
      '</head>',
      '<body>',
      '<div class="print-bar"><button class="print-btn" onclick="window.print()">打印听写纸</button></div>',
      '<header class="sheet-header">',
      '  <div>',
      '    <h1 class="sheet-title">' + escapeHtml(title) + '</h1>',
      '    <div class="sheet-sub">' + escapeHtml(modeLabel) + ' · 共 ' + list.length + ' 词 · ' + escapeHtml(dateStr) + '</div>',
      '  </div>',
      '  <div class="student-fields">',
      '    <span>姓名<i class="field-line"></i></span>',
      '    <span>得分<i class="field-line"></i></span>',
      '  </div>',
      '</header>',
      '<main class="items-grid">',
      list.length ? rowsHtml : '<div class="empty">当前没有可听写的词汇</div>',
      '</main>',
      keyHtml,
      '</body>',
      '</html>'
    ].join('\n');
  }

  function parseDelimited(text, delimiter) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"' && field === '') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  const HEADER_MAP = {
    word: 'word',
    '单词': 'word',
    '词汇': 'word',
    term: 'word',
    meaning: 'meaning',
    '释义': 'meaning',
    '中文': 'meaning',
    '中文释义': 'meaning',
    definition: 'meaning',
    pos: 'pos',
    '词性': 'pos',
    phonetic: 'phonetic',
    '音标': 'phonetic',
    phoneticus: 'phoneticUs',
    '美式音标': 'phoneticUs',
    phoneticuk: 'phoneticUk',
    '英式音标': 'phoneticUk',
    extra: 'extra',
    '补充': 'extra',
    '备注': 'extra',
    note: 'extra',
    syllables: 'syllables',
    '音节': 'syllables',
    unit: 'unit',
    '单元': 'unit'
  };

  function detectHeaderMap(row) {
    if (!Array.isArray(row) || row.length === 0) return null;
    const mapped = {};
    let hits = 0;
    for (let i = 0; i < row.length; i++) {
      const key = String(row[i] || '').trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(HEADER_MAP, key)) {
        mapped[HEADER_MAP[key]] = i;
        hits++;
      }
    }
    if (hits >= 2 || (hits === 1 && mapped.word === 0 && row.length <= 2)) {
      return mapped;
    }
    return null;
  }

  function normalizeImportedEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const word = sanitizeInlineText(raw.word);
    if (!word) return null;
    const phoneticUs = sanitizeInlineText(raw.phoneticUs);
    const phoneticUk = sanitizeInlineText(raw.phoneticUk);
    const phonetic = sanitizeInlineText(raw.phonetic || phoneticUs || phoneticUk);
    return {
      word,
      pos: sanitizeInlineText(raw.pos),
      meaning: sanitizeInlineText(raw.meaning),
      phonetic,
      phoneticUk,
      phoneticUs,
      extra: sanitizeInlineText(raw.extra),
      syllables: sanitizeInlineText(raw.syllables),
      unit: sanitizeInlineText(raw.unit) || 'CUSTOM',
      book: 'CUSTOM'
    };
  }

  function parseJsonEntries(text) {
    const parsed = JSON.parse(text);
    let arr = null;
    if (Array.isArray(parsed)) {
      arr = parsed;
    } else if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.words)) arr = parsed.words;
      else if (Array.isArray(parsed.data)) arr = parsed.data;
      else if (Array.isArray(parsed.items)) arr = parsed.items;
      else if (typeof parsed.word === 'string') arr = [parsed];
    }
    if (!arr) return [];
    const results = [];
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      if (typeof item === 'string') {
        const entry = parsePlainLine(item);
        if (entry) results.push(entry);
      } else {
        const entry = normalizeImportedEntry(item);
        if (entry) results.push(entry);
      }
    }
    return results;
  }

  function parsePlainLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed || trimmed.startsWith('#')) return null;

    if (trimmed.indexOf('\t') !== -1) {
      const parts = trimmed.split('\t').map((s) => s.trim());
      return normalizeImportedEntry({
        word: parts[0],
        meaning: parts[1],
        pos: parts[2],
        phonetic: parts[3],
        extra: parts[4],
        unit: parts[5]
      });
    }

    const dashMatch = trimmed.match(/^(.+?)\s+(?:[-–—]+)\s+(.+)$/);
    if (dashMatch) {
      return normalizeImportedEntry({
        word: dashMatch[1],
        meaning: dashMatch[2]
      });
    }

    if (trimmed.indexOf(',') !== -1) {
      const rows = parseDelimited(trimmed, ',');
      if (rows[0]) {
        const parts = rows[0].map((s) => s.trim());
        return normalizeImportedEntry({
          word: parts[0],
          meaning: parts[1],
          pos: parts[2],
          phonetic: parts[3],
          extra: parts[4],
          unit: parts[5]
        });
      }
    }

    const colonMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9\s\-'.]*?)\s*[:：]\s*(.+)$/);
    if (colonMatch) {
      return normalizeImportedEntry({
        word: colonMatch[1],
        meaning: colonMatch[2]
      });
    }

    return normalizeImportedEntry({ word: trimmed, meaning: '' });
  }

  function parseRows(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    let startIdx = 0;
    let headerMap = null;

    while (startIdx < rows.length && rows[startIdx].every((cell) => !String(cell || '').trim())) {
      startIdx++;
    }
    if (startIdx >= rows.length) return [];

    headerMap = detectHeaderMap(rows[startIdx]);
    if (headerMap) startIdx++;

    const results = [];
    for (let i = startIdx; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row.every((cell) => !String(cell || '').trim())) continue;
      if (headerMap) {
        const get = (field) =>
          typeof headerMap[field] === 'number' ? row[headerMap[field]] : '';
        const entry = normalizeImportedEntry({
          word: get('word'),
          pos: get('pos'),
          meaning: get('meaning'),
          phonetic: get('phonetic'),
          phoneticUs: get('phoneticUs'),
          phoneticUk: get('phoneticUk'),
          extra: get('extra'),
          syllables: get('syllables'),
          unit: get('unit')
        });
        if (entry) results.push(entry);
      } else {
        const entry = normalizeImportedEntry({
          word: row[0],
          meaning: row[1],
          pos: row[2],
          phonetic: row[3],
          extra: row[4],
          unit: row[5]
        });
        if (entry) results.push(entry);
      }
    }
    return results;
  }

  function parseImportedWords(text, filename) {
    const clean = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    if (!clean.trim()) return [];

    const ext = String(filename || '').toLowerCase().split('.').pop();
    const trimmed = clean.trim();
    let rawEntries = [];

    const looksLikeJson = ext === 'json' || trimmed.startsWith('[') || trimmed.startsWith('{');
    if (looksLikeJson) {
      try {
        rawEntries = parseJsonEntries(trimmed);
      } catch (_err) {
        if (ext === 'json') return [];
        rawEntries = [];
      }
    }

    if (rawEntries.length === 0) {
      if (ext === 'tsv') {
        rawEntries = parseRows(parseDelimited(clean, '\t'));
      } else if (ext === 'csv') {
        rawEntries = parseRows(parseDelimited(clean, ','));
      } else {
        const lines = clean.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
        if (lines.length === 0) return [];
        const sample = lines.slice(0, 10);
        const tabLines = sample.filter((l) => l.indexOf('\t') !== -1).length;
        const commaLines = sample.filter((l) => l.indexOf(',') !== -1).length;
        const dashLines = sample.filter((l) => /\s+[-–—]+\s+/.test(l)).length;
        const allTabs = tabLines === sample.length;
        const allCommas = commaLines === sample.length && dashLines === 0;
        const firstLineHeader =
          detectHeaderMap(parseDelimited(lines[0], allTabs ? '\t' : ',')[0] || []);

        if (allTabs) {
          rawEntries = parseRows(parseDelimited(lines.join('\n'), '\t'));
        } else if (allCommas || (firstLineHeader && commaLines >= Math.ceil(sample.length / 2) && dashLines === 0)) {
          rawEntries = parseRows(parseDelimited(lines.join('\n'), ','));
        } else {
          for (let i = 0; i < lines.length; i++) {
            const entry = parsePlainLine(lines[i]);
            if (entry) rawEntries.push(entry);
          }
        }
      }
    }

    const seen = new Set();
    const deduped = [];
    for (let i = 0; i < rawEntries.length; i++) {
      const entry = rawEntries[i];
      if (!entry || !entry.word) continue;
      const key = entry.word.toLowerCase();
      if (seen.has(key)) continue;
      // Defensive guard against stray header row surviving plain-line mode
      if (
        (key === 'word' || key === '单词') &&
        (!entry.meaning || /^(meaning|释义|中文释义|definition)$/i.test(entry.meaning))
      ) {
        continue;
      }
      seen.add(key);
      deduped.push(entry);
    }

    return deduped;
  }

  function downloadText(filename, content, mimeType, filters) {
    const safeName = String(filename || 'export.txt');
    const text = String(content == null ? '' : content);

    if (global.DesktopAPI && typeof global.DesktopAPI.exportFile === 'function') {
      try {
        return Promise.resolve(
          global.DesktopAPI.exportFile({
            defaultName: safeName,
            content: text,
            filters: Array.isArray(filters) ? filters : undefined
          })
        ).catch((err) => ({
          ok: false,
          error: (err && err.message) || String(err)
        }));
      } catch (err) {
        return Promise.resolve({
          ok: false,
          error: (err && err.message) || String(err)
        });
      }
    }

    return new Promise((resolve) => {
      try {
        const type = mimeType || 'text/plain;charset=utf-8';
        const blob = new Blob([text], { type });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = safeName;
        link.style.display = 'none';
        const body = global.document && global.document.body;
        if (!body) {
          URL.revokeObjectURL(url);
          resolve({ ok: false, error: 'Document body unavailable' });
          return;
        }
        body.appendChild(link);
        link.click();
        body.removeChild(link);
        setTimeout(() => {
          try {
            URL.revokeObjectURL(url);
          } catch (_e) {
            // ignore
          }
        }, 1000);
        resolve({ ok: true, filePath: safeName });
      } catch (err) {
        resolve({
          ok: false,
          error: (err && err.message) || String(err)
        });
      }
    });
  }

  global.VocabExporter = {
    toCSV,
    toAnkiTSV,
    toAnkiClozeTSV,
    toDictationHTML,
    parseImportedWords,
    downloadText
  };
})(window);
