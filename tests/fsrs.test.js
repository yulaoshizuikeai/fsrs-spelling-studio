'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadFSRS() {
  const filePath = path.join(__dirname, '..', 'src', 'renderer', 'js', 'fsrs.js');
  const code = fs.readFileSync(filePath, 'utf8');
  const sandbox = {
    console,
    Math,
    Date,
    Number,
    Object,
    Array,
    Boolean,
    String,
    isFinite
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: filePath });
  return sandbox.FSRS;
}

const FSRS = loadFSRS();
const { State, Rating, MS_PER_MIN, MS_PER_DAY } = FSRS;
const BASE_NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS:', name);
}
function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

test('exports and weight array lengths', () => {
  assert.strictEqual(State.New, 0);
  assert.strictEqual(State.Learning, 1);
  assert.strictEqual(State.Review, 2);
  assert.strictEqual(State.Relearning, 3);
  assert.strictEqual(Rating.Again, 1);
  assert.strictEqual(Rating.Hard, 2);
  assert.strictEqual(Rating.Good, 3);
  assert.strictEqual(Rating.Easy, 4);
  assert.strictEqual(FSRS.DEFAULT_WEIGHTS.length, 19);
  assert.strictEqual(FSRS.DEFAULT_WEIGHTS_V6.length, 21);
  assert.ok(FSRS.DEFAULT_WEIGHTS_V6[20] > 0);
});

test('FSRS-5 transitions: New -> Learning -> Review -> Relearning -> Review', () => {
  const empty = FSRS.createEmptyCard(BASE_NOW);
  assert.strictEqual(empty.state, State.New);

  const newAgain = FSRS.schedule(empty, Rating.Again, BASE_NOW);
  assert.strictEqual(newAgain.state, State.Learning);
  assert.strictEqual(newAgain.step, 0);
  assert.strictEqual(newAgain.due - BASE_NOW, 1 * MS_PER_MIN);

  const newHard = FSRS.schedule(empty, Rating.Hard, BASE_NOW);
  assert.strictEqual(newHard.state, State.Learning);
  assert.strictEqual(newHard.step, 0);
  assert.strictEqual(newHard.due - BASE_NOW, 5 * MS_PER_MIN);

  const newGood = FSRS.schedule(empty, Rating.Good, BASE_NOW);
  assert.strictEqual(newGood.state, State.Learning);
  assert.strictEqual(newGood.step, 1);
  assert.strictEqual(newGood.due - BASE_NOW, 10 * MS_PER_MIN);

  const newEasy = FSRS.schedule(empty, Rating.Easy, BASE_NOW);
  assert.strictEqual(newEasy.state, State.Review);
  assert.ok(newEasy.scheduled_days >= 1);

  // Learning step 0 -> Hard (6m), Good (step 1, 10m), Easy (Review >= 4d)
  const l0Hard = FSRS.schedule(newAgain, Rating.Hard, BASE_NOW + 1 * MS_PER_MIN);
  assert.strictEqual(l0Hard.state, State.Learning);
  assert.strictEqual(l0Hard.due - (BASE_NOW + 1 * MS_PER_MIN), 6 * MS_PER_MIN);

  const l0Good = FSRS.schedule(newAgain, Rating.Good, BASE_NOW + 1 * MS_PER_MIN);
  assert.strictEqual(l0Good.state, State.Learning);
  assert.strictEqual(l0Good.step, 1);
  assert.strictEqual(l0Good.due - (BASE_NOW + 1 * MS_PER_MIN), 10 * MS_PER_MIN);

  const l0Easy = FSRS.schedule(newAgain, Rating.Easy, BASE_NOW + 1 * MS_PER_MIN);
  assert.strictEqual(l0Easy.state, State.Review);
  assert.ok(l0Easy.scheduled_days >= 4);

  // Learning step 1 -> Good graduates to Review
  const graduated = FSRS.schedule(newGood, Rating.Good, BASE_NOW + 10 * MS_PER_MIN);
  assert.strictEqual(graduated.state, State.Review);
  assert.ok(graduated.scheduled_days >= 1);
  assert.strictEqual(graduated.lapses, 0);

  // Review after due date
  const reviewNow = graduated.due;
  const revPreview = FSRS.previewAll(graduated, reviewNow);
  assert.strictEqual(revPreview[Rating.Again].state, State.Relearning);
  assert.strictEqual(revPreview[Rating.Again].lapses, 1);
  assert.strictEqual(revPreview[Rating.Again].due - reviewNow, 10 * MS_PER_MIN);
  assert.strictEqual(revPreview[Rating.Hard].state, State.Review);
  assert.strictEqual(revPreview[Rating.Good].state, State.Review);
  assert.strictEqual(revPreview[Rating.Easy].state, State.Review);
  assert.ok(revPreview[Rating.Hard].stability < revPreview[Rating.Good].stability);
  assert.ok(revPreview[Rating.Good].stability < revPreview[Rating.Easy].stability);
  assert.ok(revPreview[Rating.Hard].scheduled_days <= revPreview[Rating.Good].scheduled_days);
  assert.ok(revPreview[Rating.Good].scheduled_days < revPreview[Rating.Easy].scheduled_days);

  // Relearning -> Good returns to Review
  const lapsed = revPreview[Rating.Again];
  const recovered = FSRS.schedule(lapsed, Rating.Good, lapsed.due);
  assert.strictEqual(recovered.state, State.Review);
  assert.ok(recovered.scheduled_days >= 1);
});

