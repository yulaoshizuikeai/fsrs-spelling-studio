/**
 * FSRS-5 (Free Spaced Repetition Scheduler) Core Engine
 * Implements the standard 19-parameter FSRS-5 power-law forgetting curve
 * and state machine: New (0), Learning (1), Review (2), Relearning (3).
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
      step: 0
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
      step: Number.isFinite(raw.step) ? raw.step : 0
    };
  }

  function forgettingCurve(elapsedDays, stability) {
    if (!stability || stability <= 0) return 0;
    return Math.pow(1 + FACTOR * (Math.max(0, elapsedDays) / stability), DECAY);
  }

  function getRetrievability(card, nowMs) {
    if (!card || card.state === State.New || !card.last_review || !card.stability) {
      return 0;
    }
    const elapsedDays = Math.max(0, (nowMs - card.last_review) / MS_PER_DAY);
    return forgettingCurve(elapsedDays, card.stability);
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
    return Math.max(0.1, s * Math.exp(w[17] * (rating - 3 + w[18])));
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

  function nextIntervalDays(stability, desiredRetention, maxInterval) {
    const ret = clamp(desiredRetention || 0.9, 0.7, 0.99);
    const raw = (stability / FACTOR) * (Math.pow(ret, 1 / DECAY) - 1);
    return clamp(Math.round(raw), 1, maxInterval || 36500);
  }

  function schedule(cardInput, rating, nowMs, options) {
    const w = (options && options.weights) || DEFAULT_WEIGHTS;
    const desiredRetention = (options && options.desiredRetention) || 0.9;
    const maxInterval = (options && options.maxInterval) || 36500;
    const now = typeof nowMs === 'number' ? nowMs : Date.now();

    const prev = normalizeCard(cardInput);
    const next = Object.assign({}, prev);
    const elapsedDays = prev.last_review ? Math.max(0, (now - prev.last_review) / MS_PER_DAY) : 0;

    next.elapsed_days = Number(elapsedDays.toFixed(4));
    next.last_review = now;
    next.reps = prev.reps + 1;

    if (prev.state === State.New) {
      next.stability = initStability(w, rating);
      next.difficulty = initDifficulty(w, rating);

      if (rating === Rating.Again) {
        next.state = State.Learning;
        next.step = 0;
        next.scheduled_days = 0;
        next.due = now + 1 * MS_PER_MIN;
      } else if (rating === Rating.Hard) {
        next.state = State.Learning;
        next.step = 0;
        next.scheduled_days = 0;
        next.due = now + 5 * MS_PER_MIN;
      } else if (rating === Rating.Good) {
        next.state = State.Learning;
        next.step = 1;
        next.scheduled_days = 0;
        next.due = now + 10 * MS_PER_MIN;
      } else {
        const ivl = nextIntervalDays(next.stability, desiredRetention, maxInterval);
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
        const r = forgettingCurve(elapsedDays, prevStability);
        if (rating === Rating.Again) {
          next.stability = nextForgetStability(w, prevDifficulty, prevStability, r);
        } else {
          next.stability = nextRecallStability(w, prevDifficulty, prevStability, r, rating);
        }
      } else {
        next.stability = shortTermStability(w, prev.stability || 0.4, rating);
      }
      next.difficulty = nextDifficulty(w, prevDifficulty, rating);

      if (rating === Rating.Again) {
        next.step = 0;
        next.scheduled_days = 0;
        next.due = now + 1 * MS_PER_MIN;
        next.state = prev.state;
      } else if (rating === Rating.Hard) {
        next.step = prev.step || 0;
        next.scheduled_days = 0;
        next.due = now + (prev.step ? 10 : 6) * MS_PER_MIN;
        next.state = prev.state;
      } else if (rating === Rating.Good) {
        if (prev.state === State.Learning && (prev.step || 0) === 0) {
          next.state = State.Learning;
          next.step = 1;
          next.scheduled_days = 0;
          next.due = now + 10 * MS_PER_MIN;
        } else {
          const ivl = nextIntervalDays(next.stability, desiredRetention, maxInterval);
          next.state = State.Review;
          next.step = 0;
          next.scheduled_days = ivl;
          next.due = now + ivl * MS_PER_DAY;
        }
      } else {
        const ivl = Math.max(
          nextIntervalDays(next.stability, desiredRetention, maxInterval) + 1,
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
    const r = forgettingCurve(elapsedDays, prev.stability || 1);
    next.difficulty = nextDifficulty(w, prev.difficulty || 5, rating);

    if (rating === Rating.Again) {
      next.lapses = prev.lapses + 1;
      next.stability = nextForgetStability(w, prev.difficulty || 5, prev.stability || 1, r);
      next.state = State.Relearning;
      next.step = 0;
      next.scheduled_days = 0;
      next.due = now + 10 * MS_PER_MIN;
    } else {
      next.stability = nextRecallStability(w, prev.difficulty || 5, prev.stability || 1, r, rating);
      let ivl = nextIntervalDays(next.stability, desiredRetention, maxInterval);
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

  function getCardCategory(card, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!card || card.state === State.New) return 'new';
    if (card.state === State.Learning || card.state === State.Relearning) return 'learning';
    if (card.due <= now) return 'due';
    if (card.scheduled_days >= 14) return 'mastered';
    return 'review';
  }

  global.FSRS = {
    State,
    Rating,
    DEFAULT_WEIGHTS,
    MS_PER_DAY,
    MS_PER_MIN,
    createEmptyCard,
    normalizeCard,
    getRetrievability,
    schedule,
    previewAll,
    formatInterval,
    isCardDue,
    getCardCategory
  };
})(window);
