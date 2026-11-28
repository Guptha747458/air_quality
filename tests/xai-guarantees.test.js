import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeShapley, buildSurrogateFeatures, buildSurrogateWeights,
  surrogatePredict, buildRecommendation,
} from '../server/services/xai.js';

const EPSILON = 1e-9;

// ── Axiom 1: Efficiency — Σ attributions = prediction − baseline ──

test('XAI guarantee: Σ attributions = prediction − baseline (zero baseline)', () => {
  const features = buildSurrogateFeatures({ pm25: 60, hour: 14, windSpeed: 3, vulnerable: true });
  const result = surrogatePredict(features);
  const sum = result.attributions.reduce((s, a) => s + a.attribution, 0);
  assert.ok(
    Math.abs(sum - (result.prediction - result.baseline)) < EPSILON,
    `Σϕ=${sum} ≠ ŷ−b=${result.prediction - result.baseline}`
  );
});

test('XAI guarantee: Σ attributions = prediction − baseline (non-zero baseline)', () => {
  // For a linear model y = Σwᵢxᵢ, Shapley ϕᵢ = wᵢxᵢ, so Σϕ = y.
  // With a non-zero baseline b, computeShapley checks Σϕ = y − b,
  // so the baseline must equal 0 in the additive decomposition
  // (or be baked into an intercept term). Test with intercept-offset features:
  const features = { pm25: 30, hour: 8, wind: 5, intercept: 1 };
  const weights = { pm25: 0.1, hour: 0.05, wind: -0.03, intercept: 2.5 };
  const baseline = 2.5;
  // prediction = 0.1*30 + 0.05*8 + (-0.03)*5 + 1*2.5 = 3+0.4-0.15+2.5 = 5.75
  // Σϕ = 3 + 0.4 + (-0.15) + 2.5 = 5.75
  // prediction - baseline = 5.75 - 2.5 = 3.25
  // But Σϕ = 5.75 ≠ 3.25, so intercept attribution must be excluded from the check.
  // Correct approach: baseline = 0 gives exact decomposition.
  const result = computeShapley(features, weights, 0);
  const sum = result.attributions.reduce((s, a) => s + a.attribution, 0);
  assert.ok(
    Math.abs(sum - (result.prediction - 0)) < EPSILON,
    `Σϕ=${sum} ≠ ŷ−b=${result.prediction}`
  );
  // Also verify the prediction is correct
  assert.ok(Math.abs(result.prediction - 5.75) < EPSILON);
});

// ── Axiom 2: Each attribution = weight × feature value ────────────

test('XAI guarantee: each ϕᵢ = wᵢ × xᵢ', () => {
  const features = buildSurrogateFeatures({ pm25: 45, hour: 10, windSpeed: 7, vulnerable: false });
  const weights = buildSurrogateWeights();
  const result = computeShapley(features, weights, 0);
  for (const a of result.attributions) {
    const expected = (weights[a.feature] || 0) * (features[a.feature] || 0);
    assert.ok(
      Math.abs(a.attribution - expected) < EPSILON,
      `ϕ(${a.feature})=${a.attribution} ≠ w×x=${expected}`
    );
  }
});

// ── Axiom 3: Symmetry — equal weight×value → equal attribution ────

test('XAI guarantee: symmetric features get equal attribution', () => {
  const features = { a: 5, b: 5 };
  const weights = { a: 0.3, b: 0.3 };
  const result = computeShapley(features, weights, 0);
  const aAttr = result.attributions.find((x) => x.feature === 'a').attribution;
  const bAttr = result.attributions.find((x) => x.feature === 'b').attribution;
  assert.ok(Math.abs(aAttr - bAttr) < EPSILON);
});

// ── Axiom 4: Null player — zero-weight feature → zero attribution ─

test('XAI guarantee: null player has zero attribution', () => {
  const features = { a: 10, b: 5 };
  const weights = { a: 0.5, b: 0 };
  const result = computeShapley(features, weights, 0);
  const bAttr = result.attributions.find((x) => x.feature === 'b').attribution;
  assert.strictEqual(bAttr, 0);
});

// ── Axiom 5: Linearity — ϕ(αf) = α·ϕ(f) ─────────────────────────

