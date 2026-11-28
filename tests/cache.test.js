import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TtlCache } from '../server/services/cache.js';
import { fetchAirQualityByCity, clearCaches } from '../server/services/geocoding.js';

test('TtlCache stores and retrieves values within TTL', () => {
  const cache = new TtlCache(5000, 10);
  cache.set('delhi', { aqi: 120 });
  assert.deepStrictEqual(cache.get('delhi'), { aqi: 120 });
  assert.strictEqual(cache.size, 1);
});

test('TtlCache expires entries after TTL', async () => {
  const cache = new TtlCache(20, 10);
  cache.set('mumbai', { aqi: 80 });
  await new Promise((r) => setTimeout(r, 35));
  assert.strictEqual(cache.get('mumbai'), undefined);
  assert.strictEqual(cache.size, 0);
});

test('TtlCache evicts least-recently-used entry when at maxSize', () => {
  const cache = new TtlCache(5000, 2);
  cache.set('a', 1);
  cache.set('b', 2);
  // Access 'a' so 'b' becomes LRU
  assert.strictEqual(cache.get('a'), 1);
  cache.set('c', 3);
  assert.strictEqual(cache.get('a'), 1);
  assert.strictEqual(cache.get('b'), undefined);
  assert.strictEqual(cache.get('c'), 3);
});

test('fetchAirQualityByCity deduplicates concurrent requests (stampede protection)', async () => {
  clearCaches();
  let geoCalls = 0;
  let aqCalls = 0;
  const mockFetch = async (url) => {
    await new Promise((r) => setTimeout(r, 15));
    if (url.includes('geocoding')) {
      geoCalls += 1;
      return {
        ok: true,
        json: async () => ({ results: [{ name: 'Delhi', latitude: 28.61, longitude: 77.21, country_code: 'IN' }] }),
      };
    }
    aqCalls += 1;
    return {
      ok: true,
      json: async () => ({
        timezone: 'Asia/Kolkata',
        current: { pm2_5: 40, pm10: 60, us_aqi: 110, wind_speed_10m: 4 },
        hourly: { time: ['2026-01-01T00:00'], pm2_5: [40], pm10: [60], us_aqi: [110], wind_speed_10m: [4] },
      }),
    };
  };

  const results = await Promise.all([
    fetchAirQualityByCity('Delhi', { fetchImpl: mockFetch, useCache: true }),
    fetchAirQualityByCity('Delhi', { fetchImpl: mockFetch, useCache: true }),
    fetchAirQualityByCity('Delhi', { fetchImpl: mockFetch, useCache: true }),
    fetchAirQualityByCity('Delhi', { fetchImpl: mockFetch, useCache: true }),
    fetchAirQualityByCity('Delhi', { fetchImpl: mockFetch, useCache: true }),
  ]);

  assert.strictEqual(geoCalls, 1);
  assert.strictEqual(aqCalls, 1);
  assert.ok(results.every((r) => r.aqi === 110));
  clearCaches();
});

test('fetchAirQualityByCity does not cache transient fallback errors', async () => {
  clearCaches();
  let fail = true;
  const mockFetch = async (url) => {
    if (url.includes('geocoding')) {
      return {
        ok: true,
        json: async () => ({ results: [{ name: 'Pune', latitude: 18.52, longitude: 73.85, country_code: 'IN' }] }),
      };
    }
    if (fail) {
      return { ok: false, status: 503, json: async () => ({}) };
    }
    return {
      ok: true,
      json: async () => ({
        current: { pm2_5: 25, pm10: 35, us_aqi: 75, wind_speed_10m: 5 },
        hourly: { time: ['2026-01-01T00:00'], pm2_5: [25], pm10: [35], us_aqi: [75], wind_speed_10m: [5] },
      }),
    };
  };

  const first = await fetchAirQualityByCity('Pune', { fetchImpl: mockFetch, useCache: true });
  assert.strictEqual(first.source, 'fallback');
  assert.strictEqual(first.aqi, null);

  fail = false;
  const second = await fetchAirQualityByCity('Pune', { fetchImpl: mockFetch, useCache: true });
  assert.strictEqual(second.source, 'open-meteo');
  assert.strictEqual(second.aqi, 75);
  clearCaches();
});

test('fetchAirQualityByCity parses lat, lon coordinates without calling geocoding', async () => {
  clearCaches();
  let geoCalls = 0;
  let aqCalls = 0;
  const mockFetch = async (url) => {
    if (url.includes('geocoding')) {
      geoCalls += 1;
      return { ok: true, json: async () => ({ results: [] }) };
    }
    aqCalls += 1;
    return {
      ok: true,
      json: async () => ({
        current: { pm2_5: 18, pm10: 28, us_aqi: 60, wind_speed_10m: 6 },
        hourly: { time: ['2026-01-01T00:00'], pm2_5: [18], pm10: [28], us_aqi: [60], wind_speed_10m: [6] },
      }),
    };
  };

  const result = await fetchAirQualityByCity('28.6139, 77.2090', { fetchImpl: mockFetch, useCache: true });
  assert.strictEqual(geoCalls, 0);
  assert.strictEqual(aqCalls, 1);
  assert.strictEqual(result.locationSource, 'coordinates');
  assert.strictEqual(result.aqi, 60);
  clearCaches();
});
