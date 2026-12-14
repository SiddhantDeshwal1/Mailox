export interface ClientTtlCacheOptions {
  maxEntries?: number;
  defaultTtlMs?: number;
}

export interface GetOrFetchOptions<T> {
  shouldCache?: (value: T) => boolean;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_TTL_MS = 15_000;

/**
 * In-memory client-side TTL cache with LRU eviction and in-flight request deduplication.
 * Safe for browser single-tab memory; cleared on logout or user reset.
 */
export class ClientTtlCache<V = unknown> {
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly entries = new Map<string, CacheEntry<V>>();
  private readonly inFlight = new Map<string, Promise<V>>();
  private readonly keyGenerations = new Map<string, number>();
  private clearEpoch = 0;

  constructor(options: ClientTtlCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.defaultTtlMs = Math.max(0, options.defaultTtlMs ?? DEFAULT_TTL_MS);
  }

  get size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  private pruneExpired(now = Date.now()): void {
    for (const [key, entry] of this.entries) {
      if (now >= entry.expiresAt) {
        this.entries.delete(key);
      }
    }
  }

  get<T extends V = V>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    if (Date.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }

    // Refresh insertion order so recently read entries stay at the MRU tail.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value as T;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  set<T extends V = V>(key: string, value: T, ttlMs = this.defaultTtlMs): void {
    if (ttlMs <= 0) {
      this.entries.delete(key);
      return;
    }

    if (this.entries.has(key)) {
      this.entries.delete(key);
    }

    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }

    this.entries.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  getOrFetch<T extends V = V>(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    options?: GetOrFetchOptions<T>
  ): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const startClearEpoch = this.clearEpoch;
    const startKeyGen = this.keyGenerations.get(key) ?? 0;

    const promise = fetcher()
      .then((value) => {
        const stillValid =
          this.clearEpoch === startClearEpoch &&
          (this.keyGenerations.get(key) ?? 0) === startKeyGen;
        if (
          stillValid &&
          (!options?.shouldCache || options.shouldCache(value))
        ) {
          this.set(key, value, ttlMs);
        }
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  invalidate(key: string): void {
    this.entries.delete(key);
    this.inFlight.delete(key);
    this.keyGenerations.set(key, (this.keyGenerations.get(key) ?? 0) + 1);
  }

  invalidatePrefix(prefix: string): void {
    const keysToInvalidate = new Set<string>();
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        keysToInvalidate.add(key);
      }
    }
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) {
        keysToInvalidate.add(key);
      }
    }
    for (const key of keysToInvalidate) {
      this.invalidate(key);
    }
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
    this.keyGenerations.clear();
    this.clearEpoch += 1;
  }
}

const registeredCaches = new Set<ClientTtlCache<unknown>>();
let clientCacheOverride: boolean | null = null;

export function registerClientCache<V>(
  cache: ClientTtlCache<V>
): ClientTtlCache<V> {
  registeredCaches.add(cache as ClientTtlCache<unknown>);
  return cache;
}

export function isClientCacheEnabled(): boolean {
  if (clientCacheOverride !== null) {
    return clientCacheOverride;
  }
  const isVitest =
    typeof process !== "undefined" && Boolean(process.env?.VITEST);
  return !isVitest;
}

/**
 * Allows tests to explicitly enable/disable apiClient TTL caching,
 * or pass `null` to restore environment auto-detection.
 */
export function setClientCacheEnabled(enabled: boolean | null): void {
  clientCacheOverride = enabled;
}

export function clearAllClientCaches(): void {
  for (const cache of registeredCaches) {
    cache.clear();
  }
}