test('FSRS-6 21-param scheduling and decay formula', () => {
  const optsV6 = { weights: FSRS.DEFAULT_WEIGHTS_V6 };
  const optsV5 = { weights: FSRS.DEFAULT_WEIGHTS };
  const empty = FSRS.createEmptyCard(BASE_NOW);

  const easyV6 = FSRS.schedule(empty, Rating.Easy, BASE_NOW, optsV6);
  const easyV5 = FSRS.schedule(empty, Rating.Easy, BASE_NOW, optsV5);
  assert.strictEqual(easyV6.state, State.Review);
  assert.ok(Math.abs(easyV6.stability - FSRS.DEFAULT_WEIGHTS_V6[3]) < 1e-6);
  assert.notStrictEqual(easyV6.stability, easyV5.stability);

  // Verify exact FSRS-6 retrievability: R(S) === 0.9
  const s = 10;
  const card = FSRS.normalizeCard({
    state: State.Review,
    stability: s,
    difficulty: 5,
    last_review: BASE_NOW,
    due: BASE_NOW + s * MS_PER_DAY,
    scheduled_days: s
  });
  const rAtS_v6 = FSRS.getRetrievability(card, BASE_NOW + s * MS_PER_DAY, optsV6);
  const rAtS_v5 = FSRS.getRetrievability(card, BASE_NOW + s * MS_PER_DAY, optsV5);
  assert.ok(Math.abs(rAtS_v6 - 0.9) < 1e-9, `Expected 0.9, got ${rAtS_v6}`);
  assert.ok(Math.abs(rAtS_v5 - 0.9) < 1e-9, `Expected 0.9, got ${rAtS_v5}`);

  // Verify FSRS-6 decay differs from FSRS-5 power law at t = 40 days
  const t = 40;
  const r40_v6 = FSRS.getRetrievability(card, BASE_NOW + t * MS_PER_DAY, optsV6);
  const r40_v5 = FSRS.getRetrievability(card, BASE_NOW + t * MS_PER_DAY, optsV5);
  const w20 = FSRS.DEFAULT_WEIGHTS_V6[20];
  const expectedDecay = -w20;
  const expectedFactor = Math.pow(0.9, 1 / expectedDecay) - 1;
  const expectedR40 = Math.pow(1 + expectedFactor * (t / s), expectedDecay);
  assert.ok(Math.abs(r40_v6 - expectedR40) < 1e-9);
  assert.ok(Math.abs(r40_v6 - r40_v5) > 0.01);

  // Custom w[20] = 0.2
  const customV6 = FSRS.DEFAULT_WEIGHTS_V6.slice();
  customV6[20] = 0.2;
  const r40_custom = FSRS.getRetrievability(card, BASE_NOW + t * MS_PER_DAY, { weights: customV6 });
  assert.ok(Math.abs(r40_custom - r40_v6) > 0.005);

  // Short-term stability uses w[19] in FSRS-6
  const learningV6 = FSRS.schedule(empty, Rating.Good, BASE_NOW, optsV6);
  const nextLearningV6 = FSRS.schedule(learningV6, Rating.Good, BASE_NOW + 10 * MS_PER_MIN, optsV6);
  assert.strictEqual(nextLearningV6.state, State.Review);
  assert.ok(nextLearningV6.stability >= learningV6.stability);

  // Forgetting curve points
  const pts = FSRS.getForgettingCurvePoints(10, 30, optsV6);
  assert.ok(pts.length > 10);
  assert.strictEqual(pts[0].day, 0);
  assert.strictEqual(pts[0].r, 1);
  assert.strictEqual(pts[pts.length - 1].day, 30);
  assert.ok(pts[pts.length - 1].r < pts[0].r);
  assert.deepStrictEqual(plain(FSRS.getForgettingCurvePoints(0, 30)), []);
});

