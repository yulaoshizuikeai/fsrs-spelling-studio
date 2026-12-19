/**
 * VocabAnalytics — Heatmap, Forecast SVG, Forgetting Curve SVG, Error Hotspots & Retention
 * Zero-dependency vanilla IIFE module exposing window.VocabAnalytics.
 */
(function (global) {
  'use strict';

  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const FSRS5_FACTOR = 19 / 81;
  const FSRS5_DECAY = -0.5;

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function localDateKey(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function localMidnightMs(ms) {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function getCardFromMap(cardsMap, wordId) {
    if (!cardsMap || !wordId) return null;
    if (typeof cardsMap.get === 'function') {
      return cardsMap.get(wordId) || null;
    }
    return cardsMap[wordId] || null;
  }

  function isCardLeech(card) {
    if (!card) return false;
    if (global.FSRS && typeof global.FSRS.isLeech === 'function') {
      return Boolean(global.FSRS.isLeech(card));
    }
    const rounds = Number.isFinite(card.error_rounds) ? card.error_rounds : 0;
    const totalErrors = Number.isFinite(card.total_errors) ? card.total_errors : 0;
    const lapses = Number.isFinite(card.lapses) ? card.lapses : 0;
    return rounds >= 5 || totalErrors >= 10 || lapses >= 4;
  }

  function renderHeatmap(containerEl, history, days) {
    if (!containerEl) return;
    const span = clamp(parseInt(days, 10) || 28, 7, 366);
    const hist = history && typeof history === 'object' ? history : {};
    const now = new Date();
    const doc = containerEl.ownerDocument || global.document;

    containerEl.innerHTML = '';
    if (containerEl.setAttribute) {
      containerEl.setAttribute('data-days', String(span));
    }
    if (containerEl.style) {
      if (span <= 28) {
        containerEl.style.gridTemplateColumns = 'repeat(14, minmax(0, 1fr))';
        containerEl.style.gap = '5px';
      } else if (span <= 90) {
        containerEl.style.gridTemplateColumns = 'repeat(18, minmax(0, 1fr))';
        containerEl.style.gap = '4px';
      } else {
        containerEl.style.gridTemplateColumns = 'repeat(30, minmax(0, 1fr))';
        containerEl.style.gap = '3px';
      }
    }

    const frag = doc && doc.createDocumentFragment ? doc.createDocumentFragment() : null;
    for (let i = span - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const dateStr = localDateKey(d);
      const entry = hist[dateStr];
      const reps = entry && Number.isFinite(entry.reps) ? entry.reps : 0;
      const newCount = entry && Number.isFinite(entry.newCount) ? entry.newCount : 0;

      let levelClass = '';
      if (reps >= 40) levelClass = 'lv4';
      else if (reps >= 20) levelClass = 'lv3';
      else if (reps >= 8) levelClass = 'lv2';
      else if (reps > 0) levelClass = 'lv1';

      const cell = doc.createElement('div');
      cell.className = levelClass ? 'heat-cell ' + levelClass : 'heat-cell';
      cell.title = dateStr + '：复习 ' + reps + ' 次 · 新词 ' + newCount + ' 个';
      if (cell.setAttribute) {
        cell.setAttribute('data-date', dateStr);
        cell.setAttribute('data-reps', String(reps));
        cell.setAttribute('data-new', String(newCount));
      }
      if (frag) frag.appendChild(cell);
      else containerEl.appendChild(cell);
    }
    if (frag) containerEl.appendChild(frag);
  }

  function calendarDayDiff(targetMs, todayStartDate) {
    const t = new Date(targetMs);
    const targetMid = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
    const todayMid = Date.UTC(
      todayStartDate.getFullYear(),
      todayStartDate.getMonth(),
      todayStartDate.getDate()
    );
    return Math.round((targetMid - todayMid) / MS_PER_DAY);
  }

  function renderForecastSVG(containerEl, words, cardsMap, nowMs, days) {
    if (!containerEl) return;
    const span = clamp(parseInt(days, 10) || 7, 1, 90);
    const list = Array.isArray(words) ? words : [];
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const todayDate = new Date(now);
    const buckets = new Array(span).fill(0);

    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w) continue;
      const card = getCardFromMap(cardsMap, w.id);
      if (!card || !card.state || card.state === 0 || !Number.isFinite(card.due)) continue;
      const diffDays = calendarDayDiff(card.due, todayDate);
      const bucketIdx = diffDays <= 0 ? 0 : diffDays;
      if (bucketIdx >= 0 && bucketIdx < span) {
        buckets[bucketIdx]++;
      }
    }

    const maxVal = Math.max(1, ...buckets);
    const chartH = 112;
    const padX = 12;
    const padTop = 22;
    const padBottom = 26;
    const totalW = 500;
    const plotW = totalW - padX * 2;
    const step = plotW / span;
    const barW = Math.max(6, Math.min(48, step * 0.68));
    const totalH = chartH + padTop + padBottom;
    const labelStep = span <= 10 ? 1 : span <= 18 ? 2 : 5;

    const parts = [
      '<svg viewBox="0 0 ' + totalW + ' ' + totalH + '" role="img" aria-label="未来 ' + span + ' 天待复习预测" style="width:100%;height:auto;display:block;">',
      '<line x1="' + padX + '" y1="' + (padTop + chartH) + '" x2="' + (totalW - padX) + '" y2="' + (padTop + chartH) + '" stroke="var(--border)" stroke-width="1" />'
    ];

    for (let i = 0; i < span; i++) {
      const val = buckets[i];
      const h = val === 0 ? 3 : Math.max(5, Math.round((val / maxVal) * chartH));
      const x = padX + i * step + (step - barW) / 2;
      const cx = x + barW / 2;
      const y = padTop + chartH - h;
      const fill = i === 0 ? 'var(--bad)' : 'var(--primary)';
      const opacity = val === 0 ? '0.18' : '0.88';
      const rx = barW >= 16 ? 5 : 2;
      const label = i === 0 ? '今天' : '+' + i + (span <= 14 ? '天' : '');
      const fullDate = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate() + i);
      const tooltip = escapeHtml(localDateKey(fullDate) + '（' + label + '）：' + val + ' 词');

      parts.push(
        '<g>' +
          '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h + '" rx="' + rx + '" fill="' + fill + '" opacity="' + opacity + '">' +
            '<title>' + tooltip + '</title>' +
          '</rect>'
      );

      if (span <= 14 || val > 0) {
        if (span <= 14 || val === maxVal || i === 0 || i % labelStep === 0) {
          parts.push(
            '<text x="' + cx.toFixed(1) + '" y="' + (y - 5).toFixed(1) + '" text-anchor="middle" font-size="10.5" fill="var(--text-secondary)" font-family="var(--font-mono)">' +
              val +
            '</text>'
          );
        }
      }

      if (i === 0 || i === span - 1 || i % labelStep === 0) {
        if (i !== span - 1 || span <= 10 || (span - 1) % labelStep >= Math.ceil(labelStep / 2)) {
          parts.push(
            '<text x="' + cx.toFixed(1) + '" y="' + (padTop + chartH + 17) + '" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">' +
              escapeHtml(label) +
            '</text>'
          );
        }
      }

      parts.push('</g>');
    }

    parts.push('</svg>');
    containerEl.innerHTML = parts.join('');
  }

  function resolveCurveParams(options) {
    const w = options && Array.isArray(options.weights) ? options.weights : null;
    if (w && w.length >= 21 && Number.isFinite(w[20]) && w[20] > 0) {
      const decay = -w[20];
      const factor = Math.pow(0.9, 1 / decay) - 1;
      if (Number.isFinite(factor) && factor > 0) {
        return { decay, factor };
      }
    }
    return { decay: FSRS5_DECAY, factor: FSRS5_FACTOR };
  }

  function fallbackForgettingPoints(stability, maxDays, options) {
    const s = Math.max(0.1, stability);
    const { decay, factor } = resolveCurveParams(options);
    const steps = 40;
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const day = (maxDays * i) / steps;
      const r = Math.pow(1 + factor * (day / s), decay);
      pts.push({ day: Number(day.toFixed(2)), r: Number(r.toFixed(4)) });
    }
    return pts;
  }

  function optimalIntervalForRetention(stability, desiredRetention, options) {
    const ret = clamp(desiredRetention || 0.9, 0.7, 0.99);
    const s = Math.max(0.1, stability);
    const { decay, factor } = resolveCurveParams(options);
    return (s / factor) * (Math.pow(ret, 1 / decay) - 1);
  }

  function renderForgettingCurveSVG(containerEl, stability, desiredRetention, options) {
    if (!containerEl) return;
    const s = Number(stability);
    const targetR = clamp(Number.isFinite(desiredRetention) ? desiredRetention : 0.9, 0.7, 0.99);
    const totalW = 500;
    const totalH = 166;

    if (!Number.isFinite(s) || s <= 0) {
      containerEl.innerHTML =
        '<svg viewBox="0 0 ' + totalW + ' ' + totalH + '" role="img" aria-label="遗忘曲线" style="width:100%;height:auto;display:block;">' +
          '<rect x="1" y="1" width="' + (totalW - 2) + '" height="' + (totalH - 2) + '" rx="8" fill="var(--surface-subtle)" stroke="var(--border)" stroke-dasharray="4 4" />' +
          '<text x="' + (totalW / 2) + '" y="' + (totalH / 2 + 4) + '" text-anchor="middle" font-size="12" fill="var(--text-muted)">暂无复习稳定度数据，完成复习后自动绘制遗忘曲线</text>' +
        '</svg>';
      return;
    }

    const optDay = optimalIntervalForRetention(s, targetR, options);
    const maxDays = clamp(Math.ceil(Math.max(optDay * 2.2, s * 1.4, 7)), 7, 365);
    const rawPoints =
      global.FSRS && typeof global.FSRS.getForgettingCurvePoints === 'function'
        ? global.FSRS.getForgettingCurvePoints(s, maxDays, options)
        : fallbackForgettingPoints(s, maxDays, options);

    const points =
      Array.isArray(rawPoints) && rawPoints.length >= 2
        ? rawPoints
        : fallbackForgettingPoints(s, maxDays, options);

    const padLeft = 40;
    const padRight = 18;
    const padTop = 26;
    const padBottom = 28;
    const plotW = totalW - padLeft - padRight;
    const plotH = totalH - padTop - padBottom;

    const toX = (d) => padLeft + (clamp(d, 0, maxDays) / maxDays) * plotW;
    const toY = (r) => padTop + (1 - clamp(r, 0, 1)) * plotH;

    const lineCoords = points.map((p) => toX(p.day).toFixed(1) + ',' + toY(p.r).toFixed(1)).join(' ');
    const areaCoords =
      padLeft.toFixed(1) + ',' + (padTop + plotH).toFixed(1) + ' ' +
      lineCoords + ' ' +
      toX(points[points.length - 1].day).toFixed(1) + ',' + (padTop + plotH).toFixed(1);

    const targetY = toY(targetR);
    const optClamped = clamp(optDay, 0, maxDays);
    const optX = toX(optClamped);
    const optDayDisplay = Math.max(1, Math.round(optDay));

    const yTicks = [1.0, 0.75, 0.5, 0.25, 0];
    const gridParts = yTicks.map((tv) => {
      const y = toY(tv);
      return (
        '<line x1="' + padLeft + '" y1="' + y.toFixed(1) + '" x2="' + (totalW - padRight) + '" y2="' + y.toFixed(1) + '" stroke="var(--border)" stroke-width="1" opacity="0.65" />' +
        '<text x="' + (padLeft - 6) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" font-size="10" fill="var(--text-muted)" font-family="var(--font-mono)">' +
          Math.round(tv * 100) + '%' +
        '</text>'
      );
    });

    const xTickCount = 4;
    const xTicks = [];
    for (let i = 0; i <= xTickCount; i++) {
      const dayVal = Math.round((maxDays * i) / xTickCount);
      const x = toX(dayVal);
      xTicks.push(
        '<text x="' + x.toFixed(1) + '" y="' + (padTop + plotH + 17) + '" text-anchor="middle" font-size="10" fill="var(--text-muted)" font-family="var(--font-mono)">' +
          dayVal + 'd' +
        '</text>'
      );
    }

    const summaryText =
      'S = ' + s.toFixed(1) + ' 天 · 目标保持率 ' + Math.round(targetR * 100) + '% · 最佳复习第 ' + optDayDisplay + ' 天';

    containerEl.innerHTML = [
      '<svg viewBox="0 0 ' + totalW + ' ' + totalH + '" role="img" aria-label="FSRS 遗忘曲线 ' + escapeHtml(summaryText) + '" style="width:100%;height:auto;display:block;">',
      '<text x="' + padLeft + '" y="14" font-size="11" fill="var(--text-secondary)" font-family="var(--font-mono)">' + escapeHtml(summaryText) + '</text>',
      gridParts.join(''),
      xTicks.join(''),
      '<polygon points="' + areaCoords + '" fill="var(--primary)" opacity="0.11" />',
      '<line x1="' + padLeft + '" y1="' + targetY.toFixed(1) + '" x2="' + (totalW - padRight) + '" y2="' + targetY.toFixed(1) + '" stroke="var(--warn)" stroke-width="1.3" stroke-dasharray="5 4" />',
      '<text x="' + (totalW - padRight - 2) + '" y="' + (targetY - 4).toFixed(1) + '" text-anchor="end" font-size="9.5" fill="var(--warn)" font-family="var(--font-mono)">R=' + Math.round(targetR * 100) + '%</text>',
      '<polyline fill="none" stroke="var(--primary)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" points="' + lineCoords + '" />',
      '<line x1="' + optX.toFixed(1) + '" y1="' + targetY.toFixed(1) + '" x2="' + optX.toFixed(1) + '" y2="' + (padTop + plotH).toFixed(1) + '" stroke="var(--good)" stroke-width="1.2" stroke-dasharray="3 3" />',
      '<circle cx="' + optX.toFixed(1) + '" cy="' + targetY.toFixed(1) + '" r="4.5" fill="var(--good)" stroke="var(--surface, #fff)" stroke-width="1.5">' +
        '<title>建议复习时间：第 ' + optDayDisplay + ' 天（R ≈ ' + Math.round(targetR * 100) + '%）</title>' +
      '</circle>',
      '<text x="' + clamp(optX, padLeft + 24, totalW - padRight - 28).toFixed(1) + '" y="' + (padTop + plotH - 5).toFixed(1) + '" text-anchor="middle" font-size="10" fill="var(--good)" font-family="var(--font-mono)">t*=' + optDayDisplay + 'd</text>',
      '</svg>'
    ].join('');
  }

  function extractEditableChars(word) {
    const str = String(word || '');
    const chars = [];
    for (let i = 0; i < str.length; i++) {
      if (/[a-zA-Z0-9]/.test(str[i])) chars.push(str[i]);
    }
    return chars;
  }

  function computeErrorHotspots(words, cardsMap) {
    const list = Array.isArray(words) ? words : [];
    const leeches = [];
    const slotBucket = new Map();
    let totalErrorKeys = 0;
    let totalErrorRounds = 0;

    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w || !w.id) continue;
      const card = getCardFromMap(cardsMap, w.id);
      if (!card) continue;

      const totalErrors = Number.isFinite(card.total_errors) ? card.total_errors : 0;
      const errorRounds = Number.isFinite(card.error_rounds) ? card.error_rounds : 0;
      const lapses = Number.isFinite(card.lapses) ? card.lapses : 0;
      const severity = errorRounds * 3 + totalErrors + lapses * 5;

      totalErrorKeys += totalErrors;
      totalErrorRounds += errorRounds;

      if (severity <= 0) continue;

      const errorPositions =
        card.error_positions && typeof card.error_positions === 'object'
          ? card.error_positions
          : {};

      const editable = extractEditableChars(w.word);
      const posKeys = Object.keys(errorPositions);
      for (let j = 0; j < posKeys.length; j++) {
        const idx = parseInt(posKeys[j], 10);
        const count = Number(errorPositions[posKeys[j]]) || 0;
        if (!Number.isFinite(idx) || idx < 0 || count <= 0) continue;
        const ch = (editable[idx] || '?').toLowerCase();
        const key = idx + ':' + ch;
        let agg = slotBucket.get(key);
        if (!agg) {
          agg = { pos: idx, displayPos: idx + 1, char: ch, count: 0, examples: [] };
          slotBucket.set(key, agg);
        }
        agg.count += count;
        if (agg.examples.length < 3 && agg.examples.indexOf(w.word) === -1) {
          agg.examples.push(w.word);
        }
      }

      leeches.push({
        id: w.id,
        word: w.word,
        pos: w.pos || '',
        meaning: w.meaning || '',
        unit: w.unit || '',
        book: w.book || '',
        isLeech: isCardLeech(card),
        totalErrors,
        errorRounds,
        lapses,
        severity,
        errorPositions,
        lastWrongInput: typeof card.last_wrong_input === 'string' ? card.last_wrong_input : '',
        errorResolved: Boolean(card.error_resolved)
      });
    }

    leeches.sort((a, b) => {
      if (b.severity !== a.severity) return b.severity - a.severity;
      if (b.totalErrors !== a.totalErrors) return b.totalErrors - a.totalErrors;
      return String(a.word || '').localeCompare(String(b.word || ''));
    });

    const topTrickySlots = Array.from(slotBucket.values())
      .sort((a, b) => b.count - a.count || a.pos - b.pos)
      .slice(0, 10);

    return {
      leeches,
      totalErrorKeys,
      totalErrorRounds,
      topTrickySlots
    };
  }

  function formatErrorWordWithHighlights(word, errorPositions) {
    const str = String(word == null ? '' : word);
    const posMap = errorPositions && typeof errorPositions === 'object' ? errorPositions : null;
    if (!posMap) return escapeHtml(str);

    let out = '';
    let targetIdx = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (/[a-zA-Z0-9]/.test(ch)) {
        const count = Number(posMap[targetIdx] || posMap[String(targetIdx)] || 0);
        if (count > 0) {
          const level = count >= 4 ? '3' : count >= 2 ? '2' : '1';
          out +=
            '<span class="err-pos-hit" data-level="' + level + '" title="错拼 ' + count + ' 次">' +
            escapeHtml(ch) +
            '</span>';
        } else {
          out += escapeHtml(ch);
        }
        targetIdx++;
      } else {
        out += escapeHtml(ch);
      }
    }
    return out;
  }

  function computeTrueRetentionSummary(revlog, days, nowMs) {
    const span = Number.isFinite(days) && days > 0 ? days : 30;
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const list = Array.isArray(revlog) ? revlog : [];

    if (global.FSRS && typeof global.FSRS.computeTrueRetention === 'function') {
      return global.FSRS.computeTrueRetention(list, span, now);
    }

    const cutoff = localMidnightMs(now) - (span - 1) * MS_PER_DAY;
    let total = 0;
    let passed = 0;

    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (!entry || typeof entry !== 'object') continue;
      const ts = Number.isFinite(entry.ts)
        ? entry.ts
        : Number.isFinite(entry.timestamp)
          ? entry.timestamp
          : Number.isFinite(entry.time)
            ? entry.time
            : null;
      if (ts !== null && ts < cutoff) continue;

      const isReview =
        typeof entry.prevState === 'number'
          ? entry.prevState === 2
          : entry.state === 2;
      if (!isReview) continue;

      total++;
      if ((entry.rating || 0) >= 2) passed++;
    }

    return {
      total,
      passed,
      rate: total > 0 ? passed / total : null
    };
  }

  global.VocabAnalytics = {
    renderHeatmap,
    renderForecastSVG,
    renderForgettingCurveSVG,
    computeErrorHotspots,
    formatErrorWordWithHighlights,
    computeTrueRetentionSummary
  };
})(window);
