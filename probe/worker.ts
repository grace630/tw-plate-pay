// 連線測試用：從 Cloudflare Workers 對各縣市 API 各試一次，確認哪些連得到。
// 只用固定的假車號，不接受使用者輸入；測完即可刪除。
import { CITIES, type City } from '../shared/cities.ts'

const PLATE = 'TEST-0001'
const TIMEOUT_MS = 10_000
// Workers 每個請求同時對外連線數有上限，超過會排隊；自己控制才不會把排隊時間算進逾時
const CONCURRENCY = 5
// 避免重新整理時連續打縣市 API（規範：同一 IP 每秒不超過 1 次）
const CACHE_MS = 30_000

interface Probe {
  city: string
  ok: boolean
  detail: string
  ms: number
}

let cached: { at: number; text: string } | undefined

async function probe(city: City): Promise<Probe> {
  const start = Date.now()
  const done = (ok: boolean, detail: string): Probe => ({ city: city.name, ok, detail, ms: Date.now() - start })
  try {
    const res = await fetch(`${city.apiBase}/Parking/PayBill/CarID/${PLATE}/CarType/C`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = await res.text()
    if (!res.ok) return done(false, `HTTP ${res.status}`)
    try {
      const status = (JSON.parse(body) as { Status?: unknown } | null)?.Status
      // 假車號可能被回「格式有誤」，但有依規範回應 Status 就代表連得到
      return typeof status === 'string' ? done(true, status) : done(false, 'JSON 沒有 Status 欄位')
    } catch {
      return done(false, `HTTP ${res.status}，但不是 JSON（可能是阻擋頁）`)
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') return done(false, '逾時')
    return done(false, err instanceof Error ? err.message : String(err))
  }
}

async function runAll(): Promise<Probe[]> {
  const results: Probe[] = new Array(CITIES.length)
  let next = 0
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < CITIES.length) {
        const i = next++
        results[i] = await probe(CITIES[i])
      }
    }),
  )
  return results
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== '/') return new Response('Not found', { status: 404 })

    if (!cached || Date.now() - cached.at >= CACHE_MS) {
      const colo = (request as Request & { cf?: { colo?: string } }).cf?.colo ?? '未知'
      const results = await runAll()
      const text = [
        `連得到 ${results.filter((r) => r.ok).length} / ${results.length} 個縣市`,
        `Cloudflare 機房：${colo}　時間：${new Date().toISOString()}`,
        '',
        ...results.map((r) => `${r.ok ? '✅' : '❌'} ${r.city}　${r.detail}　${r.ms} ms`),
      ].join('\n')
      cached = { at: Date.now(), text }
    }
    return new Response(cached.text, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  },
}
