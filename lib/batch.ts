/** Pure helpers (no @/ imports) so tests can load them directly. */

/** SQLite accepts a limited number of values in one query. */
export async function inChunks<T, R>(ids: T[], query: (ids: T[]) => PromiseLike<R[]>, size = 1000): Promise<R[]> {
  const rows: R[] = [];
  for (let i = 0; i < ids.length; i += size) {
    for (const row of await query(ids.slice(i, i + size))) rows.push(row);
  }
  return rows;
}

export function groupBy<K, T>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/** Remembers an answer for `ms`, for at most `max` keys. */
export function shortCache<T>(ms: number, max: number, now: () => number = Date.now) {
  const kept = new Map<string, { value: T; until: number }>();
  return {
    get(key: string): T | undefined {
      const hit = kept.get(key);
      return hit && hit.until > now() ? hit.value : undefined;
    },
    set(key: string, value: T) {
      kept.delete(key);
      if (kept.size >= max) kept.delete(kept.keys().next().value!);
      kept.set(key, { value, until: now() + ms });
    },
  };
}
