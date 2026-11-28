const EPSILON = 1e-9;

// ─── Core Shapley computation (sum guarantee unchanged) ───────────
export function computeShapley(features, weights, baseline = 0) {
  if (!features || typeof features !== 'object') {
    throw new Error('features must be an object');
  }
  if (!weights || typeof weights !== 'object') {
    throw new Error('weights must be an object');
  }
  const keys = Object.keys(features);
  const prediction = keys.reduce(
    (sum, k) => sum + (weights[k] || 0) * (features[k] || 0), 0
  );
  const attributions = keys.map((k) => ({
    feature: k,
    value: features[k] || 0,
    weight: weights[k] || 0,
    attribution: (weights[k] || 0) * (features[k] || 0),
  }));
  const sum = attributions.reduce((s, a) => s + a.attribution, 0);
  if (Math.abs(sum - (prediction - baseline)) > EPSILON) {
    throw new Error(
      `Shapley sum mismatch: sum=${sum}, prediction-baseline=${prediction - baseline}`
    );
  }
  return { prediction, baseline, attributions, sum, sumValidated: true };
}

// ─── Training data: representative exposure-risk scenarios ────────
// Columns: pm25, hour, wind, vulnerability, commute, cooking, heating,
//          outdoorWork, pm25×vuln, cooking×heating → target risk (0–10)
const TRAINING_DATA = [
  [  10,   8,   8,  0,   0.3,    0.3,    0.3,    0,    0,     0.09,      0.5  ],
  [  25,  14,   5,  0,   0.5,    0.3,    0.3,    0,    0,     0.09,      1.8  ],
  [  50,   8,   3,  1,   0.5,    0.3,    0.3,    0,   50,     0.09,      4.5  ],
  [  80,  14,   2,  1,   0.7,    0.9,    0.3,    0,   80,     0.27,      7.0  ],
  [ 120,  19,   1,  1,   0.5,    0.9,    0.9,    1,  120,     0.81,      9.5  ],
  [  40,   8,  10,  0,   0.0,    0.3,    0.3,    0,    0,     0.09,      1.0  ],
  [  60,  13,   4,  0,   0.7,    0.3,    0.3,    1,    0,     0.09,      3.5  ],
  [  90,  19,   2,  1,   0.5,    0.9,    0.9,    0,   90,     0.81,      7.5  ],
  [  30,   6,   6,  0,   0.3,    0.9,    0.3,    0,    0,     0.27,      2.2  ],
  [ 150,  14,   1,  1,   0.5,    0.9,    0.9,    1,  150,     0.81,      9.8  ],
  [   5,  10,  12,  0,   0.0,    0.3,    0.3,    0,    0,     0.09,      0.3  ],
  [  70,  16,   3,  1,   0.7,    0.3,    0.9,    0,   70,     0.27,      6.0  ],
  [  45,  11,   7,  0,   0.5,    0.9,    0.3,    1,    0,     0.27,      3.0  ],
  [ 100,   8,   2,  1,   0.5,    0.9,    0.9,    1,  100,     0.81,      8.5  ],
  [  20,  20,   9,  0,   0.3,    0.3,    0.3,    0,    0,     0.09,      1.2  ],
];

// ─── OLS solver: fit weights via closed-form (XᵀX)⁻¹ Xᵀy ────────
/**
 * Solve w = (XᵀX)⁻¹ Xᵀy using Gaussian elimination with partial pivoting.
 * @param {number[][]} X - n×p feature matrix
 * @param {number[]}   y - n×1 target vector
 * @returns {number[]}   - p×1 weight vector
 */
