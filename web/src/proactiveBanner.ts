export type BannerRecommendationState = 'claimed' | 'acked' | 'unknown' | 'dismissed'

export interface ClaimedRecommendation {
  recommendationId: string
  scopeId: string
  deviceId: string
  claimToken: string
  safeTitle: string
  safeSummary: string
  sessionId: string
  state: BannerRecommendationState
}

export interface PendingAckRecord {
  recommendationId: string
  scopeId: string
  deviceId: string
  claimToken: string
  displayedAt: string
}

export interface BannerStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface ProactiveBannerClient {
  ackDelivery(rec: { recommendationId: string; scopeId: string; deviceId: string; claimToken: string }): Promise<void>
  markSessionViewed(sessionId: string): Promise<void>
}

const PENDING_ACKS_KEY = 'luckyagent.proactive.pending_acks.v1'
const DISMISSED_IDS_KEY = 'luckyagent.proactive.dismissed_ids.v1'
const ACKED_IDS_KEY = 'luckyagent.proactive.acked_ids.v1'

function readJSON<T>(storage: BannerStorage, key: string, fallback: T): T {
  try {
    const raw = storage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJSON<T>(storage: BannerStorage, key: string, value: T): void {
  storage.setItem(key, JSON.stringify(value))
}

/**
 * Only displays recommendations explicitly claimed for THIS deviceId and not
 * already dismissed/acked locally; deduplicates by recommendationId so restart
 * reconciliation never creates a second banner.
 */
export function selectVisibleBanners(
  items: ClaimedRecommendation[],
  currentDeviceId: string,
  storage: BannerStorage,
): ClaimedRecommendation[] {
  const dismissed = new Set(readJSON<string[]>(storage, DISMISSED_IDS_KEY, []))
  const seen = new Set<string>()
  const visible: ClaimedRecommendation[] = []
  for (const item of items) {
    if (!item.recommendationId || seen.has(item.recommendationId)) continue
    if (item.deviceId !== currentDeviceId) continue
    if (item.state !== 'claimed' && item.state !== 'acked') continue
    if (!item.claimToken) continue
    if (dismissed.has(item.recommendationId)) continue
    seen.add(item.recommendationId)
    visible.push(item)
  }
  return visible
}

/**
 * Records local unconfirmed delivery before sending ACK. If ACK fails (e.g.
 * crash or disconnect), it stays in pending_acks for same-device startup
 * reconciliation rather than creating a new recommendation.
 */
export async function commitDisplayAndAck(
  rec: ClaimedRecommendation,
  client: ProactiveBannerClient,
  storage: BannerStorage,
  nowISO = new Date().toISOString(),
): Promise<{ acked: boolean }> {
  const ackedIds = new Set(readJSON<string[]>(storage, ACKED_IDS_KEY, []))
  if (ackedIds.has(rec.recommendationId)) {
    return { acked: true }
  }
  const pending = readJSON<PendingAckRecord[]>(storage, PENDING_ACKS_KEY, [])
  if (!pending.some((p) => p.recommendationId === rec.recommendationId)) {
    pending.push({
      recommendationId: rec.recommendationId,
      scopeId: rec.scopeId,
      deviceId: rec.deviceId,
      claimToken: rec.claimToken,
      displayedAt: nowISO,
    })
    writeJSON(storage, PENDING_ACKS_KEY, pending)
  }
  try {
    await client.ackDelivery({
      recommendationId: rec.recommendationId,
      scopeId: rec.scopeId,
      deviceId: rec.deviceId,
      claimToken: rec.claimToken,
    })
    ackedIds.add(rec.recommendationId)
    writeJSON(storage, ACKED_IDS_KEY, Array.from(ackedIds))
    writeJSON(
      storage,
      PENDING_ACKS_KEY,
      pending.filter((p) => p.recommendationId !== rec.recommendationId),
    )
    return { acked: true }
  } catch {
    return { acked: false }
  }
}

/**
 * On startup, reconciles unconfirmed ACKs ONLY for the original claiming device.
 */
export async function reconcilePendingAcks(
  currentDeviceId: string,
  client: ProactiveBannerClient,
  storage: BannerStorage,
): Promise<{ reconciled: number; remaining: number }> {
  const pending = readJSON<PendingAckRecord[]>(storage, PENDING_ACKS_KEY, [])
  const ackedIds = new Set(readJSON<string[]>(storage, ACKED_IDS_KEY, []))
  const stillPending: PendingAckRecord[] = []
  let reconciled = 0
  for (const record of pending) {
    if (record.deviceId !== currentDeviceId) {
      stillPending.push(record)
      continue
    }
    try {
      await client.ackDelivery(record)
      ackedIds.add(record.recommendationId)
      reconciled++
    } catch {
      stillPending.push(record)
    }
  }
  writeJSON(storage, ACKED_IDS_KEY, Array.from(ackedIds))
  writeJSON(storage, PENDING_ACKS_KEY, stillPending)
  return { reconciled, remaining: stillPending.length }
}

/**
 * Opening a session from the banner only sends `viewed`; it never takes over
 * background execution or writes a user query.
 */
export async function openRecommendationSession(
  rec: ClaimedRecommendation,
  client: ProactiveBannerClient,
  onNavigateSession: (sessionId: string) => void,
): Promise<void> {
  await client.markSessionViewed(rec.sessionId)
  onNavigateSession(rec.sessionId)
}

/**
 * Dismissing the banner hides it locally and NEVER writes negative feedback or
 * long-term memory.
 */
export function dismissRecommendationBanner(
  rec: ClaimedRecommendation,
  storage: BannerStorage,
): { dismissed: true; negativeFeedbackWritten: false } {
  const dismissed = new Set(readJSON<string[]>(storage, DISMISSED_IDS_KEY, []))
  dismissed.add(rec.recommendationId)
  writeJSON(storage, DISMISSED_IDS_KEY, Array.from(dismissed))
  return { dismissed: true, negativeFeedbackWritten: false }
}
