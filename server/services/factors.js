/**
 * Shared factor helpers for XAI feature encoding.
 * Extracted from planner.js to eliminate duplication.
 */

const DIRTY_FUELS = new Set(['wood', 'charcoal', 'biomass', 'kerosene']);

/**
 * Encode commute mode as a 0–0.7 exposure factor.
 * @param {string} mode
 * @returns {number}
 */
export function getCommuteFactor(mode) {
  if (mode === 'work_from_home') return 0;
  if (mode === 'walk' || mode === 'cycle') return 0.7;
  return 0.5;
}

/**
 * Encode cooking fuel or heating source as a 0.3–0.9 pollution factor.
 * @param {string} fuel
 * @returns {number}
 */
export function getFuelFactor(fuel) {
  return DIRTY_FUELS.has(fuel) ? 0.9 : 0.3;
}
