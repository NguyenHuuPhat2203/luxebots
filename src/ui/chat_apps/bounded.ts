/** Caches that stay bounded: a long-running bot forgets the oldest key past `MAX_CACHE`. */

export const MAX_CACHE = 500;

/** Forgets the oldest key when `cache` holds more than `MAX_CACHE`. */
export function trim(cache: Set<string> | Map<string, unknown>): void {
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string);
}

/** Keeps `key` as the newest of `set`. */
export function remember(set: Set<string>, key: string): void {
  set.add(key);
  trim(set);
}
