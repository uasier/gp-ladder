type CacheEntry<T> = { at: number; value: T }

export type AsyncTtlCache<T> = {
  load: (code: string, now?: number) => Promise<T>
  peek: (code: string, now?: number) => T | undefined
  clear: (code?: string) => void
}

export function createAsyncTtlCache<T>(
  normalize: (raw: string) => string,
  invalidMessage: string,
  fetcher: (code: string) => Promise<T>,
  ttlMs: number,
  maxEntries = 500,
): AsyncTtlCache<T> {
  const cache = new Map<string, CacheEntry<T>>()
  const inflight = new Map<string, { epoch: number; gen: number; promise: Promise<T> }>()
  const generations = new Map<string, number>()
  let clearEpoch = 0

  function bumpGen(key: string): number {
    const next = (generations.get(key) ?? 0) + 1
    generations.set(key, next)
    return next
  }

  function pruneIfNeeded(now: number) {
    if (cache.size < maxEntries) return
    for (const [k, entry] of cache) {
      if (now - entry.at >= ttlMs) cache.delete(k)
    }
    while (cache.size >= maxEntries) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }

  return {
    load(code: string, now?: number): Promise<T> {
      const normalized = normalize(code)
      if (!normalized) return Promise.reject(new Error(invalidMessage))
      const checkTime = now ?? Date.now()
      const cached = cache.get(normalized)
      if (cached && checkTime - cached.at < ttlMs) return Promise.resolve(cached.value)
      const epoch = clearEpoch
      const gen = generations.get(normalized) ?? 0
      const pending = inflight.get(normalized)
      if (pending && pending.epoch === epoch && pending.gen === gen) return pending.promise
      const request = fetcher(normalized)
        .then((value) => {
          if (clearEpoch === epoch && (generations.get(normalized) ?? 0) === gen) {
            const stamp = now ?? Date.now()
            // 先删除旧槽位，避免 JS Map 原地覆写把刚刷新条目的插入顺序留在队首被误淘汰。
            cache.delete(normalized)
            pruneIfNeeded(stamp)
            cache.set(normalized, { at: stamp, value })
          }
          return value
        })
        .finally(() => {
          const current = inflight.get(normalized)
          if (current?.promise === request) inflight.delete(normalized)
        })
      inflight.set(normalized, { epoch, gen, promise: request })
      return request
    },
    peek(code: string, now?: number): T | undefined {
      const normalized = normalize(code)
      if (!normalized) return undefined
      const cached = cache.get(normalized)
      if (!cached) return undefined
      const checkTime = now ?? Date.now()
      return checkTime - cached.at < ttlMs ? cached.value : undefined
    },
    clear(code?: string) {
      if (!code) {
        clearEpoch += 1
        cache.clear()
        inflight.clear()
        generations.clear()
        return
      }
      const normalized = normalize(code)
      if (!normalized) return
      if (inflight.has(normalized)) {
        bumpGen(normalized)
        inflight.delete(normalized)
      } else {
        generations.delete(normalized)
      }
      cache.delete(normalized)
    },
  }
}