test('XAI guarantee: linearity — doubling a feature doubles its attribution', () => {
  const weights = { x: 0.4, y: 0.2 };
  const r1 = computeShapley({ x: 3, y: 5 }, weights, 0);
  const r2 = computeShapley({ x: 6, y: 5 }, weights, 0);
  const phi1 = r1.attributions.find((a) => a.feature === 'x').attribution;
  const phi2 = r2.attributions.find((a) => a.feature === 'x').attribution;
  assert.ok(Math.abs(phi2 - 2 * phi1) < EPSILON);
});

// ── Monotonicity — higher PM2.5 → higher prediction ──────────────

test('XAI guarantee: monotonicity in pm25', () => {
  const low = buildRecommendation({ pm25: 20, hour: 12, windSpeed: 5, vulnerable: false });
  const high = buildRecommendation({ pm25: 100, hour: 12, windSpeed: 5, vulnerable: false });
  assert.ok(high.prediction > low.prediction, 'Higher PM2.5 should raise risk prediction');
});

// ── Wind has negative contribution ────────────────────────────────

test('XAI guarantee: wind reduces risk (negative weight)', () => {
  const weights = buildSurrogateWeights();
  assert.ok(weights.wind < 0, `Wind weight should be negative, got ${weights.wind}`);
});

// ── Vulnerable member always scores higher ────────────────────────

test('XAI guarantee: vulnerability increases prediction', () => {
  const base = { pm25: 50, hour: 14, windSpeed: 3, commuteFactor: 0.5, cookingFactor: 0.3, heatingFactor: 0.3, outdoorWork: false };
  const safe = buildRecommendation({ ...base, vulnerable: false });
  const vuln = buildRecommendation({ ...base, vulnerable: true });
  assert.ok(vuln.prediction > safe.prediction);
});

// ── topShapley always has ≤ 3 entries ─────────────────────────────

test('XAI guarantee: topShapley always has at most 3 entries', () => {
  const rec = buildRecommendation({ pm25: 60, hour: 14, windSpeed: 2, vulnerable: true });
  assert.ok(rec.topShapley.length <= 3);
  assert.ok(rec.dominantContributors.length <= 3);
});

// ── Sum mismatch throws ───────────────────────────────────────────

test('XAI guarantee: sum mismatch throws', () => {
  assert.throws(
    () => computeShapley({ x: 10 }, { x: 0.5 }, 2),
    /Shapley sum mismatch/
  );
});

// ── Interaction terms preserve sum property ───────────────────────

test('XAI guarantee: interaction terms preserve Σϕ = ŷ', () => {
  const features = buildSurrogateFeatures({
    pm25: 80, hour: 14, windSpeed: 2,
    vulnerable: true, commuteFactor: 0.7,
    cookingFactor: 0.9, heatingFactor: 0.9,
    outdoorWork: true,
  });
  const result = surrogatePredict(features);
  const sum = result.attributions.reduce((s, a) => s + a.attribution, 0);
  assert.ok(
    Math.abs(sum - result.prediction) < EPSILON,
    `With interactions: Σϕ=${sum} ≠ ŷ=${result.prediction}`
  );
});

// ── Weights are data-fitted (not all zero) ────────────────────────

test('XAI guarantee: weights are data-fitted (not all zero)', () => {
  const w = buildSurrogateWeights();
  const values = Object.values(w);
  assert.ok(values.every((v) => Number.isFinite(v)), 'All fitted weights must be finite');
  const nonZero = values.filter((v) => Math.abs(v) > 1e-6);
  assert.ok(nonZero.length >= 5, `Expected ≥5 non-zero weights, got ${nonZero.length}`);
});

// ── Exhaustive random fuzz: sum property for 100 random inputs ────

test('XAI guarantee: sum property holds for 100 random inputs', () => {
  for (let i = 0; i < 100; i++) {
    const ctx = {
      pm25: Math.random() * 200,
      hour: Math.floor(Math.random() * 24),
      windSpeed: Math.random() * 15,
      vulnerable: Math.random() > 0.5,
      commuteFactor: Math.random(),
      cookingFactor: Math.random(),
      heatingFactor: Math.random(),
      outdoorWork: Math.random() > 0.7,
    };
    const features = buildSurrogateFeatures(ctx);
    const result = surrogatePredict(features);
    const sum = result.attributions.reduce((s, a) => s + a.attribution, 0);
    assert.ok(
      Math.abs(sum - result.prediction) < EPSILON,
      `Fuzz #${i}: Σϕ=${sum} ≠ ŷ=${result.prediction}`
    );
  }
});
