import { DurableObject } from 'cloudflare:workers'

// 規範：同一 IP 每秒呼叫同一縣市不超過 1 次。多留一點間隔，吸收 Worker 與這裡之間的網路延遲差異
const MIN_INTERVAL_MS = 1200
const MAX_WAIT_MS = 30 * MIN_INTERVAL_MS

/**
 * 每個縣市一個，只負責發「幾毫秒後可以呼叫」的號碼牌，不經手車號。
 * 真正的呼叫留在 Worker 做：Durable Object 不一定在台灣，從那裡連出去可能被縣市擋掉。
 */
export class CityLimiter extends DurableObject {
  private nextAt = 0

  /** 回傳要等的毫秒數；排隊太長時回傳 null */
  reserve(): number | null {
    const now = Date.now()
    const at = Math.max(now, this.nextAt)
    if (at - now > MAX_WAIT_MS) return null
    this.nextAt = at + MIN_INTERVAL_MS
    return at - now
  }
}