test('custom learningSteps and relearningSteps', () => {
  const empty = FSRS.createEmptyCard(BASE_NOW);
  const opts3 = { learningSteps: [2, 8, 20], relearningSteps: [15] };

  assert.strictEqual(
    FSRS.schedule(empty, Rating.Again, BASE_NOW, opts3).due - BASE_NOW,
    2 * MS_PER_MIN
  );
  assert.strictEqual(
    FSRS.schedule(empty, Rating.Hard, BASE_NOW, opts3).due - BASE_NOW,
    8 * MS_PER_MIN
  );
  assert.strictEqual(
    FSRS.schedule(empty, Rating.Good, BASE_NOW, opts3).due - BASE_NOW,
    20 * MS_PER_MIN
  );

  // 2-step learning
  const opts2 = { learningSteps: [3, 15], relearningSteps: [5, 25] };
  const nAgain = FSRS.schedule(empty, Rating.Again, BASE_NOW, opts2);
  assert.strictEqual(nAgain.due - BASE_NOW, 3 * MS_PER_MIN);
  const nGood = FSRS.schedule(empty, Rating.Good, BASE_NOW, opts2);
  assert.strictEqual(nGood.step, 1);
  assert.strictEqual(nGood.due - BASE_NOW, 15 * MS_PER_MIN);
  const grad2 = FSRS.schedule(nGood, Rating.Good, BASE_NOW + 15 * MS_PER_MIN, opts2);
  assert.strictEqual(grad2.state, State.Review);

  // Single-step relearning
  const reviewCard = FSRS.normalizeCard({
    state: State.Review,
    stability: 10,
    difficulty: 5,
    scheduled_days: 10,
    last_review: BASE_NOW - 10 * MS_PER_DAY,
    due: BASE_NOW
  });
  const rel1 = FSRS.schedule(reviewCard, Rating.Again, BASE_NOW, opts3);
  assert.strictEqual(rel1.state, State.Relearning);
  assert.strictEqual(rel1.due - BASE_NOW, 15 * MS_PER_MIN);
  const rel1Grad = FSRS.schedule(rel1, Rating.Good, BASE_NOW + 15 * MS_PER_MIN, opts3);
  assert.strictEqual(rel1Grad.state, State.Review);

  // Multi-step relearning
  const rel2Step0 = FSRS.schedule(reviewCard, Rating.Again, BASE_NOW, opts2);
  assert.strictEqual(rel2Step0.state, State.Relearning);
  assert.strictEqual(rel2Step0.step, 0);
  assert.strictEqual(rel2Step0.due - BASE_NOW, 5 * MS_PER_MIN);

  const rel2Step1 = FSRS.schedule(rel2Step0, Rating.Good, BASE_NOW + 5 * MS_PER_MIN, opts2);
  assert.strictEqual(rel2Step1.state, State.Relearning);
  assert.strictEqual(rel2Step1.step, 1);
  assert.strictEqual(rel2Step1.due - (BASE_NOW + 5 * MS_PER_MIN), 25 * MS_PER_MIN);

  const rel2Grad = FSRS.schedule(rel2Step1, Rating.Good, BASE_NOW + 30 * MS_PER_MIN, opts2);
  assert.strictEqual(rel2Grad.state, State.Review);
});

