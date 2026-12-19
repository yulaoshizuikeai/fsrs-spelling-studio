/**
 * FSRS-5 / FSRS-6 (Free Spaced Repetition Scheduler) Core Engine
 * Supports:
 *   - 19-parameter FSRS-5 power-law forgetting curve (decay = -0.5, factor = 19/81)
 *   - 21-parameter FSRS-6 power-law forgetting curve (decay = -w[20], factor = 0.9^(1/decay) - 1)
 *   - Configurable learningSteps / relearningSteps
 *   - Single-source-of-truth queue counting, leech detection, rating suggestion, revlog & retention
 * State machine: New (0), Learning (1), Review (2), Relearning (3).
 */
(function (global) {
  'use strict';

  const DEFAULT_WEIGHTS = [
    0.40255, 1.18385, 3.173, 15.69105,
    7.1949, 0.5345, 1.4604, 0.0046,
    1.54575, 0.1192, 1.01925, 1.9395,
    0.11, 0.29605, 2.2698, 0.2315,
    2.9898, 0.51655, 0.6621
  ];

  // Standard 21-parameter FSRS-6 default weights (w[19] short-term exponent, w[20] decay)
  const DEFAULT_WEIGHTS_V6 = [
    0.212, 1.2931, 2.3065, 8.2956,
    6.4133, 0.8334, 3.0194, 0.001,
    1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014,
    1.8729, 0.5425, 0.0912, 0.0658,
    0.1542
  ];

  const DEFAULT_LEARNING_STEPS = [1, 5, 10];
  const DEFAULT_RELEARNING_STEPS = [10];

  const FACTOR = 19 / 81;
  const DECAY = -0.5;
  const MS_PER_MIN = 60 * 1000;
  const MS_PER_DAY = 24 * 60 * 60 * 1000;

  const State = {
    New: 0,
    Learning: 1,
    Review: 2,
    Relearning: 3
  };

  const Rating = {
    Again: 1,
    Hard: 2,
    Good: 3,
    Easy: 4
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function cloneErrorPositions(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    const keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = Number(raw[k]);
      if (Number.isFinite(v) && v > 0) {
        out[k] = v;
      }
    }
    return out;
  }

  function cloneWrongHistory(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.map((item) => {
      if (item && typeof item === 'object') {
        return Object.assign({}, item);
      }
      return item;
    });
  }

  function createEmptyCard(nowMs) {
    const t = typeof nowMs === 'number' ? nowMs : Date.now();
    return {
      due: t,
      stability: 0,
      difficulty: 0,
      elapsed_days: 0,
      scheduled_days: 0,
      reps: 0,
      lapses: 0,
      state: State.New,
      last_review: null,
      // Practice metadata
      total_errors: 0,
      last_wrong_input: '',
      error_resolved: false,
      step: 0,
      error_positions: {},
      wrong_history: [],
      error_rounds: 0,
      clean_streak: 0,
      last_duration_ms: 0
    };
  }

  function normalizeCard(raw) {
    if (!raw || typeof raw !== 'object') return createEmptyCard();
    return {
      due: Number.isFinite(raw.due) ? raw.due : Date.now(),
      stability: Number.isFinite(raw.stability) ? raw.stability : 0,
      difficulty: Number.isFinite(raw.difficulty) ? raw.difficulty : 0,
      elapsed_days: Number.isFinite(raw.elapsed_days) ? raw.elapsed_days : 0,
      scheduled_days: Number.isFinite(raw.scheduled_days) ? raw.scheduled_days : 0,
      reps: Number.isFinite(raw.reps) ? raw.reps : 0,
      lapses: Number.isFinite(raw.lapses) ? raw.lapses : 0,
      state: Number.isFinite(raw.state) ? raw.state : State.New,
      last_review: Number.isFinite(raw.last_review) ? raw.last_review : null,
      total_errors: Number.isFinite(raw.total_errors) ? raw.total_errors : 0,
      last_wrong_input: typeof raw.last_wrong_input === 'string' ? raw.last_wrong_input : '',
      error_resolved: Boolean(raw.error_resolved),
      step: Number.isFinite(raw.step) ? raw.step : 0,
      error_positions: cloneErrorPositions(raw.error_positions),
      wrong_history: cloneWrongHistory(raw.wrong_history),
      error_rounds: Number.isFinite(raw.error_rounds) ? raw.error_rounds : 0,
      clean_streak: Number.isFinite(raw.clean_streak) ? raw.clean_streak : 0,
      last_duration_ms: Number.isFinite(raw.last_duration_ms) ? raw.last_duration_ms : 0
    };
  }

  function cloneCard(card) {
    return normalizeCard(card);
  }

  function getDecayAndFactor(w) {
    if (Array.isArray(w) && w.length >= 21 && Number.isFinite(w[20]) && w[20] > 0) {
      const decay = -w[20];
      const factor = Math.pow(0.9, 1 / decay) - 1;
      return { decay, factor };
    }
    return { decay: DECAY, factor: FACTOR };
  }

  function normalizeSteps(steps, fallback) {
    if (!Array.isArray(steps) || steps.length === 0) return fallback.slice();
    const cleaned = steps.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
    return cleaned.length > 0 ? cleaned : fallback.slice();
  }

  function forgettingCurve(elapsedDays, stability, w) {
    if (!stability || stability <= 0) return 0;
    const { decay, factor } = getDecayAndFactor(w);
    return Math.pow(1 + factor * (Math.max(0, elapsedDays) / stability), decay);
  }

  function getRetrievability(card, nowMs, options) {
    if (!card || card.state === State.New || !card.last_review || !card.stability) {
      return 0;
    }
    const w = Array.isArray(options) ? options : (options && options.weights);
    const elapsedDays = Math.max(0, (nowMs - card.last_review) / MS_PER_DAY);
    return forgettingCurve(elapsedDays, card.stability, w);
  }

  function initStability(w, rating) {
    return Math.max(0.1, w[rating - 1]);
  }

  function initDifficulty(w, rating) {
    return clamp(w[4] - Math.exp(w[5] * (rating - 1)) + 1, 1, 10);
  }

  function nextDifficulty(w, d, rating) {
    const deltaD = -w[6] * (rating - 3);
    const dPrime = d + deltaD * ((10 - d) / 9);
    const meanReverted = w[7] * initDifficulty(w, Rating.Easy) + (1 - w[7]) * dPrime;
    return clamp(meanReverted, 1, 10);
  }

  function shortTermStability(w, s, rating) {
    let inc = Math.exp(w[17] * (rating - 3 + w[18]));
    if (w.length >= 20 && Number.isFinite(w[19])) {
      inc *= Math.pow(s, -w[19]);
      if (rating >= Rating.Good) {
        inc = Math.max(1, inc);
      }
    }
    return Math.max(0.1, s * inc);
  }

  function nextRecallStability(w, d, s, r, rating) {
    const hardPenalty = rating === Rating.Hard ? w[15] : 1;
    const easyBonus = rating === Rating.Easy ? w[16] : 1;
    const multiplier =
      Math.exp(w[8]) *
      (11 - d) *
      Math.pow(s, -w[9]) *
      (Math.exp((1 - r) * w[10]) - 1) *
      hardPenalty *
      easyBonus;
    return Math.max(0.1, s * (1 + multiplier));
  }

  function nextForgetStability(w, d, s, r) {
    const sMin = s / Math.exp(w[17] * w[18]);
    const raw =
      w[11] *
      Math.pow(d, -w[12]) *
      (Math.pow(s + 1, w[13]) - 1) *
      Math.exp((1 - r) * w[14]);
    return Math.max(0.1, Math.min(sMin, raw));
  }

  function nextIntervalDays(stability, desiredRetention, maxInterval, w) {
    const ret = clamp(desiredRetention || 0.9, 0.7, 0.99);
    const { decay, factor } = getDecayAndFactor(w);
    const raw = (stability / factor) * (Math.pow(ret, 1 / decay) - 1);
    return clamp(Math.round(raw), 1, maxInterval || 36500);
  }

  function schedule(cardInput, rating, nowMs, options) {
    const opts = options || {};
    const w = Array.isArray(opts.weights) && opts.weights.length >= 19 ? opts.weights : DEFAULT_WEIGHTS;
    const learningSteps = normalizeSteps(opts.learningSteps, DEFAULT_LEARNING_STEPS);
    const relearningSteps = normalizeSteps(opts.relearningSteps, DEFAULT_RELEARNING_STEPS);
    const desiredRetention = opts.desiredRetention || 0.9;
    const maxInterval = opts.maxInterval || 36500;
    const now = typeof nowMs === 'number' ? nowMs : Date.now();

    const prev = cloneCard(cardInput);
    const next = cloneCard(prev);
    const elapsedDays = prev.last_review ? Math.max(0, (now - prev.last_review) / MS_PER_DAY) : 0;

    next.elapsed_days = Number(elapsedDays.toFixed(4));
    next.last_review = now;
    next.reps = prev.reps + 1;

    const learnAgainMin = learningSteps[0];
    const learnHardNewMin = learningSteps.length >= 3
      ? learningSteps[1]
      : learningSteps.length === 2
        ? Math.round((learningSteps[0] + learningSteps[1]) / 2)
        : Math.max(1, Math.round(learningSteps[0] * 1.5));
    const learnGoodMin = learningSteps.length >= 3
      ? learningSteps[2]
      : learningSteps[learningSteps.length - 1];
    const learnHardStep0Min = learningSteps.length >= 3
      ? Math.round((learningSteps[0] + learningSteps[2]) / 2)
      : learnHardNewMin;
    const learnHardStep1Min = learningSteps[learningSteps.length - 1];

    if (prev.state === State.New) {
      next.stability = initStability(w, rating);
      next.difficulty = initDifficulty(w, rating);

      if (rating === Rating.Again) {
        next.state = State.Learning;
        next.step = 0;
        next.scheduled_days = 0;
        next.due = now + learnAgainMin * MS_PER_MIN;
      } else if (rating === Rating.Hard) {
        next.state = State.Learning;
        next.step = 0;
        next.scheduled_days = 0;
        next.due = now + learnHardNewMin * MS_PER_MIN;
      } else if (rating === Rating.Good) {
        if (learningSteps.length >= 2) {
          next.state = State.Learning;
          next.step = 1;
          next.scheduled_days = 0;
          next.due = now + learnGoodMin * MS_PER_MIN;
        } else {
          next.state = State.Learning;
          next.step = 0;
          next.scheduled_days = 0;
          next.due = now + learningSteps[0] * MS_PER_MIN;
        }
      } else {
        const ivl = nextIntervalDays(next.stability, desiredRetention, maxInterval, w);
        next.state = State.Review;
        next.step = 0;
        next.scheduled_days = ivl;
        next.due = now + ivl * MS_PER_DAY;
      }
      return next;
    }

    if (prev.state === State.Learning || prev.state === State.Relearning) {
      const prevDifficulty = prev.difficulty || 5;
      if (elapsedDays >= 1) {
        const prevStability = prev.stability || 1;
        const r = forgettingCurve(elapsedDays, prevStability, w);
        if (rating === Rating.Again) {
          next.stability = nextForgetStability(w, prevDifficulty, prevStability, r);
        } else {
          next.stability = nextRecallStability(w, prevDifficulty, prevStability, r, rating);
        }
      } else {
        next.stability = shortTermStability(w, prev.stability || 0.4, rating);
      }
      next.difficulty = nextDifficulty(w, prevDifficulty, rating);

      if (prev.state === State.Relearning) {
        const curStep = clamp(prev.step || 0, 0, relearningSteps.length - 1);
        if (rating === Rating.Again) {
          next.state = State.Relearning;
          next.step = 0;
          next.scheduled_days = 0;
          next.due = now + relearningSteps[0] * MS_PER_MIN;
        } else if (rating === Rating.Hard) {
          const hardMin = curStep + 1 < relearningSteps.length
            ? Math.round((relearningSteps[curStep] + relearningSteps[curStep + 1]) / 2)
            : relearningSteps[curStep];
          next.state = State.Relearning;
          next.step = curStep;
          next.scheduled_days = 0;
          next.due = now + hardMin * MS_PER_MIN;
        } else if (rating === Rating.Good) {
          if (curStep + 1 < relearningSteps.length) {
            next.state = State.Relearning;
            next.step = curStep + 1;
            next.scheduled_days = 0;
            next.due = now + relearningSteps[curStep + 1] * MS_PER_MIN;
          } else {
            const ivl = nextIntervalDays(next.stability, desiredRetention, maxInterval, w);
            next.state = State.Review;
            next.step = 0;
            next.scheduled_days = ivl;
            next.due = now + ivl * MS_PER_DAY;
          }
        } else {
          const ivl = Math.max(
            nextIntervalDays(next.stability, desiredRetention, maxInterval, w) + 1,
            4
          );
          next.state = State.Review;
          next.step = 0;
          next.scheduled_days = Math.min(ivl, maxInterval);
          next.due = now + next.scheduled_days * MS_PER_DAY;
        }
        return next;
      }

      // State.Learning
      if (rating === Rating.Again) {
        next.step = 0;
        next.scheduled_days = 0;
        next.due = now + learnAgainMin * MS_PER_MIN;
        next.state = prev.state;
      } else if (rating === Rating.Hard) {
        next.step = prev.step || 0;
        next.scheduled_days = 0;
        next.due = now + (prev.step ? learnHardStep1Min : learnHardStep0Min) * MS_PER_MIN;
        next.state = prev.state;
      } else if (rating === Rating.Good) {
        if ((prev.step || 0) === 0 && learningSteps.length >= 2) {
          next.state = State.Learning;
          next.step = 1;
          next.scheduled_days = 0;
          next.due = now + learnGoodMin * MS_PER_MIN;
        } else {
          const ivl = nextIntervalDays(next.stability, desiredRetention, maxInterval, w);
          next.state = State.Review;
          next.step = 0;
          next.scheduled_days = ivl;
          next.due = now + ivl * MS_PER_DAY;
        }
      } else {
        const ivl = Math.max(
          nextIntervalDays(next.stability, desiredRetention, maxInterval, w) + 1,
          4
        );
        next.state = State.Review;
        next.step = 0;
        next.scheduled_days = Math.min(ivl, maxInterval);
        next.due = now + next.scheduled_days * MS_PER_DAY;
      }
      return next;
    }

    // State.Review
    const r = forgettingCurve(elapsedDays, prev.stability || 1, w);
    next.difficulty = nextDifficulty(w, prev.difficulty || 5, rating);

    if (rating === Rating.Again) {
      next.lapses = prev.lapses + 1;
      next.stability = nextForgetStability(w, prev.difficulty || 5, prev.stability || 1, r);
      next.state = State.Relearning;
      next.step = 0;
      next.scheduled_days = 0;
      next.due = now + relearningSteps[0] * MS_PER_MIN;
    } else {
      next.stability = nextRecallStability(w, prev.difficulty || 5, prev.stability || 1, r, rating);
      let ivl = nextIntervalDays(next.stability, desiredRetention, maxInterval, w);
      if (rating === Rating.Hard) {
        ivl = Math.max(1, Math.min(ivl, Math.max(1, Math.round((prev.scheduled_days || 1) * 1.2))));
      } else if (rating === Rating.Easy) {
        ivl = Math.max(ivl, (prev.scheduled_days || 1) + 1);
      }
      next.state = State.Review;
      next.step = 0;
      next.scheduled_days = Math.min(ivl, maxInterval);
      next.due = now + next.scheduled_days * MS_PER_DAY;
    }

    return next;
  }

  function previewAll(cardInput, nowMs, options) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    return {
      1: schedule(cardInput, Rating.Again, now, options),
      2: schedule(cardInput, Rating.Hard, now, options),
      3: schedule(cardInput, Rating.Good, now, options),
      4: schedule(cardInput, Rating.Easy, now, options)
    };
  }

  function formatInterval(ms) {
    const diff = Math.max(0, ms);
    const mins = Math.round(diff / MS_PER_MIN);
    if (mins < 1) return '<1分钟';
    if (mins < 60) return mins + '分钟';
    const hours = Math.round(diff / (60 * MS_PER_MIN));
    if (hours < 24) return hours + '小时';
    const days = Math.round(diff / MS_PER_DAY);
    if (days < 30) return days + '天';
    if (days < 365) {
      const months = (days / 30).toFixed(1).replace(/\.0$/, '');
      return months + '个月';
    }
    const years = (days / 365).toFixed(1).replace(/\.0$/, '');
    return years + '年';
  }

  function isCardDue(card, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!card || card.state === State.New) return false;
    return card.due <= now;
  }

  function isCardDueForQueue(card, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!card || card.state === State.New) return false;
    if (
      card.state === State.Learning ||
      card.state === State.Relearning ||
      card.state === State.Review
    ) {
      return card.due <= now;
    }
    return false;
  }

  function getCardCategory(card, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!card || card.state === State.New) return 'new';
    if (card.state === State.Learning || card.state === State.Relearning) return 'learning';
    if (card.due <= now) return 'due';
    if (card.scheduled_days >= 14) return 'mastered';
    return 'review';
  }

  function getCategoryCounts(cards, wordIds, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const map = cards && typeof cards === 'object' ? cards : {};
    const ids = Array.isArray(wordIds) ? wordIds : Object.keys(map);
    const counts = {
      new: 0,
      learning: 0,
      due: 0,
      overdueLearning: 0,
      review: 0,
      mastered: 0,
      totalDueForQueue: 0
    };
    for (let i = 0; i < ids.length; i++) {
      const card = map[ids[i]];
      const cat = getCardCategory(card, now);
      counts[cat]++;
      if (cat === 'learning' && card && card.due <= now) {
        counts.overdueLearning++;
      }
      if (isCardDueForQueue(card, now)) {
        counts.totalDueForQueue++;
      }
    }
    return counts;
  }

  function isLeech(card, threshold) {
    if (!card || typeof card !== 'object') return false;
    const errorRounds = Number(card.error_rounds) || 0;
    const totalErrors = Number(card.total_errors) || 0;
    const lapses = Number(card.lapses) || 0;

    if (typeof threshold === 'number' && Number.isFinite(threshold)) {
      return errorRounds >= threshold || totalErrors >= threshold * 2 || lapses >= threshold;
    }
    const cfg = threshold && typeof threshold === 'object' ? threshold : {};
    const maxRounds = Number.isFinite(cfg.errorRounds) ? cfg.errorRounds : 5;
    const maxErrors = Number.isFinite(cfg.totalErrors) ? cfg.totalErrors : 10;
    const maxLapses = Number.isFinite(cfg.lapses) ? cfg.lapses : 4;
    return errorRounds >= maxRounds || totalErrors >= maxErrors || lapses >= maxLapses;
  }

  function suggestRating(input) {
    const opts = input && typeof input === 'object' ? input : {};
    const wordErrors = Number(opts.wordErrors) || 0;
    const peeked = Boolean(opts.peeked);
    const durationMs = Number(opts.durationMs) || 0;
    const wordLen = Number(opts.wordLen) || 5;

    if (peeked || wordErrors >= 3) {
      return Rating.Again;
    }
    if (wordErrors > 0) {
      return Rating.Hard;
    }
    if (wordErrors === 0 && !peeked && durationMs > 0 && durationMs <= Math.max(2200, wordLen * 480)) {
      return Rating.Easy;
    }
    return Rating.Good;
  }

  function createRevlogEntry(input) {
    const p = input && typeof input === 'object' ? input : {};
    const prev = p.prevCard && typeof p.prevCard === 'object' ? p.prevCard : {};
    const next = p.nextCard && typeof p.nextCard === 'object' ? p.nextCard : {};
    return {
      ts: Number.isFinite(p.ts) ? p.ts : Date.now(),
      wordId: p.wordId != null ? String(p.wordId) : '',
      rating: Number.isFinite(p.rating) ? p.rating : Rating.Good,
      prevState: Number.isFinite(prev.state) ? prev.state : State.New,
      state: Number.isFinite(next.state)
        ? next.state
        : (Number.isFinite(prev.state) ? prev.state : State.New),
      elapsedDays: Number.isFinite(next.elapsed_days) ? next.elapsed_days : 0,
      scheduledDays: Number.isFinite(next.scheduled_days) ? next.scheduled_days : 0,
      stability: Number.isFinite(next.stability) ? Number(next.stability.toFixed(4)) : 0,
      difficulty: Number.isFinite(next.difficulty) ? Number(next.difficulty.toFixed(4)) : 0,
      wordErrors: Number.isFinite(p.wordErrors) ? p.wordErrors : 0,
      errorRounds: Number.isFinite(p.errorRounds) ? p.errorRounds : 0,
      peeked: Boolean(p.peeked),
      durationMs: Number.isFinite(p.durationMs) ? Math.max(0, Math.round(p.durationMs)) : 0,
      mode: typeof p.mode === 'string' ? p.mode : ''
    };
  }

  function computeTrueRetention(revlog, days, nowMs) {
    if (!Array.isArray(revlog) || revlog.length === 0) {
      return { total: 0, passed: 0, rate: 0 };
    }
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const useWindow = days === undefined || days === null
      ? true
      : (Number.isFinite(days) && days > 0);
    const windowDays = days === undefined || days === null ? 30 : days;
    const cutoff = useWindow ? now - windowDays * MS_PER_DAY : -Infinity;

    let total = 0;
    let passed = 0;
    for (let i = 0; i < revlog.length; i++) {
      const entry = revlog[i];
      if (!entry || typeof entry !== 'object') continue;
      if (useWindow) {
        if (!Number.isFinite(entry.ts) || entry.ts < cutoff || entry.ts > now) continue;
      }
      const isReview = entry.prevState !== undefined
        ? entry.prevState === State.Review
        : entry.state === State.Review;
      if (!isReview) continue;
      total++;
      if (Number(entry.rating) >= Rating.Hard) {
        passed++;
      }
    }
    return {
      total,
      passed,
      rate: total > 0 ? passed / total : 0
    };
  }

  function getForgettingCurvePoints(stability, maxDays, options) {
    const s = Number(stability);
    if (!Number.isFinite(s) || s <= 0) return [];
    const span = Number.isFinite(maxDays) && maxDays > 0
      ? maxDays
      : clamp(Math.ceil(s * 2.5), 7, 365);
    const w = Array.isArray(options) ? options : (options && options.weights);
    const steps = 40;
    const points = [];
    for (let i = 0; i <= steps; i++) {
      const day = Number(((span * i) / steps).toFixed(2));
      const r = Number(forgettingCurve(day, s, w).toFixed(4));
      points.push({ day, r });
    }
    return points;
  }

  global.FSRS = {
    State,
    Rating,
    DEFAULT_WEIGHTS,
    DEFAULT_WEIGHTS_V6,
    MS_PER_DAY,
    MS_PER_MIN,
    createEmptyCard,
    normalizeCard,
    cloneCard,
    getRetrievability,
    schedule,
    previewAll,
    formatInterval,
    isCardDue,
    isCardDueForQueue,
    getCardCategory,
    getCategoryCounts,
    isLeech,
    suggestRating,
    createRevlogEntry,
    computeTrueRetention,
    getForgettingCurvePoints
  };
})(typeof window !== 'undefined' ? window : globalThis);
