'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { networkAllowed, inspect, outcome } = require('./watch.cjs')
const api = 'https://api.bit-man.net'
const job = () => ({ id: 'job', at: new Date().toISOString(), token: 'NEVER_RECORD_THIS' })
function data(status) {
  return { checks: { 'eight-signal': { status }, riemann: { status } }, polled: { status } }
}
test('network is limited to production assets and the three exact read paths', () => {
  for (const route of ['/api/auth/me', '/api/analysis/formula-agent/riemann', '/api/analysis/formula-agent/eight-signal']) {
    assert.ok(networkAllowed('GET', api + route))
    assert.equal(networkAllowed('POST', api + route), false)
    assert.equal(networkAllowed('GET', api + route + '?extra=1'), false)
  }
  for (const url of [api + '/api/admin/users', api + '/api/analysis/formula-agent/eight-signal/replay',
    'https://other.example/', 'http://api.bit-man.net/api/auth/me', 'https://bitman-justbuy.pages.dev/api/auth/me']) {
    assert.equal(networkAllowed('GET', url), false)
  }
  assert.ok(networkAllowed('GET', 'https://bitman-justbuy.pages.dev/assets/index-abcd.js'))
})
test('one transient failure recovers without exposing errors or credential', async () => {
  const result = await inspect(job(), async (j, i) => {
    if (i === 0) throw new Error('Failure ' + j.token)
    return data('READY')
  })
  assert.equal(result.outcome, 'VERIFIED')
  assert.deepEqual(result.errors, ['BROWSER_OR_NETWORK'])
  assert.ok(!JSON.stringify(result).includes(job().token))
})
test('persistent failure stops after two attempts and cannot look healthy', async () => {
  const result = await inspect(job(), async () => { throw new Error('CARD_CODES') })
  assert.deepEqual(result.errors, ['CARD_CODES', 'CARD_CODES'])
  assert.equal(result.outcome, 'FAILED')
})
test('a delayed poll, partial results, and market closure stay distinct', () => {
  for (const status of ['WAITING','CLOSED','PARTIAL','UNAVAILABLE']) assert.equal(outcome(data(status)), status)
  const input = data('READY')
  input.polled.status = 'WAITING'
  assert.equal(outcome(input), 'WAITING')
})
