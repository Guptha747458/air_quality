/**
 * Lightweight in-memory TTL cache with LRU eviction.
 * No external dependencies.
 */
export class TtlCache {
  /**
   * @param {number} ttlMs   - Time-to-live in milliseconds (default 5 min)
   * @param {number} maxSize - Max entries before LRU eviction (default 200)
   */
  constructor(ttlMs = 5 * 60 * 1000, maxSize = 200) {
    this._ttlMs = ttlMs;
    this._maxSize = maxSize;
    /** @type {Map<string, {value: any, expiresAt: number}>} */
    this._store = new Map();
  }

  /** Return cached value or undefined if missing/expired. */
  get(key) {
    const entry = this._store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this._store.delete(key);
      return undefined;
    }
    // Move to end for LRU ordering
    this._store.delete(key);
    this._store.set(key, entry);
    return entry.value;
  }

  /** Store a value with the configured TTL. */
  set(key, value) {
    // Evict oldest if at capacity
    if (this._store.size >= this._maxSize) {
      const oldest = this._store.keys().next().value;
      this._store.delete(oldest);
    }
    this._store.set(key, { value, expiresAt: Date.now() + this._ttlMs });
  }

  /** Number of live entries. */
  get size() {
    return this._store.size;
  }

  /** Remove all entries. */
  clear() {
    this._store.clear();
  }
}
