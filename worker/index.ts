import { Hono } from 'hono'
import { CITIES, findCity, type City } from '../shared/cities.ts'
import { fetchCity } from '../shared/cityApi.ts'
import { isCarType, isValidPlate, normalizePlate, type CarType } from '../shared/plate.ts'
import type { CityResult } from '../shared/types.ts'
import type { CityLimiter } from './cityLimiter.ts'

export { CityLimiter } from './cityLimiter.ts'

interface Env {
  CITY_LIMITER: DurableObjectNamespace<CityLimiter>
  IP_LIMITER: RateLimit
}

const CACHE_TTL_MS = 60_000
const CACHE_MAX = 500
// 只放記憶體、不寫入任何儲存空間，避免留下車號。各執行個體不共用，所以只是盡量減少重複呼叫
const cache = new Map<string, { at: number; value: CityResult }>()

function saveCache(key: string, value: CityResult) {
  const now = Date.now()
  for (const [k, v] of cache) {
    if (now - v.at >= CACHE_TTL_MS || cache.size >= CACHE_MAX) cache.delete(k)
  }
  cache.set(key, { at: now, value })
}

class QueueFullError extends Error {}

async function waitTurn(env: Env, city: City): Promise<void> {
  const wait = await env.CITY_LIMITER.getByName(city.id).reserve()
  if (wait === null) throw new QueueFullError()
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
}

async function queryCity(env: Env, city: City, plate: string, carType: CarType): Promise<CityResult> {
  const key = `${city.id}:${carType}:${plate}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value

  try {
    await waitTurn(env, city)
    const value = await fetchCity(city, plate, carType, () => waitTurn(env, city))
    // 錯誤結果不快取，讓使用者可以馬上重試
    if (value.status === 'ok') saveCache(key, value)
    return value
  } catch (err) {
    const full = err instanceof QueueFullError
    if (!full) console.warn(`[limiter] ${city.id}: ${err instanceof Error ? err.message : err}`)
    const message = full ? '查詢人數過多，請稍後再試' : '查詢服務暫時異常，請稍後再試'
    return { cityId: city.id, status: 'error', message, queriedAt: new Date().toISOString() }
  }
}

const app = new Hono<{ Bindings: Env }>()

app.get('/api/cities', (c) => c.json(CITIES.map(({ id, name, region, officialUrl }) => ({ id, name, region, officialUrl }))))

app.get('/api/paybill/:cityId', async (c) => {
  const { success } = await c.env.IP_LIMITER.limit({ key: c.req.header('cf-connecting-ip') ?? 'unknown' })
  if (!success) {
    c.header('Retry-After', '60')
    return c.json({ error: '查詢太頻繁，請稍後再試' }, 429)
  }

  const city = findCity(c.req.param('cityId'))
  if (!city) return c.json({ error: '不支援的縣市' }, 404)

  const plate = normalizePlate(c.req.query('plate') ?? '')
  const carType = c.req.query('type')
  if (!isValidPlate(plate)) return c.json({ error: '車號格式不正確' }, 400)
  if (!isCarType(carType)) return c.json({ error: '車種不正確' }, 400)

  c.header('Cache-Control', 'no-store')
  return c.json(await queryCity(c.env, city, plate, carType))
})

export default app