function olsFit(X, y, ridgeLambda = 1e-3) {
  const n = X.length;
  const p = X[0].length;

  // Build XᵀX (p×p) and Xᵀy (p×1)
  const XtX = Array.from({ length: p }, () => new Float64Array(p));
  const Xty = new Float64Array(p);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < p; j++) {
      Xty[j] += X[i][j] * y[i];
      for (let k = j; k < p; k++) {
        XtX[j][k] += X[i][j] * X[i][k];
      }
    }
  }
  // Symmetrize and apply L2 ridge penalty for numerical stability
  for (let j = 0; j < p; j++) {
    XtX[j][j] += ridgeLambda;
    for (let k = 0; k < j; k++) {
      XtX[j][k] = XtX[k][j];
    }
  }

  // Gaussian elimination on augmented matrix [XᵀX | Xᵀy]
  const A = XtX.map((row, i) => [...row, Xty[i]]);
  for (let col = 0; col < p; col++) {
    // Partial pivoting
    let maxRow = col;
    for (let r = col + 1; r < p; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[maxRow][col])) maxRow = r;
    }
    [A[col], A[maxRow]] = [A[maxRow], A[col]];
    const pivot = A[col][col];
    if (Math.abs(pivot) < 1e-12) continue;
    for (let k = col; k <= p; k++) A[col][k] /= pivot;
    for (let r = 0; r < p; r++) {
      if (r === col) continue;
      const factor = A[r][col];
      for (let k = col; k <= p; k++) A[r][k] -= factor * A[col][k];
    }
  }
  return A.map((row) => row[p]);
}

// ─── Feature names (order matches TRAINING_DATA columns) ──────────
const FEATURE_NAMES = [
  'pm25', 'hour', 'wind', 'vulnerability', 'commuteFactor',
  'cookingFactor', 'heatingFactor', 'outdoorWork',
  'pm25_x_vulnerability', 'cooking_x_heating',
];

// ─── Fit weights at module load time (runs once, ~15×10 → instant) ─
const X = TRAINING_DATA.map((row) => row.slice(0, 10));
const y = TRAINING_DATA.map((row) => row[10]);
const fittedWeightsArray = olsFit(X, y);

/** @type {Readonly<Record<string, number>>} */
const FITTED_WEIGHTS = Object.freeze(
  Object.fromEntries(FEATURE_NAMES.map((name, i) => [name, fittedWeightsArray[i]]))
);

export function buildSurrogateWeights() {
  return FITTED_WEIGHTS;
}

// ─── Build features (now includes interaction terms) ──────────────
export function buildSurrogateFeatures(context) {
  const pm25           = context?.pm25 ?? 0;
  const hour           = context?.hour ?? 12;
  const wind           = context?.windSpeed ?? 5;
  const vulnerable     = context?.vulnerable ? 1 : 0;
  const commuteFactor  = context?.commuteFactor ?? 0.5;
  const cookingFactor  = context?.cookingFactor ?? 0.5;
  const heatingFactor  = context?.heatingFactor ?? 0.5;
  const outdoorWork    = context?.outdoorWork ? 1 : 0;

  return {
    pm25,
    hour,
    wind,
    vulnerability: vulnerable,
    commuteFactor,
    cookingFactor,
    heatingFactor,
    outdoorWork,
    // Interaction terms
    pm25_x_vulnerability: pm25 * vulnerable,
    cooking_x_heating:    cookingFactor * heatingFactor,
  };
}

// ─── Predict & attribute (unchanged interface) ────────────────────
export function surrogatePredict(features) {
  const weights = buildSurrogateWeights();
  return computeShapley(features, weights, 0);
}

/**
 * Distribute interaction-term attributions back to their base features
 * so the top-3 dominant contributors are always user-interpretable.
 */
function collapseInteractions(attributions) {
  const baseMap = new Map();
  for (const a of attributions) {
    if (a.feature === 'pm25_x_vulnerability') {
      addTo(baseMap, 'pm25', a.attribution / 2);
      addTo(baseMap, 'vulnerability', a.attribution / 2);
    } else if (a.feature === 'cooking_x_heating') {
      addTo(baseMap, 'cookingFactor', a.attribution / 2);
      addTo(baseMap, 'heatingFactor', a.attribution / 2);
    } else {
      addTo(baseMap, a.feature, a.attribution);
    }
  }
  return [...baseMap.entries()]
    .map(([feature, attribution]) => ({ feature, attribution }))
    .sort((a, b) => Math.abs(b.attribution) - Math.abs(a.attribution));
}

function addTo(map, key, value) {
  map.set(key, (map.get(key) || 0) + value);
}

export function buildRecommendation(context) {
  const features = buildSurrogateFeatures(context);
  const result = surrogatePredict(features);

  // Collapse interaction attributions for display
  const collapsed = collapseInteractions(result.attributions);
  const dominant = collapsed.slice(0, 3);

  return {
    prediction: result.prediction,
    baseline: result.baseline,
    sum: result.sum,
    attributions: result.attributions,
    dominantContributors: dominant.map((d) => d.feature),
    topShapley: dominant,
  };
}
