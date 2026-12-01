import test from 'node:test'
import assert from 'node:assert/strict'
import { assessFundingAdmission } from '../packages/orchestration/src/funding-admission.mjs'

function admit(overrides = {}, totals = {}) {
  return assessFundingAdmission({
    store: { fundingTotals: () => ({ today: 0, month: 0, unknownToday: 0, unknownMonth: 0, ...totals }) },
    state: { runs: [], budgetReservations: {} },
    botId: 'bot', policy: {}, estimatedCostUsd: 0.5, ...overrides,
  })
}

test('funding admission applies Bot daily and monthly limits, including zero', () => {
  assert.deepEqual(admit({ policy: { botDailyLimitUsd: 0 }, estimatedCostUsd: 0 }), { accepted: true, scopes: ['bot'] })
  assert.equal(admit({ policy: { botDailyLimitUsd: 0 }, estimatedCostUsd: 1e-12 }).reason, 'bot-daily-limit')
  assert.equal(admit({ policy: { botDailyLimitUsd: 1, botMonthlyLimitUsd: 1 } }, { month: 0.6 }).reason, 'bot-monthly-limit')
})

test('funding admission includes outstanding holds and refuses unknown spend', () => {
  const state = { runs: [], budgetReservations: { previous: { id: 'previous', packages: [{ estimatedCostUsd: 0.75 }] } } }
  const request = { state, scopeId: 'account', policy: { accountDailyLimitUsd: 1 } }
  assert.deepEqual(admit(request), { accepted: false, reason: 'account-daily-limit', scope: 'account', limitUsd: 1, spentUsd: 0, reservedUsd: 0.75 })
  assert.equal(admit({ ...request, excludeRunId: 'previous' }).accepted, true)
  assert.equal(admit(request, { unknownToday: 1 }).reason, 'account-daily-usage-unknown')
  assert.equal(admit({ estimatedCostUsd: null }).reason, 'funding-estimate-unknown')
  assert.throws(() => admit({ policy: { projectDailyLimitUsd: 1 } }), { code: 'INVALID_FUNDING_POLICY' })
})