test('getCategoryCounts consistency with isCardDueForQueue', () => {
  const cards = {
    w_new_missing: undefined,
    w_new_state: FSRS.createEmptyCard(BASE_NOW),
    w_learn_future: FSRS.normalizeCard({ state: State.Learning, due: BASE_NOW + 5 * MS_PER_MIN }),
    w_learn_due: FSRS.normalizeCard({ state: State.Learning, due: BASE_NOW - 1000 }),
    w_relearn_due: FSRS.normalizeCard({ state: State.Relearning, due: BASE_NOW }),
    w_rev_due: FSRS.normalizeCard({ state: State.Review, due: BASE_NOW - 5000, scheduled_days: 5 }),
    w_rev_future: FSRS.normalizeCard({ state: State.Review, due: BASE_NOW + 3 * MS_PER_DAY, scheduled_days: 5 }),
    w_mastered: FSRS.normalizeCard({ state: State.Review, due: BASE_NOW + 20 * MS_PER_DAY, scheduled_days: 20 })
  };
  const wordIds = Object.keys(cards);
  const counts = FSRS.getCategoryCounts(cards, wordIds, BASE_NOW);

  assert.strictEqual(counts.new, 2);
  assert.strictEqual(counts.learning, 3);
  assert.strictEqual(counts.overdueLearning, 2);
  assert.strictEqual(counts.due, 1);
  assert.strictEqual(counts.review, 1);
  assert.strictEqual(counts.mastered, 1);
  assert.strictEqual(counts.totalDueForQueue, 3);
  assert.strictEqual(
    counts.new + counts.learning + counts.due + counts.review + counts.mastered,
    wordIds.length
  );
  assert.strictEqual(counts.totalDueForQueue, counts.due + counts.overdueLearning);

  const manualDueCount = wordIds.filter((id) => FSRS.isCardDueForQueue(cards[id], BASE_NOW)).length;
  assert.strictEqual(counts.totalDueForQueue, manualDueCount);
  assert.strictEqual(FSRS.isCardDue(cards.w_rev_due, BASE_NOW), true);
  assert.strictEqual(FSRS.isCardDueForQueue(cards.w_learn_due, BASE_NOW), true);
  assert.strictEqual(FSRS.isCardDueForQueue(cards.w_learn_future, BASE_NOW), false);
});

test('isLeech detection', () => {
  assert.strictEqual(FSRS.isLeech(null), false);
  assert.strictEqual(FSRS.isLeech({ error_rounds: 4, total_errors: 9, lapses: 3 }), false);
  assert.strictEqual(FSRS.isLeech({ error_rounds: 5, total_errors: 0, lapses: 0 }), true);
  assert.strictEqual(FSRS.isLeech({ error_rounds: 0, total_errors: 10, lapses: 0 }), true);
  assert.strictEqual(FSRS.isLeech({ error_rounds: 0, total_errors: 0, lapses: 4 }), true);
  assert.strictEqual(FSRS.isLeech({ error_rounds: 3, total_errors: 0, lapses: 0 }, 3), true);
  assert.strictEqual(FSRS.isLeech({ error_rounds: 2, total_errors: 5, lapses: 1 }, { errorRounds: 2 }), true);
});

