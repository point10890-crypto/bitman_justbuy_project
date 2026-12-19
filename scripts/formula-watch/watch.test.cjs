'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { networkAllowed, inspect, outcome } = require('./watch.cjs')
const { ProbeError } = require('./verify.cjs')
const api = 'https://api.bit-man.net'
const job = () => ({ id: 'job', at: new Date().toISOString(), token: 'NEVER_RECORD_THIS' })
function data(status) {
  return { checks: { 'eight-signal': { status }, riemann: { status } }, polled: { status } }
}
test('network is limited to production assets, the probe session, live and history read paths', () => {
  for (const route of ['/api/auth/me', '/api/analysis/formula-agent/riemann', '/api/analysis/formula-agent/eight-signal',
    '/api/analysis/formula-agent/riemann/history', '/api/analysis/formula-agent/eight-signal/history']) {
    assert.ok(networkAllowed('GET', api + route))
    assert.equal(networkAllowed('POST', api + route), false)
    assert.equal(networkAllowed('GET', api + route + '?extra=1'), false)
  }
  for (const mode of ['eight-signal', 'riemann']) {
    const history = api + '/api/analysis/formula-agent/' + mode + '/history'
    for (const query of ['today', 'previous', '2026-12-18']) {
      assert.ok(networkAllowed('GET', history + '?date=' + query))
      assert.equal(networkAllowed('POST', history + '?date=' + query), false)
      assert.equal(networkAllowed('GET', history + '?date=' + query + '&date=previous'), false)
    }
    for (const bad of ['?date=2026-2-8', '?date=2026-12-18#skip', '?date=2026-12-18&extra=1',
      '?extra=1&date=2026-12-18', '?date=today&date=2026-12-18']) assert.equal(networkAllowed('GET', history + bad), false)
  }
  for (const url of [api + '/api/admin/users', api + '/api/analysis/formula-agent/eight-signal/replay',
    api + '/api/analysis/formula-agent/other/history', api + '/api/analysis/formula-agent/riemann/history/extra',
    'https://other.example/', 'http://api.bit-man.net/api/auth/me', 'https://bitman-justbuy.pages.dev/api/auth/me']) {
    assert.equal(networkAllowed('GET', url), false)
    assert.equal(networkAllowed('POST', url), false)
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
  const result = await inspect(job(), async () => { throw new ProbeError('CARD_CODES') })
  assert.deepEqual(result.errors, ['CARD_CODES', 'CARD_CODES'])
  assert.equal(result.outcome, 'FAILED')
})
test('raw errors cannot leak even if a token looks like a diagnostic code', async () => {
  const result = await inspect(job(), async j => { throw new Error(j.token) })
  assert.equal(result.outcome, 'FAILED')
  assert.ok(!JSON.stringify(result).includes(job().token))
})
test('a delayed poll, partial results, and market closure stay distinct', () => {
  for (const status of ['WAITING','CLOSED','PARTIAL','UNAVAILABLE']) assert.equal(outcome(data(status)), status)
  const input = data('READY')
  input.polled.status = 'WAITING'
  assert.equal(outcome(input), 'WAITING')
})
