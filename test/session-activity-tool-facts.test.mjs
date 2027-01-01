import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compactionActivity } from '../lib/compactor/post-execute.js'
import { recallActivity } from '../lib/compactor/recall-tool.js'

test('compactionActivity: active/shadow/bypass 只传白名单元数据', () => {
  const active = compactionActivity({
    decision: 'replace',
    mode: 'active',
    adoptedFilter: 'search-paths-v1',
    filter: 'candidate-filter',
    fidelity: 'byte-exact',
    reason: null,
    rawBytes: 1000,
    afterBytes: 400,
    rawTokens: 250,
    afterTokens: 100,
    estimator: 'utf16-4-v1',
    diagnostics: ['private diagnostic'],
    sessionId: 'private-session',
    callId: 'private-call',
  }, true)
  assert.deepEqual(active, {
    decision: 'replace',
    mode: 'active',
    filter: 'search-paths-v1',
    fidelity: 'byte-exact',
    reason: null,
    rawBytes: 1000,
    afterBytes: 400,
    rawTokens: 250,
    afterTokens: 100,
    estimator: 'utf16-4-v1',
    sidecarStored: true,
  })
  assert.equal(JSON.stringify(active).includes('private'), false)

  const shadow = compactionActivity({
    decision: 'shadow-replace',
    mode: 'shadow',
    adoptedFilter: null,
    filter: 'terminal-clean-v1',
    fidelity: 'presentation',
    rawBytes: 800,
    afterBytes: 300,
    rawTokens: 200,
    afterTokens: 75,
    estimator: 'utf16-4-v1',
  })
  assert.equal(shadow.decision, 'shadow-replace')
  assert.equal(shadow.sidecarStored, false)
  assert.equal(shadow.filter, 'terminal-clean-v1')

  const bypass = compactionActivity({
    decision: 'bypass',
    mode: 'active',
    adoptedFilter: null,
    filter: null,
    fidelity: 'semantic',
    reason: 'not-smaller-with-hint',
    rawBytes: 80,
    afterBytes: 80,
    rawTokens: 20,
    afterTokens: 20,
    estimator: 'utf16-4-v1',
  })
  assert.equal(bypass.reason, 'not-smaller-with-hint')
  assert.equal(bypass.rawBytes, bypass.afterBytes)
  assert.equal(bypass.sidecarStored, false)
})

test('recallActivity: 显式目标调用与安全 selector 种类，不带 selector/正文/id', () => {
  const hit = recallActivity(
    { callId: 'original-call' },
    { id: '0123456789abcdef', selector: 'grep:private-token' },
    { recallOutcome: 'hit', requestBytes: 72, afterBytes: 321, reason: 'selector:grep' },
  )
  assert.deepEqual(hit, {
    targetCallId: 'original-call',
    selectorKind: 'selector:grep',
    outcome: 'hit',
    requestBytes: 72,
    recalledBytes: 321,
    recordPresent: true,
  })
  assert.equal(JSON.stringify(hit).includes('private-token'), false)
  assert.equal(JSON.stringify(hit).includes('0123456789abcdef'), false)

  const miss = recallActivity(
    null,
    { id: 'fedcba9876543210' },
    { recallOutcome: 'recall-expired', requestBytes: 44, afterBytes: 63, reason: 'recall-expired' },
  )
  assert.deepEqual(miss, {
    targetCallId: null,
    selectorKind: 'selector:tail',
    outcome: 'recall-expired',
    requestBytes: 44,
    recalledBytes: 63,
    recordPresent: false,
  })
})