test('suggestRating including Easy=4', () => {
  // Easy: 0 errors, not peeked, fast within max(2200, wordLen * 480)
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 0, peeked: false, durationMs: 2200, wordLen: 3 }),
    Rating.Easy
  );
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 0, peeked: false, durationMs: 4800, wordLen: 10 }),
    Rating.Easy
  );
  // Default wordLen=5 -> threshold 2400
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 0, peeked: false, durationMs: 2400 }),
    Rating.Easy
  );
  // Good: slightly slower or no duration
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 0, peeked: false, durationMs: 2401 }),
    Rating.Good
  );
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 0, peeked: false, durationMs: 0, wordLen: 5 }),
    Rating.Good
  );
  // Hard: 1 or 2 errors
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 1, peeked: false, durationMs: 1000, wordLen: 5 }),
    Rating.Hard
  );
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 2, peeked: false, durationMs: 1000, wordLen: 5 }),
    Rating.Hard
  );
  // Again: peeked or >= 3 errors
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 0, peeked: true, durationMs: 500, wordLen: 5 }),
    Rating.Again
  );
  assert.strictEqual(
    FSRS.suggestRating({ wordErrors: 3, peeked: false, durationMs: 500, wordLen: 5 }),
    Rating.Again
  );
});

test('createRevlogEntry and computeTrueRetention', () => {
  const prevReview = FSRS.normalizeCard({ state: State.Review, stability: 5, scheduled_days: 5, due: BASE_NOW });
  const nextLapsed = FSRS.schedule(prevReview, Rating.Again, BASE_NOW);
  const nextGood = FSRS.schedule(prevReview, Rating.Good, BASE_NOW);
  const prevNew = FSRS.createEmptyCard(BASE_NOW);
  const nextLearning = FSRS.schedule(prevNew, Rating.Good, BASE_NOW);

  const revlog = [
    FSRS.createRevlogEntry({
      wordId: 'B1-U1-001', rating: Rating.Again, prevCard: prevReview, nextCard: nextLapsed,
      wordErrors: 3, errorRounds: 1, peeked: false, durationMs: 4200, mode: 'spelling', ts: BASE_NOW - 1 * MS_PER_DAY
    }),
    FSRS.createRevlogEntry({
      wordId: 'B1-U1-002', rating: Rating.Hard, prevCard: prevReview, nextCard: nextGood,
      wordErrors: 1, errorRounds: 0, peeked: false, durationMs: 3200, mode: 'spelling', ts: BASE_NOW - 2 * MS_PER_DAY
    }),
    FSRS.createRevlogEntry({
      wordId: 'B1-U1-003', rating: Rating.Good, prevCard: prevReview, nextCard: nextGood,
      wordErrors: 0, errorRounds: 0, peeked: false, durationMs: 2800, mode: 'spelling', ts: BASE_NOW - 3 * MS_PER_DAY
    }),
    FSRS.createRevlogEntry({
      wordId: 'B1-U1-004', rating: Rating.Easy, prevCard: prevReview, nextCard: nextGood,
      wordErrors: 0, errorRounds: 0, peeked: false, durationMs: 1400, mode: 'spelling', ts: BASE_NOW - 4 * MS_PER_DAY
    }),
    // New -> Learning must NOT count toward Review true retention
    FSRS.createRevlogEntry({
      wordId: 'B1-U1-005', rating: Rating.Good, prevCard: prevNew, nextCard: nextLearning,
      wordErrors: 0, errorRounds: 0, peeked: false, durationMs: 1800, mode: 'spelling', ts: BASE_NOW - 1 * MS_PER_DAY
    }),
    // Old entry outside 7-day window must NOT count
    FSRS.createRevlogEntry({
      wordId: 'B1-U1-006', rating: Rating.Again, prevCard: prevReview, nextCard: nextLapsed,
      wordErrors: 4, errorRounds: 2, peeked: true, durationMs: 5000, mode: 'spelling', ts: BASE_NOW - 20 * MS_PER_DAY
    })
  ];

  const ret7 = FSRS.computeTrueRetention(revlog, 7, BASE_NOW);
  assert.strictEqual(ret7.total, 4);
  assert.strictEqual(ret7.passed, 3);
  assert.strictEqual(ret7.rate, 0.75);

  const ret30 = FSRS.computeTrueRetention(revlog, 30, BASE_NOW);
  assert.strictEqual(ret30.total, 5);
  assert.strictEqual(ret30.passed, 3);
  assert.strictEqual(ret30.rate, 0.6);

  assert.deepStrictEqual(plain(FSRS.computeTrueRetention([], 7, BASE_NOW)), { total: 0, passed: 0, rate: 0 });
});

