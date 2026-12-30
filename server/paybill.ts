import type { City } from '../shared/cities.ts'
import { fetchCity } from '../shared/cityApi.ts'
import type { CarType } from '../shared/plate.ts'
import type { CityResult } from '../shared/types.ts'

// 規範要求同一 IP 每秒呼叫同一縣市不超過 1 次；本服務對外只有一個 IP，所以每個縣市各排一條佇列
const MIN_INTERVAL_MS = 1100
const MAX_QUEUE = 30
const CACHE_TTL_MS = 60_000

const queues = new Map<string, { tail: Promise<unknown>; size: number; lastAt: number }>()
const cache = new Map<string, { at: number; value: CityResult }>()

/** 依縣市排隊呼叫，並快取 60 秒避免重複查詢打爆縣市 API */
export async function queryCity(city: City, plate: string, carType: CarType): Promise<CityResult> {
  const key = `${city.id}:${carType}:${plate}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value

  let q = queues.get(city.id)
  if (!q) {
    q = { tail: Promise.resolve(), size: 0, lastAt: 0 }
    queues.set(city.id, q)
  }
  if (q.size >= MAX_QUEUE) {
    return { cityId: city.id, status: 'error', message: '查詢人數過多，請稍後再試', queriedAt: new Date().toISOString() }
  }

  const queue = q
  queue.size++
  const run = queue.tail.then(async () => {
    const wait = queue.lastAt + MIN_INTERVAL_MS - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    queue.lastAt = Date.now()
    return fetchCity(city, plate, carType, () => new Promise((r) => setTimeout(r, MIN_INTERVAL_MS)))
  })
  queue.tail = run.catch(() => undefined)

  try {
    const value = await run
    // 錯誤結果不快取，讓使用者可以馬上重試
    if (value.status === 'ok') cache.set(key, { at: Date.now(), value })
    return value
  } finally {
    queue.size--
  }
}
