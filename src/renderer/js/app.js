(function () {
  'use strict';

  const RAW_WORDS = Array.isArray(window.VOCAB_WORDS) ? window.VOCAB_WORDS : [];
  const RAW_WORDS_BY_ID = new Map(RAW_WORDS.map((w) => [w.id, w]));
  const META = window.VOCAB_META || { unitTitles: { B1: {}, B2: {} } };
  const STORE_KEY = 'FSRS_SPELLING_STUDIO_V1';

  const DEFAULT_SETTINGS = {
    theme: 'light',
    soundProfile: 'tactile', // 'tactile' | 'creamy' | 'clicky' | 'silent' | 'off'
    hintMode: 'first', // 'first' | 'full' | 'none'
    syllableMode: 'split', // 'split' | 'after' | 'off'
    accent: 'us',
    autoSpeak: 'after', // 'after' | 'both' | 'before' | 'off'
    autoAdvance: 'off', // 'off' | '900' | '1600'
    strictMode: 'stay', // 'stay' | 'clear'
    desiredRetention: 0.9,
    dailyNewLimit: 25
  };

  let WORDS = RAW_WORDS.slice();
  let WORDS_BY_ID = new Map(WORDS.map((w) => [w.id, w]));

  const SOUND_LABELS = {
    tactile: '茶轴',
    creamy: '红轴',
    clicky: '青轴',
    silent: '静音',
    off: '关'
  };
  const SOUND_ORDER = ['tactile', 'creamy', 'clicky', 'silent', 'off'];
  const SYLLABLE_LABELS = {
    split: '音节 · 分段',
    after: '音节 · 拼后',
    off: '音节 · 关'
  };
  const SYLLABLE_ORDER = ['split', 'after', 'off'];

  let state = {
    book: 'all',        // 'all' | 'B1' | 'B2'
    unit: 'all',        // 'all' | 'U1'..'U6'
    mode: 'fsrs',       // 'fsrs' | 'order' | 'random' | 'errors'
    cards: {},          // wordId -> FSRS card
    deletedIds: [],     // array of deleted wordIds
    wordEdits: {},      // wordId -> { word, pos, meaning, phonetic, extra }
    settings: Object.assign({}, DEFAULT_SETTINGS),
    daily: { date: todayKey(), reps: 0, newCount: 0 },
    history: {},        // 'YYYY-MM-DD' -> { reps, newCount }
    session: null       // { key, queueIds, pointer, correct, attempts, streak }
  };

  // Runtime session state
  let queue = [];
  let pointer = 0;
  let typedChars = [];       // Typed editable characters only
  let editableTargets = [];  // Indices of editable characters in current word
  let currentSlotMap = [];   // Display tokens for current word
  let completedWord = false;
  let peeked = false;
  let peekVisible = false;
  let isErrorFlashing = false;
  let wordErrors = 0;
  let wrongAttemptText = '';
  let sessionCorrect = 0;
  let sessionAttempts = 0;
  let streak = 0;
  let suggestedRating = 3;
  let errorFlashTimer = null;
  let autoAdvanceTimer = null;
  let lastImeToastAt = 0;
  let slotStates = new Map();
  let waitingLearningCount = 0;
  let searchMatches = [];
  let searchSelectedIndex = 0;
  let editTab = 'active'; // 'active' | 'deleted'
  let editDisplayLimit = 80;
  let editingWordId = null;

  const SYL_ONSETS = new Set([
    'bl', 'br', 'ch', 'cl', 'cr', 'dr', 'dw', 'fl', 'fr', 'gh', 'gl', 'gr',
    'kn', 'ph', 'pl', 'pr', 'qu', 'sc', 'sh', 'sk', 'sl', 'sm', 'sn', 'sp',
    'st', 'sw', 'th', 'tr', 'tw', 'wh', 'wr',
    'sch', 'scr', 'shr', 'spl', 'spr', 'squ', 'str', 'thr'
  ]);
  const SYL_TEAMS = new Set([
    'ai', 'au', 'aw', 'ay', 'ea', 'ee', 'ei', 'eu', 'ew', 'ey',
    'ie', 'oa', 'oe', 'oi', 'oo', 'ou', 'ow', 'oy', 'ue', 'ui'
  ]);

  function normalizeSyllableInput(rawStr) {
    return String(rawStr || '')
      .trim()
      .replace(/[•‧・]/g, '·')
      .replace(/\s*·\s*/g, '·')
      .replace(/·{2,}/g, '·')
      .replace(/^·|·$/g, '');
  }

  function autoSyllabifyAlpha(word) {
    if (!/^[a-zA-Z]+$/.test(word) || word.length <= 3) return word;
    const lower = word.toLowerCase();
    const isVowel = (ch) => 'aeiouy'.includes(ch);
    const isPureVowel = (ch) => 'aeiou'.includes(ch);

    // Strip silent trailing -e when checking single-syllable words
    let base = lower;
    if (base.endsWith('e') && !base.endsWith('le') && !/[aeiou]e$/.test(base) && !base.endsWith('ye')) {
      const noE = base.slice(0, -1);
      if (/[aeiouy]/.test(noE)) base = noE;
    } else if (base.endsWith('le') && base.length > 2 && isPureVowel(base[base.length - 3])) {
      base = base.slice(0, -1);
    }
    base = base.replace(/qu([aeiouy])/g, 'q$1');
    let nucleusCount = 0;
    let inV = false;
    for (let i = 0; i < base.length; i++) {
      const v = (i === 0 && base[i] === 'y') ? false : isVowel(base[i]);
      if (v && !inV) {
        nucleusCount++;
        inV = true;
      } else if (!v) {
        inV = false;
      }
    }
    if (nucleusCount <= 1) return word;

    const nuclei = [];
    let i = 0;
    while (i < lower.length) {
      const ch = lower[i];
      if (ch === 'q' && lower[i + 1] === 'u') {
        i += 2;
        continue;
      }
      const v = (i === 0 && ch === 'y') ? false : isVowel(ch);
      if (!v) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < lower.length) {
        const next = lower[j];
        if (j === lower.length - 1 && next === 'e') break;
        if (SYL_TEAMS.has(lower[j - 1] + next)) {
          j++;
        } else {
          break;
        }
      }
      if (i === lower.length - 1 && ch === 'e' && nuclei.length > 0) {
        const prev = lower[i - 1];
        const prev2 = lower[i - 2];
        if (prev === 'l' && prev2 && !isPureVowel(prev2)) {
          nuclei.push([i - 1, i + 1]);
        }
        break;
      }
      nuclei.push([i, j]);
      i = j;
    }
    if (nuclei.length <= 1) return word;

    const splits = [];
    for (let k = 0; k < nuclei.length - 1; k++) {
      const leftEnd = nuclei[k][1];
      const rightStart = nuclei[k + 1][0];
      const gap = rightStart - leftEnd;
      if (gap <= 1) {
        splits.push(gap === 0 ? rightStart : leftEnd);
      } else if (gap === 2) {
        const pair = lower.slice(leftEnd, leftEnd + 2);
        splits.push(SYL_ONSETS.has(pair) && pair[0] !== pair[1] ? leftEnd : leftEnd + 1);
      } else {
        const tail3 = lower.slice(rightStart - 3, rightStart);
        const tail2 = lower.slice(rightStart - 2, rightStart);
        if (gap >= 4 && SYL_ONSETS.has(tail3)) splits.push(rightStart - 3);
        else if (SYL_ONSETS.has(tail2)) splits.push(rightStart - 2);
        else splits.push(rightStart - 1);
      }
    }

    const chunks = [];
    let prev = 0;
    for (const sp of splits) {
      if (sp > prev && sp < word.length) {
        chunks.push(word.slice(prev, sp));
        prev = sp;
      }
    }
    chunks.push(word.slice(prev));
    return chunks.join('·');
  }

  function autoSyllabifyWord(wordStr) {
    return String(wordStr || '')
      .split(/(\s+|-|\.\.\.|')/)
      .map((part) => (/^[a-zA-Z]+$/.test(part) ? autoSyllabifyAlpha(part) : part))
      .join('');
  }

  function getEffectiveSyllables(item) {
    if (!item || !item.word) return '';
    if (typeof item.syllables === 'string' && item.syllables.trim()) {
      const clean = normalizeSyllableInput(item.syllables);
      if (clean && clean.replace(/·/g, '') === item.word) {
        return clean;
      }
    }
    return autoSyllabifyWord(item.word);
  }

  function renderRevealBanner(bannerEl, item) {
    if (!bannerEl || !item) return;
    bannerEl.className = 'hint-banner reveal-word';
    const mode = state.settings.syllableMode || 'split';
    const syl = mode !== 'off' ? getEffectiveSyllables(item) : item.word;
    if (syl && syl.includes('·')) {
      bannerEl.innerHTML = syl
        .split('·')
        .map((chunk) => escapeHtml(chunk))
        .join('<span class="syl-dot" aria-hidden="true">·</span>');
    } else {
      bannerEl.textContent = item.word;
    }
  }

  function rebuildActiveWords() {
    const deletedSet = new Set(Array.isArray(state.deletedIds) ? state.deletedIds : []);
    const edits = state.wordEdits && typeof state.wordEdits === 'object' ? state.wordEdits : {};
    WORDS = [];
    for (let i = 0; i < RAW_WORDS.length; i++) {
      const raw = RAW_WORDS[i];
      if (deletedSet.has(raw.id)) continue;
      const patch = edits[raw.id];
      if (patch && typeof patch === 'object') {
        const nextWord = typeof patch.word === 'string' && patch.word.trim() ? patch.word.trim() : raw.word;
        const merged = Object.assign({}, raw, {
          word: nextWord,
          syllables: typeof patch.syllables === 'string' ? patch.syllables : (raw.syllables || ''),
          pos: typeof patch.pos === 'string' ? patch.pos : raw.pos,
          meaning: typeof patch.meaning === 'string' ? patch.meaning : raw.meaning,
          phonetic: typeof patch.phonetic === 'string' ? patch.phonetic : raw.phonetic,
          extra: typeof patch.extra === 'string' ? patch.extra : raw.extra
        });
        merged.isPhrase = /\s/.test(merged.word);
        WORDS.push(merged);
      } else {
        WORDS.push(raw);
      }
    }
    WORDS_BY_ID = new Map(WORDS.map((w) => [w.id, w]));
  }

  function todayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function isCardDue(card, now) {
    if (window.FSRS && typeof window.FSRS.isCardDue === 'function') {
      return window.FSRS.isCardDue(card, now);
    }
    return Boolean(card && card.state !== 0 && card.due <= now);
  }

  function clearWordTimers() {
    clearTimeout(errorFlashTimer);
    errorFlashTimer = null;
    clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
    isErrorFlashing = false;
  }

  function pauseAutoAdvanceOnModalOpen() {
    clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
  }

  function isAnyModalOpen() {
    return (
      !document.getElementById('stats-modal').classList.contains('hidden') ||
      !document.getElementById('settings-modal').classList.contains('hidden') ||
      !document.getElementById('search-modal').classList.contains('hidden') ||
      !document.getElementById('edit-modal').classList.contains('hidden')
    );
  }

  function closeAllModals(shouldFocus) {
    document.getElementById('stats-modal').classList.add('hidden');
    document.getElementById('settings-modal').classList.add('hidden');
    document.getElementById('search-modal').classList.add('hidden');
    document.getElementById('edit-modal').classList.add('hidden');
    editingWordId = null;
    if (shouldFocus) focusInput();
  }

  function speakWord(word, notifyOnFail) {
    if (!window.SoundEngine || typeof window.SoundEngine.speak !== 'function') return;
    Promise.resolve(window.SoundEngine.speak(word, state.settings.accent))
      .then((ok) => {
        if (ok === false && notifyOnFail) {
          showToast('暂无离线缓存或网络发音失败');
        }
      })
      .catch(() => {
        if (notifyOnFail) {
          showToast('暂无离线缓存或网络发音失败');
        }
      });
  }

  function serializeSlotStates() {
    const obj = {};
    slotStates.forEach((val, idx) => {
      if (val && val.id) {
        obj[idx] = {
          id: val.id,
          completed: !!val.completed,
          rated: !!val.rated,
          wordErrors: Number(val.wordErrors) || 0,
          peeked: !!val.peeked,
          rating: val.rating != null ? Number(val.rating) : null,
          suggestedRating: val.suggestedRating != null ? Number(val.suggestedRating) : 3
        };
      }
    });
    return obj;
  }

  function restoreSlotStates(raw) {
    slotStates.clear();
    if (!raw || typeof raw !== 'object') return;
    for (const [k, v] of Object.entries(raw)) {
      const idx = Number(k);
      if (!Number.isInteger(idx) || idx < 0 || !v || typeof v !== 'object' || !v.id) continue;
      slotStates.set(idx, {
        id: String(v.id),
        completed: !!v.completed,
        rated: !!v.rated,
        wordErrors: Number(v.wordErrors) || 0,
        peeked: !!v.peeked,
        rating: v.rating != null ? Number(v.rating) : null,
        suggestedRating: v.suggestedRating != null ? Number(v.suggestedRating) : 3
      });
    }
  }

  function shiftSlotStatesOnInsert(insertIdx) {
    const next = new Map();
    slotStates.forEach((val, idx) => {
      next.set(idx >= insertIdx ? idx + 1 : idx, val);
    });
    slotStates = next;
  }

  function shiftSlotStatesOnDelete(delIdx) {
    const next = new Map();
    slotStates.forEach((val, idx) => {
      if (idx === delIdx) return;
      next.set(idx > delIdx ? idx - 1 : idx, val);
    });
    slotStates = next;
  }

  function getDefaultHintText(item, inProgress) {
    if (item && (item.isPhrase || /[-'.]/.test(item.word))) {
      return inProgress
        ? '空格、连字符与标点已自动跳过，继续输入'
        : '空格、连字符与标点已自动跳过，直接依次输入字母';
    }
    return inProgress ? '继续输入' : '直接键入字母开始拼写';
  }

  function setFooterButtonsState(disablePeekClear, dimSkip) {
    const peekBtn = document.getElementById('btn-peek');
    const clearBtn = document.getElementById('btn-clear');
    const skipBtn = document.getElementById('btn-skip');
    if (peekBtn) {
      peekBtn.disabled = !!disablePeekClear;
      peekBtn.classList.toggle('is-disabled', !!disablePeekClear);
    }
    if (clearBtn) {
      clearBtn.disabled = !!disablePeekClear;
      clearBtn.classList.toggle('is-disabled', !!disablePeekClear);
    }
    if (skipBtn) {
      skipBtn.classList.toggle('is-disabled', !!dimSkip);
    }
  }

  function buildRatingPromptText(card) {
    if (wordErrors === 0 && !peeked) {
      return '一次拼对。按 1-4 选择 FSRS 评分，或按 Space 接受推荐评分（良好）';
    }
    if (peeked) {
      return '本词已查看答案。建议按 1（重来）在几分钟后强化巩固';
    }
    if (suggestedRating === 1) {
      return `本词错拼 ${wordErrors} 次。建议按 1（重来）缩短下次复习间隔`;
    }
    if (card && card.state === window.FSRS.State.Review) {
      return `本词错拼 ${wordErrors} 次。建议按 2（困难）控制间隔增长`;
    }
    return `本词错拼 ${wordErrors} 次。建议按 2（困难）缩短下次复习间隔`;
  }

  function applyParsedState(parsed) {
    if (!parsed || typeof parsed !== 'object') return false;
    state.book = parsed.book || 'all';
    state.unit = parsed.unit || 'all';
    state.mode = parsed.mode || 'fsrs';
    state.settings = Object.assign({}, DEFAULT_SETTINGS, parsed.settings || {});
    if (typeof state.settings.autoSpeak === 'boolean') {
      state.settings.autoSpeak = state.settings.autoSpeak ? 'after' : 'off';
    }
    if (!state.settings.soundProfile) {
      state.settings.soundProfile = parsed.settings && parsed.settings.sfx === false ? 'off' : 'tactile';
    }
    if (!SYLLABLE_ORDER.includes(state.settings.syllableMode)) {
      state.settings.syllableMode = 'split';
    }
    state.cards = {};
    if (parsed.cards && typeof parsed.cards === 'object' && !Array.isArray(parsed.cards)) {
      for (const [id, c] of Object.entries(parsed.cards)) {
        state.cards[id] = window.FSRS.normalizeCard(c);
      }
    }
    state.deletedIds = Array.isArray(parsed.deletedIds)
      ? Array.from(new Set(parsed.deletedIds.map(String).filter((id) => RAW_WORDS_BY_ID.has(id))))
      : [];
    state.wordEdits = {};
    if (parsed.wordEdits && typeof parsed.wordEdits === 'object' && !Array.isArray(parsed.wordEdits)) {
      for (const [id, patch] of Object.entries(parsed.wordEdits)) {
        if (RAW_WORDS_BY_ID.has(id) && patch && typeof patch === 'object') {
          state.wordEdits[id] = {
            word: typeof patch.word === 'string' ? patch.word : undefined,
            syllables: typeof patch.syllables === 'string' ? patch.syllables : undefined,
            pos: typeof patch.pos === 'string' ? patch.pos : undefined,
            meaning: typeof patch.meaning === 'string' ? patch.meaning : undefined,
            phonetic: typeof patch.phonetic === 'string' ? patch.phonetic : undefined,
            extra: typeof patch.extra === 'string' ? patch.extra : undefined
          };
        }
      }
    }
    rebuildActiveWords();
    state.history = parsed.history && typeof parsed.history === 'object' ? parsed.history : {};
    if (parsed.daily && parsed.daily.date === todayKey()) {
      state.daily = parsed.daily;
    } else {
      state.daily = { date: todayKey(), reps: 0, newCount: 0 };
    }
    state.session = parsed.session && typeof parsed.session === 'object' ? parsed.session : null;
    return true;
  }

  function loadState() {
    const syncData = window.StorageEngine ? window.StorageEngine.loadSync() : null;
    if (syncData) {
      applyParsedState(syncData);
    }
    applyTheme();
    return syncData;
  }

  function persistSessionSnapshot() {
    state.session = {
      date: todayKey(),
      key: `${state.book}|${state.unit}|${state.mode}`,
      queueIds: queue.map((w) => w.id),
      pointer,
      correct: sessionCorrect,
      attempts: sessionAttempts,
      streak,
      slotStates: serializeSlotStates()
    };
  }

  function setSaveIndicator(text, syncing) {
    const label = document.getElementById('save-label');
    const dot = document.getElementById('save-dot');
    if (label) label.textContent = text;
    if (dot) dot.classList.toggle('syncing', !!syncing);
  }

  function saveState() {
    persistSessionSnapshot();
    setSaveIndicator('保存中', true);
    if (window.StorageEngine) {
      window.StorageEngine.save(state, (info) => {
        if (info && info.desktop) {
          setSaveIndicator(info.desktopOk ? '已写入硬盘' : '硬盘写入失败', !info.desktopOk);
        } else if (info && info.fileName) {
          setSaveIndicator(info.fileOk === false ? '文件未同步' : '已同步文件', info.fileOk === false);
        } else if (info && (info.lsOk || info.idbOk)) {
          setSaveIndicator(info.idbOk ? '已双重保存' : '已保存', false);
        } else {
          setSaveIndicator('保存失败', true);
        }
      });
    }
  }

  function getCard(id) {
    if (!state.cards[id]) {
      state.cards[id] = window.FSRS.createEmptyCard();
    }
    return state.cards[id];
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  const THEME_OVERLAY = {
    light: { color: '#F7F7F5', symbolColor: '#18181B' },
    dark: { color: '#141517', symbolColor: '#ECECE8' }
  };

  function applyTheme() {
    const theme = state.settings.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    const isDesktop = !!(window.DesktopAPI && window.DesktopAPI.isDesktop);
    document.documentElement.classList.toggle('is-desktop', isDesktop);
    if (isDesktop && typeof window.DesktopAPI.setTitleBarTheme === 'function') {
      try {
        window.DesktopAPI.setTitleBarTheme(THEME_OVERLAY[theme]);
      } catch (_) {}
    }
  }

  function updateToolbarUI() {
    const sp = state.settings.soundProfile || 'tactile';
    document.getElementById('sfx-label').textContent = '音效 · ' + (SOUND_LABELS[sp] || '茶轴');
    document.getElementById('btn-sfx').classList.toggle('active', sp !== 'off');

    const hintLabels = { first: '首字母', full: '跟打提示', none: '纯默写' };
    document.getElementById('hint-mode-label').textContent = hintLabels[state.settings.hintMode] || '首字母';
    document.getElementById('btn-hint-mode').classList.toggle('active', state.settings.hintMode === 'none');

    const sylMode = SYLLABLE_ORDER.includes(state.settings.syllableMode) ? state.settings.syllableMode : 'split';
    const sylBtn = document.getElementById('btn-syllables');
    const sylLabel = document.getElementById('syllable-mode-label');
    if (sylLabel) sylLabel.textContent = SYLLABLE_LABELS[sylMode] || '音节 · 分段';
    if (sylBtn) sylBtn.classList.toggle('active', sylMode !== 'off');

    document.querySelectorAll('#book-selector .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.book === state.book);
    });
    document.querySelectorAll('#mode-selector .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.mode);
    });
  }

  function playKeySfx(kind) {
    const sp = state.settings.soundProfile || 'tactile';
    if (sp !== 'off') {
      window.SoundEngine.playKey(sp, kind || 'key');
    }
  }

  function getBookFilteredWords() {
    return WORDS.filter((w) => state.book === 'all' || w.book === state.book);
  }

  function getScopeWords() {
    return WORDS.filter((w) => {
      const bookOk = state.book === 'all' || w.book === state.book;
      const unitOk = state.unit === 'all' || w.unit === state.unit;
      return bookOk && unitOk;
    });
  }

  function renderUnitStrip() {
    const strip = document.getElementById('unit-strip');
    const bookWords = getBookFilteredWords();
    const counts = { all: bookWords.length };
    const dueCounts = { all: 0 };
    const now = Date.now();

    bookWords.forEach((w) => {
      counts[w.unit] = (counts[w.unit] || 0) + 1;
      if (isCardDue(state.cards[w.id], now)) {
        dueCounts[w.unit] = (dueCounts[w.unit] || 0) + 1;
        dueCounts.all++;
      }
    });

    const units = ['all', 'U1', 'U2', 'U3', 'U4', 'U5', 'U6'];
    strip.innerHTML = '';
    units.forEach((u) => {
      if (u !== 'all' && !counts[u]) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'unit-chip' + (state.unit === u ? ' active' : '');
      const label = u === 'all' ? '全部单元' : `Unit ${u.slice(1)}`;
      const titleHint =
        u !== 'all' && state.book !== 'all' && META.unitTitles[state.book]
          ? ` (${META.unitTitles[state.book][u] || ''})`
          : '';
      btn.title = label + titleHint;
      const dueBadge = dueCounts[u] > 0 ? ` · ${dueCounts[u]}待` : '';
      btn.innerHTML = `<span>${label}</span><span class="unit-count">${counts[u]}${dueBadge}</span>`;
      btn.addEventListener('click', () => {
        state.unit = u;
        saveState();
        renderUnitStrip();
        buildQueue(true);
      });
      strip.appendChild(btn);
    });
  }

  function updateMetrics() {
    const scope = getScopeWords();
    const now = Date.now();
    let due = 0, learning = 0, fresh = 0, mastered = 0;

    scope.forEach((w) => {
      const cat = window.FSRS.getCardCategory(state.cards[w.id], now);
      if (cat === 'due') due++;
      else if (cat === 'learning') learning++;
      else if (cat === 'new') fresh++;
      else if (cat === 'mastered') mastered++;
    });

    document.getElementById('m-due').textContent = String(due);
    document.getElementById('m-learning').textContent = String(learning);
    document.getElementById('m-new').textContent = String(fresh);
    document.getElementById('m-mastered').textContent = String(mastered);

    const acc = sessionAttempts > 0 ? Math.round((sessionCorrect / sessionAttempts) * 100) : 100;
    document.getElementById('m-session').textContent = `${acc}% / ${streak}`;

    renderErrorDrawer();
  }

  function buildQueue(resetPointer, options) {
    clearWordTimers();
    slotStates.clear();
    waitingLearningCount = 0;

    const scope = getScopeWords();
    const now = Date.now();
    const includeWaiting = Boolean(options && options.includeWaitingLearning);

    if (state.mode === 'order') {
      queue = scope.slice();
    } else if (state.mode === 'random') {
      queue = scope.slice();
      for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = queue[i];
        queue[i] = queue[j];
        queue[j] = tmp;
      }
    } else if (state.mode === 'errors') {
      queue = scope
        .filter((w) => {
          const c = state.cards[w.id];
          return c && !c.error_resolved && (c.total_errors > 0 || c.lapses > 0);
        })
        .sort((a, b) => {
          const ca = state.cards[a.id];
          const cb = state.cards[b.id];
          return (cb.total_errors + cb.lapses * 2) - (ca.total_errors + ca.lapses * 2);
        });
    } else {
      // FSRS smart scheduling: due Learning/Relearning + Due first, then New (capped), sorted by retrievability
      const learningList = [];
      const dueList = [];
      const newList = [];
      scope.forEach((w) => {
        const c = state.cards[w.id];
        const cat = window.FSRS.getCardCategory(c, now);
        if (cat === 'learning') {
          if (includeWaiting || isCardDue(c, now)) {
            learningList.push(w);
          } else {
            waitingLearningCount++;
          }
        } else if (cat === 'due') {
          dueList.push(w);
        } else if (cat === 'new') {
          newList.push(w);
        }
      });

      learningList.sort((a, b) => getCard(a.id).due - getCard(b.id).due);
      dueList.sort((a, b) => {
        const ra = window.FSRS.getRetrievability(getCard(a.id), now);
        const rb = window.FSRS.getRetrievability(getCard(b.id), now);
        return ra - rb;
      });

      const limit = Math.max(5, Number(state.settings.dailyNewLimit) || 25);
      queue = learningList.concat(dueList, newList.slice(0, limit));
    }

    if (resetPointer) {
      pointer = 0;
    }
    saveState();
    updateMetrics();
    renderCurrentCard();
  }

  function restoreSessionOrBuildQueue() {
    const expectedKey = `${state.book}|${state.unit}|${state.mode}`;
    const s = state.session;
    const today = todayKey();
    const dateOk = state.mode !== 'fsrs' || (s && s.date === today);

    if (
      s &&
      dateOk &&
      s.key === expectedKey &&
      Array.isArray(s.queueIds) &&
      s.queueIds.length > 0 &&
      Number.isInteger(s.pointer) &&
      s.pointer >= 0 &&
      s.pointer < s.queueIds.length
    ) {
      const restored = s.queueIds.map((id) => WORDS_BY_ID.get(id)).filter(Boolean);
      if (restored.length === s.queueIds.length) {
        let stale = false;
        if (state.mode === 'fsrs') {
          const now = Date.now();
          const remaining = restored.slice(s.pointer);
          const hasRelevant = remaining.some((w) => {
            const cat = window.FSRS.getCardCategory(state.cards[w.id], now);
            return cat === 'new' || cat === 'due' || cat === 'learning';
          });
          if (!hasRelevant) stale = true;
        } else if (state.mode === 'errors') {
          const remaining = restored.slice(s.pointer);
          const hasUnresolved = remaining.some((w) => {
            const c = state.cards[w.id];
            return c && !c.error_resolved && (c.total_errors > 0 || c.lapses > 0);
          });
          if (!hasUnresolved) stale = true;
        }

        if (!stale) {
          queue = restored;
          pointer = Math.max(0, Math.min(s.pointer || 0, restored.length - 1));
          sessionCorrect = s.correct || 0;
          sessionAttempts = s.attempts || 0;
          streak = s.streak || 0;
          restoreSlotStates(s.slotStates);
          updateMetrics();
          renderCurrentCard();
          return false;
        }
      }
    }
    buildQueue(true);
    return true;
  }

  function jumpToWord(wordObj) {
    if (!wordObj) return;
    clearWordTimers();
    const existingIdx = queue.findIndex((w, idx) => {
      if (w.id !== wordObj.id) return false;
      const st = slotStates.get(idx);
      return !(st && st.rated);
    });
    if (existingIdx >= 0) {
      pointer = existingIdx;
    } else {
      shiftSlotStatesOnInsert(pointer);
      queue.splice(pointer, 0, wordObj);
    }
    saveState();
    updateMetrics();
    renderCurrentCard();
    showToast(`已跳转：${wordObj.word}`);
  }

  /**
   * Parse word/phrase into visual slots:
   * - Letters/digits are editable targets
   * - "..." placeholders, hyphens, apostrophes, periods, spaces are fixed separators
   * - "·" syllable dividers from syllablesStr are emitted as non-editable syllable break tokens
   */
  function buildSlotTokens(wordStr, syllablesStr) {
    const tokens = [];
    const targets = [];
    const source =
      typeof syllablesStr === 'string' && syllablesStr.replace(/·/g, '') === wordStr
        ? syllablesStr
        : wordStr;
    let i = 0;
    let isWordStart = true;

    while (i < source.length) {
      if (source[i] === '·') {
        if (targets.length > 0) {
          tokens.push({ type: 'syllable', display: '·', afterTargetIdx: targets.length - 1 });
        }
        i++;
        continue;
      }
      if (source.slice(i, i + 3) === '...') {
        tokens.push({ char: '...', display: '...', type: 'fixed' });
        i += 3;
        isWordStart = true;
        continue;
      }
      const ch = source[i];
      if (ch === ' ') {
        tokens.push({ char: ' ', display: ' ', type: 'space' });
        isWordStart = true;
        i++;
        continue;
      }
      if (ch === '-' || ch === "'" || ch === '.') {
        tokens.push({ char: ch, display: ch, type: 'fixed' });
        isWordStart = ch === '-';
        i++;
        continue;
      }
      const targetIdx = targets.length;
      targets.push(ch);
      tokens.push({
        char: ch,
        type: 'input',
        targetIdx,
        isWordStart
      });
      isWordStart = false;
      i++;
    }
    return { tokens, targets };
  }

  function renderCurrentCard() {
    clearWordTimers();
    completedWord = false;
    peeked = false;
    peekVisible = false;

    const activeEl = document.getElementById('active-practice');
    const doneEl = document.getElementById('completed-state');

    if (queue.length === 0 || pointer >= queue.length) {
      activeEl.classList.add('hidden');
      doneEl.classList.remove('hidden');
      document.getElementById('progress-fill').style.width = queue.length > 0 ? '100%' : '0%';
      document.getElementById('queue-progress').textContent = `${queue.length} / ${queue.length}`;

      const titleEl = document.getElementById('completed-title');
      const descEl = document.getElementById('completed-desc');
      const contBtn = document.getElementById('btn-continue-new');
      const restartBtn = document.getElementById('btn-restart-mode');

      if (state.mode === 'fsrs') {
        const scope = getScopeWords();
        const now = Date.now();
        let dueOrNewCount = 0;
        let waitingCount = 0;
        let earliestWaitingDue = Infinity;

        scope.forEach((w) => {
          const c = state.cards[w.id];
          const cat = window.FSRS.getCardCategory(c, now);
          if (cat === 'new' || cat === 'due' || (cat === 'learning' && isCardDue(c, now))) {
            dueOrNewCount++;
          } else if (cat === 'learning') {
            waitingCount++;
            if (c && Number.isFinite(c.due) && c.due < earliestWaitingDue) {
              earliestWaitingDue = c.due;
            }
          }
        });

        if (dueOrNewCount > 0) {
          const acc = sessionAttempts > 0 ? Math.round((sessionCorrect / sessionAttempts) * 100) : 100;
          titleEl.textContent = '本轮队列已完成';
          descEl.textContent = `本次正确率 ${acc}%，所有 FSRS 记忆参数已自动保存。当前范围还有 ${dueOrNewCount} 个待学或待复习单词。`;
          contBtn.textContent = '继续学习下一组';
          contBtn.dataset.action = 'next-batch';
          contBtn.classList.remove('hidden');
          restartBtn.textContent = '刷新排程队列';
        } else if (waitingCount > 0) {
          const mins = Math.max(1, Math.ceil((earliestWaitingDue - now) / window.FSRS.MS_PER_MIN));
          titleEl.textContent = queue.length === 0 ? '当前范围学习中词尚未到期' : '本轮队列已完成';
          descEl.textContent = `当前有 ${waitingCount} 个学习中词尚未到期（约 ${mins} 分钟后到期），可稍后复习或提前巩固`;
          contBtn.textContent = '提前巩固学习中词';
          contBtn.dataset.action = 'waiting-learning';
          contBtn.classList.remove('hidden');
          restartBtn.textContent = '刷新队列';
        } else {
          titleEl.textContent = '当前范围已无到期词与新词';
          descEl.textContent = '你已完成该范围内的全部单词。可以切换其他单元或进入随机抽查巩固。';
          contBtn.dataset.action = '';
          contBtn.classList.add('hidden');
          restartBtn.textContent = '重新检查队列';
        }
      } else if (state.mode === 'errors' && queue.length === 0) {
        titleEl.textContent = '当前范围暂无错词';
        descEl.textContent = '继续在 FSRS 智能排程或顺序拼写模式中练习，错拼单词会自动汇总到这里。';
        contBtn.dataset.action = '';
        contBtn.classList.add('hidden');
        restartBtn.textContent = '重新开始本轮';
      } else {
        const acc = sessionAttempts > 0 ? Math.round((sessionCorrect / sessionAttempts) * 100) : 100;
        titleEl.textContent = '本轮队列已完成';
        descEl.textContent = `本次正确率 ${acc}%，所有记忆统计已自动保存。`;
        contBtn.dataset.action = '';
        contBtn.classList.add('hidden');
        restartBtn.textContent = '重新开始本轮';
      }
      return;
    }

    activeEl.classList.remove('hidden');
    doneEl.classList.add('hidden');

    const item = queue[pointer];
    const card = getCard(item.id);
    const now = Date.now();
    const cat = window.FSRS.getCardCategory(card, now);

    // Parse word into display slots
    const parsed = buildSlotTokens(item.word, getEffectiveSyllables(item));
    currentSlotMap = parsed.tokens;
    editableTargets = parsed.targets;

    // Header badges
    document.getElementById('card-book-unit').textContent = `${item.book} · Unit ${item.unit.slice(1)}`;
    const coreBadge = document.getElementById('card-core-badge');
    if (item.core === true) {
      coreBadge.textContent = '课标核心';
    } else if (item.core === false) {
      coreBadge.textContent = '拓展 *';
    } else {
      coreBadge.textContent = item.isPhrase ? '短语' : '词汇';
    }

    const stateEl = document.getElementById('card-fsrs-state');
    const stateMap = {
      new: ['新词', 'state-new'],
      learning: ['学习中', 'state-learning'],
      due: ['待复习', 'state-due'],
      review: ['复习期', 'state-review'],
      mastered: ['已掌握', 'state-mastered']
    };
    const [sLabel, sCls] = stateMap[cat] || ['新词', 'state-new'];
    stateEl.textContent = sLabel;
    stateEl.className = 'badge ' + sCls;

    const retBadge = document.getElementById('card-ret-badge');
    if (card.state === window.FSRS.State.New) {
      retBadge.textContent = '稳定性 --';
    } else {
      const r = Math.round(window.FSRS.getRetrievability(card, now) * 100);
      retBadge.textContent = `留存率 ${r}% · S=${card.stability.toFixed(1)}d`;
    }

    document.getElementById('queue-progress').textContent = `${pointer + 1} / ${queue.length}`;
    document.getElementById('progress-fill').style.width = `${Math.round((pointer / queue.length) * 100)}%`;

    document.getElementById('card-pos').textContent = item.pos || (item.isPhrase ? 'phr.' : '');
    document.getElementById('card-meaning').textContent = item.meaning || '（暂无释义）';
    document.getElementById('card-phonetic').textContent = item.phonetic || (item.isPhrase ? '短语' : '/--/');

    // Retrigger subtle card transition animation
    activeEl.classList.remove('card-enter');
    void activeEl.offsetWidth;
    activeEl.classList.add('card-enter');

    const inputEl = document.getElementById('hidden-input');
    inputEl.value = '';

    const slotState = slotStates.get(pointer);
    if (slotState && slotState.id === item.id && slotState.completed) {
      // Restore completed or read-only reviewed state without double-counting attempts/streak
      completedWord = true;
      typedChars = editableTargets.slice();
      wordErrors = slotState.wordErrors || 0;
      peeked = !!slotState.peeked;
      peekVisible = false;
      wrongAttemptText = '';
      suggestedRating = slotState.suggestedRating || 3;

      document.getElementById('card-extra').textContent = item.extra || '';
      document.getElementById('slots-wrap').classList.add('word-done');

      const banner = document.getElementById('hint-banner');
      renderRevealBanner(banner, item);

      const options = { desiredRetention: Number(state.settings.desiredRetention) || 0.9 };
      const previews = window.FSRS.previewAll(card, now, options);
      const rNames = { 1: '重来', 2: '困难', 3: '良好', 4: '简单' };

      if (slotState.rated && slotState.rating != null) {
        for (let r = 1; r <= 4; r++) {
          const ivlMs = previews[r].due - now;
          document.getElementById(`ivl-${r}`).textContent = window.FSRS.formatInterval(ivlMs);
          const btn = document.querySelector(`.rate-btn[data-rating="${r}"]`);
          btn.disabled = true;
          btn.classList.remove('suggested');
          btn.classList.toggle('chosen', r === slotState.rating);
        }
        document.getElementById('rating-prompt').textContent = `本词已评分：${rNames[slotState.rating] || '已评分'}（只读回看，按 → 或 Space 返回下一词）`;
        setFooterButtonsState(true, false);
      } else {
        for (let r = 1; r <= 4; r++) {
          const ivlMs = previews[r].due - now;
          document.getElementById(`ivl-${r}`).textContent = window.FSRS.formatInterval(ivlMs);
          const btn = document.querySelector(`.rate-btn[data-rating="${r}"]`);
          btn.disabled = false;
          btn.classList.remove('chosen');
          btn.classList.toggle('suggested', r === suggestedRating);
        }
        document.getElementById('rating-prompt').textContent = buildRatingPromptText(card);
        setFooterButtonsState(true, true);
      }

      document.getElementById('rating-section').classList.remove('hidden');
      renderSlots(-1);
      if (queue[pointer + 1] && window.SoundEngine && typeof window.SoundEngine.prefetch === 'function') {
        window.SoundEngine.prefetch(queue[pointer + 1].word, state.settings.accent);
      }
      focusInput();
      return;
    }

    // Fresh uncompleted word state
    typedChars = [];
    wordErrors = 0;
    wrongAttemptText = '';
    suggestedRating = 3;

    document.getElementById('card-extra').textContent = ''; // Reveal after completion to reduce noise
    document.getElementById('rating-section').classList.add('hidden');
    document.querySelectorAll('.rate-btn').forEach((btn) => {
      btn.disabled = false;
      btn.classList.remove('chosen', 'suggested');
    });
    setFooterButtonsState(false, false);

    document.getElementById('slots-wrap').classList.remove('word-done');
    document.getElementById('hint-banner').className = 'hint-banner';
    document.getElementById('hint-banner').textContent = getDefaultHintText(item, false);

    renderSlots(-1);
    if (!isAnyModalOpen() && (state.settings.autoSpeak === 'before' || state.settings.autoSpeak === 'both')) {
      speakWord(item.word, false);
    } else if (window.SoundEngine && typeof window.SoundEngine.prefetch === 'function') {
      window.SoundEngine.prefetch(item.word, state.settings.accent);
    }
    // Prefetch next word silently for instant playback
    if (queue[pointer + 1] && window.SoundEngine && typeof window.SoundEngine.prefetch === 'function') {
      window.SoundEngine.prefetch(queue[pointer + 1].word, state.settings.accent);
    }
    focusInput();
  }

  function renderSlots(errorIdx) {
    const wrap = document.getElementById('slots-wrap');
    wrap.innerHTML = '';
    const isLong = editableTargets.length > 15;
    const activeTargetIdx = typedChars.length;
    const showSyllableSlots = (state.settings.syllableMode || 'split') === 'split';

    currentSlotMap.forEach((tok) => {
      const span = document.createElement('span');
      if (tok.type === 'syllable') {
        if (!showSyllableSlots) return;
        const isDone = tok.afterTargetIdx >= 0 && typedChars.length > tok.afterTargetIdx && errorIdx !== tok.afterTargetIdx;
        span.className = 'slot-syl-sep' + (isLong ? ' compact' : '') + (isDone ? ' done' : '');
        span.textContent = '·';
        span.setAttribute('aria-hidden', 'true');
        wrap.appendChild(span);
        return;
      }
      if (tok.type === 'space') {
        span.className = 'slot space-slot';
        span.textContent = '';
        wrap.appendChild(span);
        return;
      }
      if (tok.type === 'fixed') {
        span.className = 'slot fixed' + (isLong ? ' compact' : '');
        span.textContent = tok.display;
        wrap.appendChild(span);
        return;
      }

      const idx = tok.targetIdx;
      const cls = ['slot'];
      if (isLong) cls.push('compact');

      if (idx < typedChars.length) {
        cls.push('correct');
        span.textContent = tok.char;
      } else if (idx === errorIdx) {
        cls.push('error');
        span.textContent = wrongAttemptText || '_';
      } else {
        if (!completedWord && idx === activeTargetIdx) {
          cls.push('active');
        }
        const shouldHint =
          peekVisible ||
          state.settings.hintMode === 'full' ||
          (state.settings.hintMode === 'first' && tok.isWordStart);
        if (shouldHint) {
          cls.push('hint-char');
          if (state.settings.hintMode === 'first' && tok.isWordStart && !peekVisible) {
            cls.push('first-hint');
          }
          span.textContent = tok.char;
        } else {
          span.textContent = '';
        }
      }

      span.className = cls.join(' ');
      wrap.appendChild(span);
    });
  }

  function focusInput() {
    if (isAnyModalOpen()) return;
    const el = document.getElementById('hidden-input');
    if (el) el.focus({ preventScroll: true });
  }

  function handleCharInput(rawChar) {
    if (completedWord || isErrorFlashing || isAnyModalOpen() || !queue[pointer]) return;
    const ch = rawChar;
    if (!/^[a-zA-Z0-9]$/.test(ch)) return;

    const targetIdx = typedChars.length;
    if (targetIdx >= editableTargets.length) return;

    const expected = editableTargets[targetIdx];
    const ok = ch.toLowerCase() === expected.toLowerCase();

    if (ok) {
      typedChars.push(expected);
      playKeySfx('key');
      clearTimeout(errorFlashTimer);
      errorFlashTimer = null;
      isErrorFlashing = false;
      // Immediately clear stale red error banner when typing correctly again
      const banner = document.getElementById('hint-banner');
      if (banner.classList.contains('error-text')) {
        banner.className = 'hint-banner';
        banner.textContent = getDefaultHintText(queue[pointer], true);
      }
      renderSlots(-1);
      if (typedChars.length === editableTargets.length) {
        onWordCompleted();
      }
    } else {
      wordErrors++;
      wrongAttemptText = ch;
      const item = queue[pointer];
      const card = getCard(item.id);
      card.total_errors = (card.total_errors || 0) + 1;
      card.last_wrong_input = typedChars.join('') + ch;
      card.error_resolved = false;
      saveState();

      if (state.settings.soundProfile !== 'off') window.SoundEngine.playError();
      const banner = document.getElementById('hint-banner');
      banner.className = 'hint-banner error-text';
      if (state.settings.hintMode === 'full') {
        banner.textContent = `输入有误（期望 "${expected}"，你按了 "${ch}"）`;
      } else {
        banner.textContent = `拼写有误（第 ${targetIdx + 1} 位不是 "${ch}"）`;
      }

      renderSlots(targetIdx);
      clearTimeout(errorFlashTimer);
      if (state.settings.strictMode === 'clear') {
        isErrorFlashing = true;
      }
      errorFlashTimer = setTimeout(() => {
        errorFlashTimer = null;
        isErrorFlashing = false;
        if (state.settings.strictMode === 'clear') {
          typedChars = [];
        }
        wrongAttemptText = '';
        renderSlots(-1);
      }, 260);
    }
  }

  function handleBackspace() {
    if (completedWord || !queue[pointer]) return;
    clearWordTimers();
    wrongAttemptText = '';
    const banner = document.getElementById('hint-banner');
    if (banner.classList.contains('error-text')) {
      banner.className = 'hint-banner';
      banner.textContent = getDefaultHintText(queue[pointer], typedChars.length > 0);
    }
    if (typedChars.length === 0) {
      renderSlots(-1);
      return;
    }
    typedChars.pop();
    playKeySfx('backspace');
    renderSlots(-1);
  }

  function onWordCompleted() {
    if (completedWord || !queue[pointer]) return;
    completedWord = true;
    const item = queue[pointer];
    const card = getCard(item.id);
    const now = Date.now();

    sessionAttempts++;
    if (wordErrors === 0 && !peeked) {
      sessionCorrect++;
      streak++;
      suggestedRating = 3;
      if (state.settings.soundProfile !== 'off') window.SoundEngine.playSuccess(streak);
    } else if (peeked || wordErrors >= 3) {
      streak = 0;
      suggestedRating = 1;
    } else {
      streak = 0;
      suggestedRating = 2;
    }

    slotStates.set(pointer, {
      id: item.id,
      completed: true,
      rated: false,
      wordErrors,
      peeked,
      rating: null,
      suggestedRating
    });
    setFooterButtonsState(true, true);

    document.getElementById('slots-wrap').classList.add('word-done');

    // Show extra definitions after completing
    if (item.extra) {
      document.getElementById('card-extra').textContent = item.extra;
    }

    if (!isAnyModalOpen() && (state.settings.autoSpeak === 'after' || state.settings.autoSpeak === 'both')) {
      speakWord(item.word, false);
    }

    const banner = document.getElementById('hint-banner');
    renderRevealBanner(banner, item);

    // Preview next intervals using FSRS-5
    const options = { desiredRetention: Number(state.settings.desiredRetention) || 0.9 };
    const previews = window.FSRS.previewAll(card, now, options);
    for (let r = 1; r <= 4; r++) {
      const ivlMs = previews[r].due - now;
      document.getElementById(`ivl-${r}`).textContent = window.FSRS.formatInterval(ivlMs);
      const btn = document.querySelector(`.rate-btn[data-rating="${r}"]`);
      btn.disabled = false;
      btn.classList.remove('chosen');
      btn.classList.toggle('suggested', r === suggestedRating);
    }

    document.getElementById('rating-prompt').textContent = buildRatingPromptText(card);
    document.getElementById('rating-section').classList.remove('hidden');

    clearTimeout(autoAdvanceTimer);
    const autoMs = Number(state.settings.autoAdvance);
    if (Number.isFinite(autoMs) && autoMs > 0) {
      autoAdvanceTimer = setTimeout(() => {
        if (completedWord) {
          applyRating(suggestedRating);
        }
      }, autoMs);
    }

    updateMetrics();
  }

  function applyRating(rating) {
    if (!completedWord || !queue[pointer]) return;
    const item = queue[pointer];
    const existingSlot = slotStates.get(pointer);
    if (existingSlot && existingSlot.id === item.id && existingSlot.rated) return;

    clearWordTimers();
    const prev = getCard(item.id);
    const now = Date.now();
    const options = { desiredRetention: Number(state.settings.desiredRetention) || 0.9 };

    const wasNew = prev.state === window.FSRS.State.New;
    const next = window.FSRS.schedule(prev, rating, now, options);
    if (rating === 1) {
      next.error_resolved = false;
    }
    state.cards[item.id] = next;

    slotStates.set(pointer, {
      id: item.id,
      completed: true,
      rated: true,
      wordErrors,
      peeked,
      rating,
      suggestedRating
    });

    const tk = todayKey();
    if (state.daily.date !== tk) {
      state.daily = { date: tk, reps: 0, newCount: 0 };
    }
    state.daily.reps++;
    if (wasNew) state.daily.newCount++;

    if (!state.history || typeof state.history !== 'object') state.history = {};
    if (!state.history[tk]) state.history[tk] = { reps: 0, newCount: 0 };
    state.history[tk].reps++;
    if (wasNew) state.history[tk].newCount++;

    const rNames = { 1: '重来', 2: '困难', 3: '良好', 4: '简单' };
    showToast(`${rNames[rating] || '已评分'} · ${window.FSRS.formatInterval(next.due - now)}后复习`);

    // If rated "Again" during FSRS or errors mode, re-insert a few slots later so the student actually retries it this session
    if (rating === 1 && (state.mode === 'fsrs' || state.mode === 'errors')) {
      const insertAt = Math.min(pointer + 4, queue.length);
      shiftSlotStatesOnInsert(insertAt);
      queue.splice(insertAt, 0, item);
    }

    pointer++;
    saveState();
    renderUnitStrip();
    updateMetrics();
    renderCurrentCard();
  }

  function togglePeek() {
    if (!queue[pointer] || completedWord) return;
    peeked = true;
    peekVisible = !peekVisible;
    const item = queue[pointer];
    const banner = document.getElementById('hint-banner');
    if (peekVisible) {
      renderRevealBanner(banner, item);
    } else {
      banner.className = 'hint-banner';
      banner.textContent = '已隐藏答案，继续键入（本次已计为查看提示）';
    }
    renderSlots(-1);
    focusInput();
  }

  function skipWord() {
    if (!queue[pointer]) return;
    const item = queue[pointer];
    const slotState = slotStates.get(pointer);
    if (completedWord) {
      if (slotState && slotState.id === item.id && slotState.rated) {
        clearWordTimers();
        pointer++;
        saveState();
        renderCurrentCard();
        return;
      }
      showToast('请按 1-4 或 Space 完成当前词评分');
      focusInput();
      return;
    }
    clearWordTimers();
    pointer++;
    saveState();
    renderCurrentCard();
  }

  function renderErrorDrawer() {
    const scope = getScopeWords();
    const now = Date.now();
    const weak = scope
      .filter((w) => {
        const c = state.cards[w.id];
        return c && !c.error_resolved && (c.total_errors > 0 || c.lapses > 0);
      })
      .sort((a, b) => {
        const ca = state.cards[a.id];
        const cb = state.cards[b.id];
        return (cb.total_errors + cb.lapses * 2) - (ca.total_errors + ca.lapses * 2);
      });

    document.getElementById('error-count').textContent = String(weak.length);
    const tbody = document.getElementById('error-table-body');
    tbody.innerHTML = '';

    if (weak.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px;">暂无错拼记录</td></tr>';
      return;
    }

    weak.slice(0, 60).forEach((w) => {
      const c = state.cards[w.id];
      const tr = document.createElement('tr');
      tr.className = 'clickable-row';
      tr.title = '点击直接跳转练习该词';
      const nextStr = c.due <= now ? '已到期' : window.FSRS.formatInterval(c.due - now) + '后';
      const syl = getEffectiveSyllables(w);
      const showSyl = (state.settings.syllableMode || 'split') !== 'off' && syl && syl.includes('·');
      tr.innerHTML = `
        <td class="mono">${escapeHtml(w.word)}${showSyl ? `<div class="err-word-syl">${escapeHtml(syl)}</div>` : ''}</td>
        <td>${w.book} U${w.unit.slice(1)}</td>
        <td>${escapeHtml(w.meaning)}</td>
        <td>${c.total_errors || 0}</td>
        <td class="mono" style="color:var(--bad);">${escapeHtml(c.last_wrong_input || '-')}</td>
        <td>${nextStr}</td>
        <td class="td-actions"><button type="button" class="text-btn btn-resolve-err" title="从错词本移出（保留 FSRS 统计）">移出</button></td>
      `;
      tr.querySelector('.btn-resolve-err').addEventListener('click', (e) => {
        e.stopPropagation();
        c.error_resolved = true;
        if (state.mode === 'errors') {
          let activeChanged = false;
          for (let idx = queue.length - 1; idx >= 0; idx--) {
            if (queue[idx].id !== w.id) continue;
            queue.splice(idx, 1);
            shiftSlotStatesOnDelete(idx);
            if (idx < pointer) {
              pointer = Math.max(0, pointer - 1);
            } else if (idx === pointer) {
              activeChanged = true;
            }
          }
          if (activeChanged || queue.length === 0 || pointer >= queue.length) {
            renderCurrentCard();
          } else {
            document.getElementById('queue-progress').textContent = `${pointer + 1} / ${queue.length}`;
            document.getElementById('progress-fill').style.width = `${Math.round((pointer / queue.length) * 100)}%`;
          }
        }
        saveState();
        updateMetrics();
        showToast(`已将「${w.word}」移出错词本`);
      });
      tr.addEventListener('click', () => jumpToWord(w));
      tbody.appendChild(tr);
    });

    if (weak.length > 60) {
      const noticeTr = document.createElement('tr');
      noticeTr.innerHTML = `<td colspan="7" style="text-align:center;color:var(--text-muted);padding:10px;font-size:0.75rem;">已显示前 60 / 共 ${weak.length} 条错词</td>`;
      tbody.appendChild(noticeTr);
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function openStatsModal() {
    pauseAutoAdvanceOnModalOpen();
    closeAllModals(false);
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }

    const now = Date.now();
    let mastered = 0, lapses = 0;
    WORDS.forEach((w) => {
      const c = state.cards[w.id];
      if (!c) return;
      if (window.FSRS.getCardCategory(c, now) === 'mastered') mastered++;
      lapses += c.lapses || 0;
    });

    function dateOffsetKey(daysAgo) {
      const d = new Date();
      d.setDate(d.getDate() - daysAgo);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }

    let streakDays = 0;
    for (let i = 0; i < 365; i++) {
      const k = dateOffsetKey(i);
      const recs = state.history && state.history[k];
      if (recs && recs.reps > 0) {
        streakDays++;
      } else if (i === 0) {
        continue;
      } else {
        break;
      }
    }

    document.getElementById('s-total').textContent = String(WORDS.length);
    document.getElementById('s-today-reps').textContent = `${state.daily.reps || 0} / ${streakDays}天`;
    document.getElementById('s-mastered').textContent = String(mastered);
    document.getElementById('s-lapses').textContent = String(lapses);

    // 28-day heatmap
    const hmEl = document.getElementById('heatmap-grid');
    if (hmEl) {
      hmEl.innerHTML = '';
      for (let i = 27; i >= 0; i--) {
        const k = dateOffsetKey(i);
        const reps = (state.history && state.history[k] && state.history[k].reps) || 0;
        const cell = document.createElement('div');
        let lv = '';
        if (reps >= 40) lv = 'lv4';
        else if (reps >= 20) lv = 'lv3';
        else if (reps >= 8) lv = 'lv2';
        else if (reps > 0) lv = 'lv1';
        cell.className = 'heat-cell ' + lv;
        cell.title = `${k}：复习 ${reps} 次`;
        hmEl.appendChild(cell);
      }
    }

    // 7-day forecast SVG bar chart (bucketed by calendar day from local startOfToday)
    const buckets = [0, 0, 0, 0, 0, 0, 0];
    const labels = ['今天', '+1天', '+2天', '+3天', '+4天', '+5天', '+6天'];
    const nowDate = new Date(now);
    const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    WORDS.forEach((w) => {
      const c = state.cards[w.id];
      if (!c || c.state === window.FSRS.State.New) return;
      const diffDays = Math.floor((c.due - startOfToday) / window.FSRS.MS_PER_DAY);
      const b = diffDays <= 0 ? 0 : diffDays;
      if (b >= 0 && b < 7) buckets[b]++;
    });
    const maxVal = Math.max(1, ...buckets);
    const barW = 48;
    const gap = 22;
    const chartH = 110;
    const totalW = 7 * barW + 6 * gap + 20;

    let barsSvg = `<svg viewBox="0 0 ${totalW} ${chartH + 34}" style="width:100%;height:auto;display:block;">`;
    buckets.forEach((val, idx) => {
      const h = Math.max(4, Math.round((val / maxVal) * chartH));
      const x = 10 + idx * (barW + gap);
      const y = chartH - h + 12;
      const fill = idx === 0 ? 'var(--bad)' : 'var(--primary)';
      barsSvg += `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="5" fill="${fill}" opacity="${val === 0 ? 0.2 : 0.88}" />`;
      barsSvg += `<text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" font-size="11" fill="var(--text-secondary)" font-family="monospace">${val}</text>`;
      barsSvg += `<text x="${x + barW / 2}" y="${chartH + 28}" text-anchor="middle" font-size="11" fill="var(--text-muted)">${labels[idx]}</text>`;
    });
    barsSvg += '</svg>';
    document.getElementById('forecast-chart').innerHTML = barsSvg;

    // Unit progress bars (separate overdue due from healthy review)
    const unitBarsEl = document.getElementById('unit-bars');
    unitBarsEl.innerHTML = '';
    ['B1', 'B2'].forEach((book) => {
      ['U1', 'U2', 'U3', 'U4', 'U5', 'U6'].forEach((unit) => {
        const list = WORDS.filter((w) => w.book === book && w.unit === unit);
        if (list.length === 0) return;
        let m = 0, rv = 0, lr = 0, du = 0;
        list.forEach((w) => {
          const cat = window.FSRS.getCardCategory(state.cards[w.id], now);
          if (cat === 'mastered') m++;
          else if (cat === 'review') rv++;
          else if (cat === 'learning') lr++;
          else if (cat === 'due') du++;
        });
        const pm = (m / list.length) * 100;
        const prv = (rv / list.length) * 100;
        const plr = (lr / list.length) * 100;
        const pdu = (du / list.length) * 100;
        const row = document.createElement('div');
        row.className = 'unit-bar-item clickable';
        row.title = `点击跳转到 ${book} Unit ${unit.slice(1)}`;
        row.innerHTML = `
          <span><strong>${book} Unit ${unit.slice(1)}</strong></span>
          <div class="unit-bar-track" title="已掌握 ${m} · 复习期 ${rv} · 学习中 ${lr} · 待复习 ${du}">
            <div class="unit-bar-mastered" style="width:${pm}%"></div>
            <div class="unit-bar-review" style="width:${prv}%"></div>
            <div class="unit-bar-learn" style="width:${plr}%"></div>
            <div class="unit-bar-due" style="width:${pdu}%"></div>
          </div>
          <span style="text-align:right;font-family:monospace;color:var(--text-muted);">${m + rv}/${list.length}</span>
        `;
        row.addEventListener('click', () => {
          document.getElementById('stats-modal').classList.add('hidden');
          state.book = book;
          state.unit = unit;
          saveState();
          updateToolbarUI();
          renderUnitStrip();
          buildQueue(true);
          showToast(`已切换至 ${book} Unit ${unit.slice(1)}`);
        });
        unitBarsEl.appendChild(row);
      });
    });

    document.getElementById('stats-modal').classList.remove('hidden');
  }

  function openSettingsModal() {
    pauseAutoAdvanceOnModalOpen();
    closeAllModals(false);
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }

    document.getElementById('set-retention').value = Number(state.settings.desiredRetention).toFixed(2);
    document.getElementById('set-daily-new').value = String(state.settings.dailyNewLimit);
    document.getElementById('set-accent').value = state.settings.accent;
    document.getElementById('set-sound-profile').value = state.settings.soundProfile || 'tactile';
    document.getElementById('set-syllable-mode').value = state.settings.syllableMode || 'split';
    document.getElementById('set-autospeak').value = state.settings.autoSpeak || 'after';
    document.getElementById('set-autoadvance').value = String(state.settings.autoAdvance || 'off');
    document.getElementById('set-strict').value = state.settings.strictMode;

    const fileBtn = document.getElementById('btn-bind-file');
    const fileDesc = document.getElementById('file-sync-desc');
    if (window.StorageEngine && window.StorageEngine.isDesktop()) {
      fileBtn.textContent = '打开数据目录';
      window.DesktopAPI.getDataDir().then((dir) => {
        fileDesc.textContent = `桌面端原生持久化：自动原子写入 ${dir}\\progress.json（含 .bak 滚动备份）。`;
      });
    } else if (window.StorageEngine && window.StorageEngine.hasBoundFile()) {
      fileBtn.textContent = '解除绑定';
      fileDesc.textContent = `已绑定：${window.StorageEngine.getBoundFileName()}，每次复习将自动写入硬盘。`;
    } else if (window.StorageEngine && !window.StorageEngine.supportsFileSync()) {
      fileBtn.textContent = '不支持';
      fileDesc.textContent = '当前浏览器不支持直接写硬盘文件，默认使用 localStorage + IndexedDB 双重持久化。';
    } else {
      fileBtn.textContent = '绑定文件';
      fileDesc.textContent = '默认使用 localStorage + IndexedDB 双重持久化；绑定文件后每次复习自动写入硬盘 JSON。';
    }

    const cacheDesc = document.getElementById('audio-cache-desc');
    const cacheBtn = document.getElementById('btn-clear-audio-cache');
    if (cacheDesc && cacheBtn) {
      if (window.DesktopAPI && typeof window.DesktopAPI.getAudioCacheStats === 'function') {
        cacheBtn.disabled = false;
        window.DesktopAPI.getAudioCacheStats().then((st) => {
          const kb = ((st && st.bytes) || 0) / 1024;
          const sizeStr = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`;
          cacheDesc.textContent = `已缓存 ${(st && st.count) || 0} 个真人 MP3 文件（${sizeStr}），重播零延迟且支持离线。`;
        });
      } else {
        cacheBtn.disabled = true;
        cacheDesc.textContent = '浏览器模式下直接流式播放有道真人音源。';
      }
    }
    document.getElementById('settings-modal').classList.remove('hidden');
  }

  function openSearchModal() {
    pauseAutoAdvanceOnModalOpen();
    closeAllModals(false);
    const modal = document.getElementById('search-modal');
    const input = document.getElementById('search-input');
    modal.classList.remove('hidden');
    input.value = '';
    searchSelectedIndex = 0;
    renderSearchResults('');
    setTimeout(() => input.focus(), 20);
  }

  function updateSearchSelection() {
    const box = document.getElementById('search-results');
    const items = box.querySelectorAll('.search-item');
    items.forEach((row, idx) => {
      const isSelected = idx === searchSelectedIndex;
      row.classList.toggle('active', isSelected);
      if (isSelected) {
        row.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function matchesWordQuery(w, q, qTokens) {
    if (!q) return true;
    const unitNum = w.unit ? w.unit.slice(1) : '';
    const bookAlias = w.book === 'B1' ? '选必一' : w.book === 'B2' ? '选必二' : '';
    const searchable = `${w.word} ${w.meaning || ''} ${w.book || ''} ${w.bookTitle || ''} ${bookAlias} ${w.unit || ''} Unit ${unitNum} U${unitNum} ${w.unitTitle || ''} ${w.book} ${w.unit} ${w.book} Unit ${unitNum}`.toLowerCase();
    return searchable.includes(q) || (qTokens.length > 1 && qTokens.every((t) => searchable.includes(t)));
  }

  function renderSearchResults(query) {
    const box = document.getElementById('search-results');
    const q = String(query || '').trim().toLowerCase();
    const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const now = Date.now();
    const allMatches = WORDS.filter((w) => matchesWordQuery(w, q, qTokens));
    const matches = allMatches.slice(0, 60);
    searchMatches = matches;
    searchSelectedIndex = 0;

    box.innerHTML = '';
    if (matches.length === 0) {
      box.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:18px;font-size:0.84rem;">未找到匹配词条</div>';
      return;
    }

    matches.forEach((w, idx) => {
      const c = state.cards[w.id];
      const cat = window.FSRS.getCardCategory(c, now);
      const stateLabel = { new: '新词', learning: '学习中', due: '待复习', review: '复习期', mastered: '已掌握' }[cat];
      const row = document.createElement('div');
      row.className = 'search-item' + (idx === searchSelectedIndex ? ' active' : '');
      const syl = getEffectiveSyllables(w);
      const showSyl = (state.settings.syllableMode || 'split') !== 'off' && syl && syl.includes('·');
      row.innerHTML = `
        <div class="search-item-main">
          <span class="search-item-word">${escapeHtml(w.word)}${showSyl ? ` <span class="search-item-syl">${escapeHtml(syl)}</span>` : ''} <span style="font-size:0.72rem;color:var(--text-muted);font-weight:400;">${w.book} U${w.unit.slice(1)}</span></span>
          <span class="search-item-def">${escapeHtml(w.pos ? w.pos + ' ' : '')}${escapeHtml(w.meaning)}</span>
        </div>
        <span class="badge state-${cat}">${stateLabel}</span>
      `;
      row.addEventListener('mouseenter', () => {
        searchSelectedIndex = idx;
        updateSearchSelection();
      });
      row.addEventListener('click', () => {
        document.getElementById('search-modal').classList.add('hidden');
        jumpToWord(w);
      });
      box.appendChild(row);
    });

    if (allMatches.length > 60) {
      const footer = document.createElement('div');
      footer.className = 'search-footer';
      footer.textContent = `仅显示前 60 / 共 ${allMatches.length} 条结果，可继续输入关键词缩小范围`;
      box.appendChild(footer);
    }
  }

  function deleteWordById(wordId) {
    const target = WORDS_BY_ID.get(wordId) || RAW_WORDS_BY_ID.get(wordId);
    if (!target) return;
    if (!Array.isArray(state.deletedIds)) state.deletedIds = [];
    if (!state.deletedIds.includes(wordId)) {
      state.deletedIds.push(wordId);
    }
    if (editingWordId === wordId) {
      editingWordId = null;
    }
    rebuildActiveWords();

    let activeDeleted = false;
    for (let idx = queue.length - 1; idx >= 0; idx--) {
      if (queue[idx].id !== wordId) continue;
      queue.splice(idx, 1);
      shiftSlotStatesOnDelete(idx);
      if (idx < pointer) {
        pointer = Math.max(0, pointer - 1);
      } else if (idx === pointer) {
        activeDeleted = true;
      }
    }

    if (activeDeleted || queue.length === 0 || pointer >= queue.length) {
      clearWordTimers();
      renderCurrentCard();
    } else {
      document.getElementById('queue-progress').textContent = `${pointer + 1} / ${queue.length}`;
      document.getElementById('progress-fill').style.width = `${Math.round((pointer / queue.length) * 100)}%`;
    }

    saveState();
    renderUnitStrip();
    updateMetrics();
    if (!document.getElementById('edit-modal').classList.contains('hidden')) {
      renderEditModal();
    }
    showToast(`已删除「${target.word}」（可在「编辑」中恢复）`);
  }

  function restoreWordById(wordId) {
    const target = RAW_WORDS_BY_ID.get(wordId);
    if (!target) return;
    if (!Array.isArray(state.deletedIds)) state.deletedIds = [];
    const next = state.deletedIds.filter((id) => id !== wordId);
    if (next.length === state.deletedIds.length) return;
    state.deletedIds = next;
    rebuildActiveWords();

    saveState();
    renderUnitStrip();
    updateMetrics();
    if (queue.length === 0 || pointer >= queue.length) {
      renderCurrentCard();
    }
    if (!document.getElementById('edit-modal').classList.contains('hidden')) {
      renderEditModal();
    }
    showToast(`已恢复「${target.word}」`);
  }

  function restoreAllDeletedWords() {
    if (!Array.isArray(state.deletedIds) || state.deletedIds.length === 0) return;
    const count = state.deletedIds.length;
    state.deletedIds = [];
    rebuildActiveWords();

    saveState();
    renderUnitStrip();
    updateMetrics();
    if (queue.length === 0 || pointer >= queue.length) {
      renderCurrentCard();
    }
    if (!document.getElementById('edit-modal').classList.contains('hidden')) {
      renderEditModal();
    }
    showToast(`已恢复全部 ${count} 个词汇`);
  }

  function saveWordEdit(wordId, formValues) {
    const raw = RAW_WORDS_BY_ID.get(wordId);
    if (!raw) return false;
    const prevActive = WORDS_BY_ID.get(wordId) || raw;
    const nextWord = String(formValues.word || '').trim();
    if (!nextWord || !/[a-zA-Z0-9]/.test(nextWord)) {
      showToast('拼写不能为空且至少包含一个字母或数字');
      return false;
    }
    const nextPos = String(formValues.pos || '').trim();
    const nextMeaning = String(formValues.meaning || '').trim();
    const nextPhonetic = String(formValues.phonetic || '').trim();
    const nextExtra = String(formValues.extra || '').trim();

    let nextSyllables = normalizeSyllableInput(formValues.syllables || '');
    if (!nextSyllables) {
      nextSyllables = nextWord === raw.word && raw.syllables ? raw.syllables : autoSyllabifyWord(nextWord);
    } else if (nextSyllables.replace(/·/g, '') !== nextWord) {
      if (nextWord !== prevActive.word && nextSyllables === getEffectiveSyllables(prevActive)) {
        nextSyllables = autoSyllabifyWord(nextWord);
      } else {
        showToast('音节划分去掉 · 后需与英文拼写完全一致');
        return false;
      }
    }

    if (!state.wordEdits || typeof state.wordEdits !== 'object') {
      state.wordEdits = {};
    }

    const isSameAsRaw =
      nextWord === raw.word &&
      nextSyllables === (raw.syllables || autoSyllabifyWord(raw.word)) &&
      nextPos === (raw.pos || '') &&
      nextMeaning === (raw.meaning || '') &&
      nextPhonetic === (raw.phonetic || '') &&
      nextExtra === (raw.extra || '');

    if (isSameAsRaw) {
      delete state.wordEdits[wordId];
    } else {
      state.wordEdits[wordId] = {
        word: nextWord,
        syllables: nextSyllables,
        pos: nextPos,
        meaning: nextMeaning,
        phonetic: nextPhonetic,
        extra: nextExtra
      };
    }

    rebuildActiveWords();
    const prevQueueItem = queue.find((item) => item.id === wordId);
    const spellingChanged = prevQueueItem && prevQueueItem.word !== nextWord;
    queue = queue.map((item) => WORDS_BY_ID.get(item.id) || item);
    if (spellingChanged) {
      slotStates.forEach((st, idx) => {
        if (st && st.id === wordId) slotStates.delete(idx);
      });
    }

    const activeItem = queue[pointer];
    if (activeItem && activeItem.id === wordId) {
      renderCurrentCard();
    }

    editingWordId = null;
    saveState();
    renderUnitStrip();
    updateMetrics();
    if (!document.getElementById('edit-modal').classList.contains('hidden')) {
      renderEditModal();
    }
    showToast(`已保存「${nextWord}」的修改`);
    return true;
  }

  function resetWordEdit(wordId) {
    const raw = RAW_WORDS_BY_ID.get(wordId);
    if (!raw || !state.wordEdits || !state.wordEdits[wordId]) return;
    delete state.wordEdits[wordId];
    rebuildActiveWords();
    const prevQueueItem = queue.find((item) => item.id === wordId);
    const spellingChanged = prevQueueItem && prevQueueItem.word !== raw.word;
    queue = queue.map((item) => WORDS_BY_ID.get(item.id) || item);
    if (spellingChanged) {
      slotStates.forEach((st, idx) => {
        if (st && st.id === wordId) slotStates.delete(idx);
      });
    }
    const activeItem = queue[pointer];
    if (activeItem && activeItem.id === wordId) {
      renderCurrentCard();
    }
    editingWordId = null;
    saveState();
    renderUnitStrip();
    updateMetrics();
    if (!document.getElementById('edit-modal').classList.contains('hidden')) {
      renderEditModal();
    }
    showToast(`已恢复「${raw.word}」为默认词条`);
  }

  function openEditModal(initialEditWordId) {
    pauseAutoAdvanceOnModalOpen();
    closeAllModals(false);
    const modal = document.getElementById('edit-modal');
    const input = document.getElementById('edit-search-input');
    editTab = 'active';
    editDisplayLimit = 80;
    editingWordId = initialEditWordId || null;
    document.getElementById('edit-book-filter').value = state.book === 'all' ? 'all' : state.book;
    document.getElementById('edit-unit-filter').value = state.unit === 'all' ? 'all' : state.unit;
    input.value = '';
    modal.classList.remove('hidden');
    renderEditModal();
    setTimeout(() => {
      if (editingWordId) {
        const firstField = document.querySelector('#edit-list .edit-inline-form input');
        if (firstField) {
          firstField.focus();
          return;
        }
      }
      input.focus();
    }, 20);
  }

  function renderEditModal() {
    const deletedSet = new Set(Array.isArray(state.deletedIds) ? state.deletedIds : []);
    document.getElementById('edit-active-count').textContent = String(WORDS.length);
    document.getElementById('edit-deleted-count').textContent = String(deletedSet.size);

    document.querySelectorAll('#edit-tabs .edit-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.editTab === editTab);
    });
    document.getElementById('btn-restore-all').classList.toggle('hidden', editTab !== 'deleted' || deletedSet.size === 0);

    const currentBar = document.getElementById('edit-current-bar');
    const activeItem = queue[pointer];
    if (activeItem && WORDS_BY_ID.has(activeItem.id)) {
      currentBar.classList.remove('hidden');
      document.getElementById('edit-current-word').textContent = activeItem.word;
      document.getElementById('edit-current-meaning').textContent = `${activeItem.pos ? activeItem.pos + ' ' : ''}${activeItem.meaning || ''}`;
    } else {
      currentBar.classList.add('hidden');
    }

    const bookFilter = document.getElementById('edit-book-filter').value;
    const unitFilter = document.getElementById('edit-unit-filter').value;
    const q = String(document.getElementById('edit-search-input').value || '').trim().toLowerCase();
    const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];

    const sourceList = editTab === 'deleted'
      ? RAW_WORDS.filter((w) => deletedSet.has(w.id))
      : WORDS;

    const filtered = sourceList.filter((w) => {
      if (bookFilter !== 'all' && w.book !== bookFilter) return false;
      if (unitFilter !== 'all' && w.unit !== unitFilter) return false;
      return matchesWordQuery(w, q, qTokens);
    });

    const listEl = document.getElementById('edit-list');
    listEl.innerHTML = '';

    if (filtered.length === 0) {
      const emptyMsg = editTab === 'deleted' ? '暂无已删除词汇' : '没有匹配的词汇';
      listEl.innerHTML = `<div style="text-align:center;color:var(--text-muted);padding:24px;font-size:0.84rem;">${emptyMsg}</div>`;
      return;
    }

    const visible = filtered.slice(0, editDisplayLimit);
    if (editingWordId && editTab === 'active' && !visible.some((w) => w.id === editingWordId)) {
      const pinned = filtered.find((w) => w.id === editingWordId) || WORDS_BY_ID.get(editingWordId);
      if (pinned) visible.unshift(pinned);
    }

    const now = Date.now();
    visible.forEach((w) => {
      const c = state.cards[w.id];
      const cat = window.FSRS.getCardCategory(c, now);
      const stateLabel = { new: '新词', learning: '学习中', due: '待复习', review: '复习期', mastered: '已掌握' }[cat];
      const isEdited = !!(state.wordEdits && state.wordEdits[w.id]);

      const itemEl = document.createElement('div');
      itemEl.className = 'edit-item';
      const syl = getEffectiveSyllables(w);
      const hasSyl = syl && syl.includes('·');
      itemEl.innerHTML = `
        <div class="edit-item-row">
          <div class="edit-item-main">
            <div class="edit-item-head">
              <span class="edit-item-word">${escapeHtml(w.word)}</span>
              ${hasSyl ? `<span class="edit-item-syl">${escapeHtml(syl)}</span>` : ''}
              <span class="edit-item-meta">${w.book} U${w.unit.slice(1)}</span>
              <span class="badge state-${cat}">${stateLabel}</span>
              ${isEdited ? '<span class="edit-item-edited">已修改</span>' : ''}
            </div>
            <div class="edit-item-def">${escapeHtml(w.pos ? w.pos + ' ' : '')}${escapeHtml(w.meaning || '')}${w.phonetic ? ' · ' + escapeHtml(w.phonetic) : ''}</div>
          </div>
          <div class="edit-item-actions"></div>
        </div>
      `;

      const actionsEl = itemEl.querySelector('.edit-item-actions');
      if (editTab === 'deleted') {
        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'secondary-btn btn-compact';
        restoreBtn.textContent = '恢复';
        restoreBtn.addEventListener('click', () => restoreWordById(w.id));
        actionsEl.appendChild(restoreBtn);
      } else {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'secondary-btn btn-compact';
        editBtn.textContent = editingWordId === w.id ? '收起' : '修改';
        editBtn.addEventListener('click', () => {
          editingWordId = editingWordId === w.id ? null : w.id;
          renderEditModal();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'secondary-btn btn-compact btn-danger';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', () => deleteWordById(w.id));

        actionsEl.appendChild(editBtn);
        actionsEl.appendChild(delBtn);

        if (editingWordId === w.id) {
          const form = document.createElement('form');
          form.className = 'edit-inline-form';
          form.innerHTML = `
            <div class="edit-field">
              <label>英文拼写</label>
              <input type="text" name="word" value="${escapeHtml(w.word)}" required autocomplete="off">
            </div>
            <div class="edit-field">
              <label>词性</label>
              <input type="text" name="pos" value="${escapeHtml(w.pos || '')}" placeholder="如 n. / v. / adj." autocomplete="off">
            </div>
            <div class="edit-field full">
              <label>音节划分（用 · 分隔，留空则自动划分）</label>
              <input type="text" name="syllables" value="${escapeHtml(syl)}" placeholder="如 a·muse·ment" autocomplete="off">
            </div>
            <div class="edit-field full">
              <label>中文释义</label>
              <input type="text" name="meaning" value="${escapeHtml(w.meaning || '')}" autocomplete="off">
            </div>
            <div class="edit-field">
              <label>音标</label>
              <input type="text" name="phonetic" value="${escapeHtml(w.phonetic || '')}" autocomplete="off">
            </div>
            <div class="edit-field">
              <label>补充说明（拼完展示）</label>
              <input type="text" name="extra" value="${escapeHtml(w.extra || '')}" autocomplete="off">
            </div>
            <div class="edit-form-actions">
              ${isEdited ? '<button type="button" class="text-btn btn-reset-word">恢复默认</button>' : ''}
              <button type="button" class="secondary-btn btn-compact btn-cancel-edit">取消</button>
              <button type="submit" class="primary-btn btn-compact">保存</button>
            </div>
          `;
          form.addEventListener('submit', (e) => {
            e.preventDefault();
            saveWordEdit(w.id, {
              word: form.elements.word.value,
              syllables: form.elements.syllables.value,
              pos: form.elements.pos.value,
              meaning: form.elements.meaning.value,
              phonetic: form.elements.phonetic.value,
              extra: form.elements.extra.value
            });
          });
          form.querySelector('.btn-cancel-edit').addEventListener('click', () => {
            editingWordId = null;
            renderEditModal();
          });
          const resetBtn = form.querySelector('.btn-reset-word');
          if (resetBtn) {
            resetBtn.addEventListener('click', () => resetWordEdit(w.id));
          }
          itemEl.appendChild(form);
        }
      }

      listEl.appendChild(itemEl);
    });

    if (filtered.length > editDisplayLimit) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'text-btn';
      moreBtn.style.alignSelf = 'center';
      moreBtn.style.margin = '4px 0';
      moreBtn.textContent = `显示更多（当前 ${visible.length} / 共 ${filtered.length} 条）`;
      moreBtn.addEventListener('click', () => {
        editDisplayLimit += 100;
        renderEditModal();
      });
      listEl.appendChild(moreBtn);
    }
  }

  function exportData() {
    if (window.StorageEngine && window.StorageEngine.isDesktop()) {
      window.DesktopAPI.exportJson(state)
        .then((res) => {
          if (res && res.ok) {
            showToast('已导出 JSON 备份文件');
          } else if (res && !res.ok && !res.cancelled) {
            showToast(res.error || '导出 JSON 失败');
          }
        })
        .catch(() => {
          showToast('导出 JSON 失败');
        });
      return;
    }
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fsrs-spelling-backup-${todayKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 JSON 备份文件');
  }

  function applyImportedData(parsed) {
    if (!parsed || typeof parsed !== 'object' || !parsed.cards || typeof parsed.cards !== 'object' || Array.isArray(parsed.cards)) {
      showToast('备份文件格式不正确');
      return false;
    }
    clearWordTimers();
    applyParsedState(parsed);
    sessionCorrect = 0;
    sessionAttempts = 0;
    streak = 0;
    saveState();
    applyTheme();
    updateToolbarUI();
    renderUnitStrip();
    buildQueue(true);
    if (!document.getElementById('settings-modal').classList.contains('hidden')) {
      openSettingsModal();
    }
    showToast('备份数据已恢复');
    return true;
  }

  function importData(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        applyImportedData(parsed);
      } catch (e) {
        showToast('导入失败，请检查 JSON 文件');
      }
    };
    reader.readAsText(file);
  }

  function bindEvents() {
    // Topbar actions
    document.getElementById('btn-sfx').addEventListener('click', () => {
      const cur = state.settings.soundProfile || 'tactile';
      const next = SOUND_ORDER[(SOUND_ORDER.indexOf(cur) + 1) % SOUND_ORDER.length];
      state.settings.soundProfile = next;
      saveState();
      updateToolbarUI();
      if (next !== 'off') {
        window.SoundEngine.playKey(next, 'key');
      }
      showToast('键盘音效：' + (SOUND_LABELS[next] || next));
      focusInput();
    });

    function applySyllableModeChange(nextMode) {
      const mode = SYLLABLE_ORDER.includes(nextMode) ? nextMode : 'split';
      state.settings.syllableMode = mode;
      saveState();
      updateToolbarUI();
      if (queue[pointer]) {
        renderSlots(-1);
        if (completedWord || peekVisible) {
          renderRevealBanner(document.getElementById('hint-banner'), queue[pointer]);
        }
      }
      renderErrorDrawer();
      const toastMap = {
        split: '音节助记：拼写分段 + 拼完展示',
        after: '音节助记：仅拼完与提示时展示',
        off: '已关闭音节划分'
      };
      showToast(toastMap[mode]);
    }

    document.getElementById('btn-hint-mode').addEventListener('click', () => {
      const order = ['first', 'full', 'none'];
      const next = order[(order.indexOf(state.settings.hintMode) + 1) % order.length];
      state.settings.hintMode = next;
      saveState();
      updateToolbarUI();
      renderSlots(-1);
      focusInput();
    });

    document.getElementById('btn-syllables').addEventListener('click', () => {
      const cur = SYLLABLE_ORDER.includes(state.settings.syllableMode) ? state.settings.syllableMode : 'split';
      const next = SYLLABLE_ORDER[(SYLLABLE_ORDER.indexOf(cur) + 1) % SYLLABLE_ORDER.length];
      applySyllableModeChange(next);
      focusInput();
    });

    document.getElementById('btn-theme').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyTheme();
      focusInput();
    });

    document.getElementById('btn-search').addEventListener('click', openSearchModal);
    const searchInput = document.getElementById('search-input');
    searchInput.addEventListener('input', (e) => {
      renderSearchResults(e.target.value);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (searchMatches.length > 0) {
          searchSelectedIndex = Math.min(searchMatches.length - 1, searchSelectedIndex + 1);
          updateSearchSelection();
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (searchMatches.length > 0) {
          searchSelectedIndex = Math.max(0, searchSelectedIndex - 1);
          updateSearchSelection();
        }
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const targetWord = searchMatches[searchSelectedIndex];
        if (targetWord) {
          document.getElementById('search-modal').classList.add('hidden');
          jumpToWord(targetWord);
        }
      }
    });
    document.getElementById('btn-stats').addEventListener('click', openStatsModal);
    document.getElementById('btn-settings').addEventListener('click', openSettingsModal);
    document.getElementById('btn-edit').addEventListener('click', () => openEditModal(null));

    document.querySelectorAll('#edit-tabs .edit-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        editTab = btn.dataset.editTab === 'deleted' ? 'deleted' : 'active';
        editDisplayLimit = 80;
        editingWordId = null;
        renderEditModal();
      });
    });
    document.getElementById('edit-book-filter').addEventListener('change', () => {
      editDisplayLimit = 80;
      renderEditModal();
    });
    document.getElementById('edit-unit-filter').addEventListener('change', () => {
      editDisplayLimit = 80;
      renderEditModal();
    });
    document.getElementById('edit-search-input').addEventListener('input', () => {
      editDisplayLimit = 80;
      renderEditModal();
    });
    document.getElementById('btn-restore-all').addEventListener('click', restoreAllDeletedWords);
    document.getElementById('btn-edit-current-word').addEventListener('click', () => {
      const item = queue[pointer];
      if (!item) return;
      editTab = 'active';
      editingWordId = item.id;
      document.getElementById('edit-book-filter').value = 'all';
      document.getElementById('edit-unit-filter').value = 'all';
      document.getElementById('edit-search-input').value = '';
      renderEditModal();
      const firstField = document.querySelector('#edit-list .edit-inline-form input');
      if (firstField) firstField.focus();
    });
    document.getElementById('btn-delete-current-modal').addEventListener('click', () => {
      const item = queue[pointer];
      if (item) deleteWordById(item.id);
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.close).classList.add('hidden');
        focusInput();
      });
    });

    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) {
          bd.classList.add('hidden');
          focusInput();
        }
      });
    });

    // Book & mode selectors
    document.querySelectorAll('#book-selector .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.book = btn.dataset.book;
        state.unit = 'all';
        saveState();
        updateToolbarUI();
        renderUnitStrip();
        buildQueue(true);
      });
    });

    document.querySelectorAll('#mode-selector .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mode = btn.dataset.mode;
        saveState();
        updateToolbarUI();
        buildQueue(true);
      });
    });

    // Stage buttons
    document.getElementById('btn-speak').addEventListener('click', () => {
      if (queue[pointer]) {
        speakWord(queue[pointer].word, true);
      }
      focusInput();
    });
    document.getElementById('card-phonetic').addEventListener('click', () => {
      if (queue[pointer]) {
        speakWord(queue[pointer].word, true);
      }
      focusInput();
    });
    const hiddenInput = document.getElementById('hidden-input');
    hiddenInput.addEventListener('compositionstart', () => {
      const now = Date.now();
      if (now - lastImeToastAt > 3000) {
        lastImeToastAt = now;
        showToast('检测到中文输入法，请切换至英文输入');
      }
    });
    hiddenInput.addEventListener('compositionend', (e) => {
      e.target.value = '';
    });
    hiddenInput.addEventListener('input', (e) => {
      if (e.isComposing) return;
      const raw = String(e.target.value || '');
      e.target.value = '';
      if (!raw) return;
      const chars = raw.match(/[a-zA-Z0-9]/g);
      if (!chars) return;
      for (const c of chars) {
        if (completedWord || isErrorFlashing || isAnyModalOpen() || !queue[pointer]) break;
        handleCharInput(c);
      }
    });

    document.getElementById('typing-area').addEventListener('click', focusInput);
    document.getElementById('btn-peek').addEventListener('click', togglePeek);
    document.getElementById('btn-clear').addEventListener('click', () => {
      if (!completedWord && queue[pointer]) {
        clearWordTimers();
        typedChars = [];
        wrongAttemptText = '';
        const banner = document.getElementById('hint-banner');
        if (banner.classList.contains('error-text')) {
          banner.className = 'hint-banner';
          banner.textContent = getDefaultHintText(queue[pointer], false);
        }
        renderSlots(-1);
      }
      focusInput();
    });
    document.getElementById('btn-delete-current').addEventListener('click', () => {
      const item = queue[pointer];
      if (item) {
        deleteWordById(item.id);
      }
      focusInput();
    });
    document.getElementById('btn-skip').addEventListener('click', skipWord);

    document.querySelectorAll('.rate-btn').forEach((btn) => {
      btn.addEventListener('click', () => applyRating(Number(btn.dataset.rating)));
    });

    document.getElementById('btn-continue-new').addEventListener('click', () => {
      const action = document.getElementById('btn-continue-new').dataset.action;
      if (action === 'waiting-learning') {
        buildQueue(true, { includeWaitingLearning: true });
      } else {
        buildQueue(true);
      }
    });
    document.getElementById('btn-restart-mode').addEventListener('click', () => {
      const contAction = document.getElementById('btn-continue-new').dataset.action;
      if (state.mode !== 'fsrs' || contAction === 'next-batch') {
        sessionCorrect = 0;
        sessionAttempts = 0;
        streak = 0;
      }
      buildQueue(true);
    });

    // Drawer
    document.getElementById('btn-toggle-drawer').addEventListener('click', (e) => {
      const wrap = document.getElementById('error-table-wrap');
      const hidden = wrap.classList.toggle('hidden');
      e.target.textContent = hidden ? '展开' : '收起';
      focusInput();
    });
    document.getElementById('btn-practice-errors').addEventListener('click', () => {
      state.mode = 'errors';
      saveState();
      updateToolbarUI();
      buildQueue(true);
    });

    // Settings inputs
    document.getElementById('set-retention').addEventListener('change', (e) => {
      state.settings.desiredRetention = Number(e.target.value);
      saveState();
      showToast('已更新目标留存率');
    });
    document.getElementById('set-daily-new').addEventListener('change', (e) => {
      const val = Math.min(200, Math.max(5, Math.round(Number(e.target.value) || 25)));
      e.target.value = String(val);
      state.settings.dailyNewLimit = val;
      saveState();
      if (state.mode === 'fsrs') {
        buildQueue(true);
      }
    });
    document.getElementById('set-accent').addEventListener('change', (e) => {
      state.settings.accent = e.target.value;
      saveState();
      if (queue[pointer]) {
        speakWord(queue[pointer].word, false);
      }
    });
    document.getElementById('btn-clear-audio-cache').addEventListener('click', async () => {
      if (window.SoundEngine && typeof window.SoundEngine.clearMemoryCache === 'function') {
        window.SoundEngine.clearMemoryCache();
      }
      if (window.DesktopAPI && typeof window.DesktopAPI.clearAudioCache === 'function') {
        const res = await window.DesktopAPI.clearAudioCache();
        showToast(`已清理 ${(res && res.removed) || 0} 个发音缓存`);
        openSettingsModal();
      }
    });
    document.getElementById('set-sound-profile').addEventListener('change', (e) => {
      state.settings.soundProfile = e.target.value;
      saveState();
      updateToolbarUI();
      if (e.target.value !== 'off') {
        window.SoundEngine.playDemoSequence(e.target.value);
      }
    });
    document.getElementById('set-syllable-mode').addEventListener('change', (e) => {
      applySyllableModeChange(e.target.value);
    });
    document.getElementById('btn-test-sfx').addEventListener('click', () => {
      const sp = document.getElementById('set-sound-profile').value;
      if (sp === 'off') {
        showToast('请先选择一种轴体音效');
        return;
      }
      window.SoundEngine.playDemoSequence(sp);
    });
    document.getElementById('set-autospeak').addEventListener('change', (e) => {
      state.settings.autoSpeak = e.target.value;
      saveState();
    });
    document.getElementById('set-autoadvance').addEventListener('change', (e) => {
      state.settings.autoAdvance = e.target.value;
      saveState();
      showToast(e.target.value === 'off' ? '已关闭自动下一词' : '已开启自动下一词');
    });
    document.getElementById('btn-bind-file').addEventListener('click', async () => {
      if (!window.StorageEngine) return;
      if (window.StorageEngine.isDesktop()) {
        await window.DesktopAPI.openDataFolder();
        return;
      }
      if (window.StorageEngine.hasBoundFile()) {
        window.StorageEngine.unbindBackupFile();
        openSettingsModal();
        setSaveIndicator('已双重保存', false);
        showToast('已解除本地文件绑定');
        return;
      }
      const res = await window.StorageEngine.bindBackupFile(Object.assign({}, state, { savedAt: Date.now() }));
      if (res.ok) {
        openSettingsModal();
        setSaveIndicator('已同步文件', false);
        showToast(`已绑定：${res.name}`);
      } else if (!res.cancelled && res.reason) {
        showToast(res.reason);
      }
    });
    document.getElementById('set-strict').addEventListener('change', (e) => {
      state.settings.strictMode = e.target.value;
      saveState();
    });
    document.getElementById('btn-export').addEventListener('click', exportData);
    document.getElementById('btn-import').addEventListener('click', () => {
      if (window.StorageEngine && window.StorageEngine.isDesktop()) {
        window.DesktopAPI.importJson().then((res) => {
          if (res && res.ok) {
            applyImportedData(res.data);
          } else if (res && res.error) {
            showToast(res.error);
          }
        });
        return;
      }
      document.getElementById('import-file').click();
    });
    document.getElementById('import-file').addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        importData(e.target.files[0]);
        e.target.value = '';
      }
    });
    document.getElementById('btn-reset-all').addEventListener('click', () => {
      if (confirm('确定要清空所有 FSRS 记忆记录和错词统计吗？此操作无法撤销。')) {
        clearWordTimers();
        state.cards = {};
        state.history = {};
        state.session = null;
        state.daily = { date: todayKey(), reps: 0, newCount: 0 };
        sessionCorrect = 0;
        sessionAttempts = 0;
        streak = 0;
        if (window.StorageEngine) {
          window.StorageEngine.clearAll();
        }
        saveState();
        renderUnitStrip();
        document.getElementById('settings-modal').classList.add('hidden');
        buildQueue(true);
        showToast('已重置全部学习记录');
      }
    });

    // Global keyboard handling
    window.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;

      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        const searchOpen = !document.getElementById('search-modal').classList.contains('hidden');
        if (searchOpen) {
          closeAllModals(true);
        } else {
          openSearchModal();
        }
        return;
      }

      const statsOpen = !document.getElementById('stats-modal').classList.contains('hidden');
      const settingsOpen = !document.getElementById('settings-modal').classList.contains('hidden');
      const searchOpen = !document.getElementById('search-modal').classList.contains('hidden');
      const editOpen = !document.getElementById('edit-modal').classList.contains('hidden');
      if (statsOpen || settingsOpen || searchOpen || editOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeAllModals(true);
          return;
        }
        if (e.key === 'Enter' && !searchOpen && !editOpen) {
          e.preventDefault();
        }
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        if (queue[pointer]) {
          speakWord(queue[pointer].word, true);
        }
        return;
      }

      if (e.altKey && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        togglePeek();
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        skipWord();
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        skipWord();
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (pointer > 0) {
          clearWordTimers();
          pointer--;
          saveState();
          renderCurrentCard();
        }
        return;
      }

      if (e.repeat) return;

      if (completedWord) {
        if (['1', '2', '3', '4'].includes(e.key)) {
          e.preventDefault();
          const item = queue[pointer];
          const slotState = slotStates.get(pointer);
          if (slotState && item && slotState.id === item.id && slotState.rated) {
            return;
          }
          applyRating(Number(e.key));
          return;
        }
        if (e.key === ' ' || e.code === 'Space' || e.key === 'Enter') {
          e.preventDefault();
          const item = queue[pointer];
          const slotState = slotStates.get(pointer);
          if (slotState && item && slotState.id === item.id && slotState.rated) {
            clearWordTimers();
            pointer++;
            saveState();
            renderCurrentCard();
          } else {
            applyRating(suggestedRating);
          }
          return;
        }
        return;
      }

      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        playKeySfx('space');
        return;
      }

      if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
        return;
      }

      if (e.key.length === 1 && /^[a-zA-Z0-9]$/.test(e.key)) {
        e.preventDefault();
        handleCharInput(e.key);
      }
    });
  }

  async function init() {
    const syncData = loadState();
    updateToolbarUI();
    bindEvents();

    // Auto-recover from Desktop disk JSON (preferred) or IndexedDB BEFORE building queue/saving
    if (window.StorageEngine && window.StorageEngine.isDesktop()) {
      let res = null;
      try {
        res = await window.StorageEngine.loadDesktop();
      } catch (_) {}

      const hasDiskData = !!(
        res &&
        res.data &&
        typeof res.data === 'object' &&
        res.data.cards &&
        !Array.isArray(res.data.cards)
      );

      if (hasDiskData) {
        applyParsedState(res.data);
        applyTheme();
        updateToolbarUI();
        renderUnitStrip();
        restoreSessionOrBuildQueue();
        setSaveIndicator('已写入硬盘', false);
      } else {
        // First run inside Electron: migrate existing localStorage/brand-new state to disk without clobbering session
        renderUnitStrip();
        const rebuilt = restoreSessionOrBuildQueue();
        if (!rebuilt) {
          saveState();
        }
        setSaveIndicator('已写入硬盘', false);
      }
    } else if (window.StorageEngine) {
      let idbData = null;
      try {
        idbData = await window.StorageEngine.loadIDB();
      } catch (_) {}

      const syncTime = syncData && syncData.savedAt ? syncData.savedAt : 0;
      const idbTime = idbData && idbData.savedAt ? idbData.savedAt : 0;
      const hasValidIdb = !!(
        idbData &&
        typeof idbData === 'object' &&
        idbData.cards &&
        !Array.isArray(idbData.cards)
      );
      const hasValidSync = !!(
        syncData &&
        typeof syncData === 'object' &&
        syncData.cards &&
        !Array.isArray(syncData.cards)
      );

      if (hasValidIdb && (!hasValidSync || idbTime > syncTime)) {
        applyParsedState(idbData);
        applyTheme();
        updateToolbarUI();
        renderUnitStrip();
        restoreSessionOrBuildQueue();
        setSaveIndicator('已从本地库恢复', false);
        showToast('已从 IndexedDB 自动恢复最新学习记录');
      } else {
        renderUnitStrip();
        restoreSessionOrBuildQueue();
      }
    } else {
      renderUnitStrip();
      restoreSessionOrBuildQueue();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