test('normalizeCard backwards compat and cloneCard deep clone', () => {
  // Legacy progress.json card shape without new optional fields
  const legacy = {
    due: BASE_NOW,
    stability: 4.5,
    difficulty: 5.2,
    elapsed_days: 2,
    scheduled_days: 5,
    reps: 3,
    lapses: 0,
    state: State.Review,
    last_review: BASE_NOW - 2 * MS_PER_DAY,
    total_errors: 1,
    last_wrong_input: 'aplpe',
    error_resolved: true,
    step: 0
  };
  const normLegacy = FSRS.normalizeCard(legacy);
  assert.strictEqual(normLegacy.stability, 4.5);
  assert.strictEqual(normLegacy.last_wrong_input, 'aplpe');
  assert.deepStrictEqual(plain(normLegacy.error_positions), {});
  assert.deepStrictEqual(plain(normLegacy.wrong_history), []);
  assert.strictEqual(normLegacy.error_rounds, 0);
  assert.strictEqual(normLegacy.clean_streak, 0);
  assert.strictEqual(normLegacy.last_duration_ms, 0);

  // Rich card deep clone
  const rich = Object.assign({}, legacy, {
    error_positions: { 2: 3, 4: 1 },
    wrong_history: ['aplpe', { input: 'aple', ts: BASE_NOW }],
    error_rounds: 2,
    clean_streak: 4,
    last_duration_ms: 1950
  });
  const cloned = FSRS.cloneCard(rich);
  assert.deepStrictEqual(plain(cloned.error_positions), { 2: 3, 4: 1 });
  assert.deepStrictEqual(plain(cloned.wrong_history), ['aplpe', { input: 'aple', ts: BASE_NOW }]);
  assert.strictEqual(cloned.error_rounds, 2);
  assert.strictEqual(cloned.clean_streak, 4);
  assert.strictEqual(cloned.last_duration_ms, 1950);

  cloned.error_positions[2] = 99;
  cloned.wrong_history.push('x');
  cloned.wrong_history[1].input = 'changed';
  assert.strictEqual(rich.error_positions[2], 3);
  assert.strictEqual(rich.wrong_history.length, 2);
  assert.strictEqual(rich.wrong_history[1].input, 'aple');

  // schedule must not mutate source card's nested fields
  const scheduled = FSRS.schedule(rich, Rating.Good, BASE_NOW);
  scheduled.error_positions[9] = 5;
  scheduled.wrong_history.push('mutated');
  assert.strictEqual(rich.error_positions[9], undefined);
  assert.strictEqual(rich.wrong_history.length, 2);
});

test('formatInterval sanity', () => {
  assert.strictEqual(FSRS.formatInterval(1000), '<1分钟');
  assert.strictEqual(FSRS.formatInterval(10 * MS_PER_MIN), '10分钟');
  assert.strictEqual(FSRS.formatInterval(5 * MS_PER_DAY), '5天');
});

console.log(`\nALL ${passed} FSRS TEST SUITES PASSED`);
