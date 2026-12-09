import test from 'node:test'
import assert from 'node:assert/strict'
import type {
  BannerStorage,
  ClaimedRecommendation,
  ProactiveBannerClient,
} from './proactiveBanner.ts'
import {
  commitDisplayAndAck,
  dismissRecommendationBanner,
  openRecommendationSession,
  reconcilePendingAcks,
  selectVisibleBanners,
} from './proactiveBanner.ts'

function memoryStorage(): BannerStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
  }
}

function makeRec(overrides: Partial<ClaimedRecommendation> = {}): ClaimedRecommendation {
  return {
    recommendationId: 'rec-1',
    scopeId: 'user-1',
    deviceId: 'desktop-1',
    claimToken: 'clm-1',
    safeTitle: 'PR 检查摘要',
    safeSummary: '2 项 CI 已完成',
    sessionId: 'sess-1',
    state: 'claimed',
    ...overrides,
  }
}

test('unclaimed or other-device recommendations are not displayed', () => {
  const storage = memoryStorage()
  const items = [
    makeRec({ recommendationId: 'rec-other', deviceId: 'desktop-2' }),
    makeRec({ recommendationId: 'rec-unknown', state: 'unknown' }),
    makeRec({ recommendationId: 'rec-noclaim', claimToken: '' }),
    makeRec({ recommendationId: 'rec-mine', deviceId: 'desktop-1' }),
  ]
  const visible = selectVisibleBanners(items, 'desktop-1', storage)
  assert.deepEqual(
    visible.map((v) => v.recommendationId),
    ['rec-mine'],
  )
})

test('dismiss hides banner locally without writing negative feedback', () => {
  const storage = memoryStorage()
  const rec = makeRec()
  const res = dismissRecommendationBanner(rec, storage)
  assert.deepEqual(res, { dismissed: true, negativeFeedbackWritten: false })
  assert.equal(selectVisibleBanners([rec], 'desktop-1', storage).length, 0)
})

test('open session only sends viewed and navigates without takeover', async () => {
  const viewed: string[] = []
  const opened: string[] = []
  const client: ProactiveBannerClient = {
    ackDelivery: async () => {},
    markSessionViewed: async (sessionId) => {
      viewed.push(sessionId)
    },
  }
  await openRecommendationSession(makeRec({ sessionId: 'sess-42' }), client, (id) => opened.push(id))
  assert.deepEqual(viewed, ['sess-42'])
  assert.deepEqual(opened, ['sess-42'])
})

test('failed ACK stays unconfirmed locally and reconciles on restart without duplicating recommendation', async () => {
  const storage = memoryStorage()
  const rec = makeRec({ recommendationId: 'rec-crash' })
  let shouldFail = true
  const ackedTokens: string[] = []
  const client: ProactiveBannerClient = {
    ackDelivery: async (payload) => {
      if (shouldFail) throw new Error('network down')
      ackedTokens.push(payload.claimToken)
    },
    markSessionViewed: async () => {},
  }

  const first = await commitDisplayAndAck(rec, client, storage, '2026-12-09T10:00:00Z')
  assert.equal(first.acked, false)

  // Simulated restart: same recommendation list arrives, reconcile runs for original device.
  shouldFail = false
  const reconciled = await reconcilePendingAcks('desktop-1', client, storage)
  assert.deepEqual(reconciled, { reconciled: 1, remaining: 0 })
  assert.deepEqual(ackedTokens, ['clm-1'])

  // Duplicate items with the same recommendationId never display a second banner.
  const visible = selectVisibleBanners([rec, rec], 'desktop-1', storage)
  assert.equal(visible.length, 1)
})
