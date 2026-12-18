'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { fresh, tick } = require('./alerts.cjs')
const { now, fixture, iso } = require('./alert-fixture.cjs')
const { summary } = require('./quality.cjs')
const { strategyUrl } = require('./verify.cjs')

function monitor() {
  const messages = []
  let book = fresh()
  async function run(input, at = now, status = 'sent') {
    await tick(book, input, async (text, expiry, beforePost) => {
      beforePost()
      messages.push(text)
      return { status, seconds: 10 }
    }, value => { book = structuredClone(value) }, () => at)
    // Simulate a service restart between readings.
    book = JSON.parse(JSON.stringify(book))
    return summary(book)
  }
  return { run, messages }
}

function empty(at) {
  const data = fixture(at)
  data.result.counts.selected = data.result.rows.length = data.result.riemann.rows.length = 0
  return data
}

test('per-strategy operator links, counts, partial cycles and redaction across repeated readings', async () => {
  const { run, messages } = monitor()
  const input = fixture()
  input.result.riemann.missing = 1
  input.state.diagnostics = { startedAt: iso(now - 60000), finishedAt: iso(now - 5000), phase: 'PUBLISHED',
    failures: { RIEMANN_BUDGET: 8, RIEMANN_UNVERIFIED: 8, PRIVATE_FIELD: 1 } }
  input.report = { outcome: 'FAILED', finished: iso(now - 1000), errors: ['REDACT_ME'] }
  await run(input)
  await run(input, now + 2000)
  const report = await run(input, now + 4000)
  assert.deepEqual(report.open, ['coverage', 'card'])
  const [day] = report.days
  assert.deepEqual([day.scans, day.partial, day.cardChecks, day.cardFailures, day.incidents], [1, 1, 1, 1, 2])
  assert.deepEqual(day.eight, { detected: 2, sent: 2, missed: 0, unknown: 0, pending: 0 })
  assert.equal(day.riemann.sent, 1)
  assert.equal(day.issues.find(x => x.code === 'RIEMANN_BUDGET').count, 1)
  assert.doesNotMatch(JSON.stringify(report), /테스트|00001A|PRIVATE_FIELD|REDACT_ME|https:/)
  assert.ok(messages[1].endsWith('/?formula=eight-signal#formula-agent'))
  assert.ok(messages[2].endsWith('/?formula=riemann#formula-agent'))
  assert.throws(() => strategyUrl('replay'))
})

test('lost eligibility after rejected POST accounts for all hits, informs operator and can qualify again', async () => {
  const { run, messages } = monitor()
  const rejected = await run(fixture(), now, 'retry')
  assert.equal(rejected.days[0].eight.pending, 2)
  assert.equal(rejected.days[0].retries, 1)
  assert.deepEqual(rejected.open, ['transport'])
  const withdrawn = await run(empty(now + 20000), now + 20000)
  assert.equal(withdrawn.days[0].eight.missed, 2)
  assert.equal(withdrawn.days[0].riemann.missed, 1)
  const restored = await run(empty(now + 35000), now + 35000)
  assert.equal(restored.days[0].issues.find(x => x.code === 'MISSED').count, 3)
  assert.equal(restored.days[0].recoveries, 1)
  assert.deepEqual(restored.open, [])
  assert.equal(messages.length, 2)
  assert.doesNotMatch(messages[1], /테스트|00001A/)
  const back = await run(fixture(now + 45000), now + 45000)
  assert.deepEqual(back.days[0].eight, { detected: 2, sent: 2, missed: 0, unknown: 0, pending: 0 })
})

test('unknown POST cannot become success, idle check and test messages are not scans', async () => {
  const { run, messages } = monitor()
  const closed = { state: { session: false, at: iso(now), expected: { status: 'CLOSED' } },
    report: { outcome: 'CLOSED', finished: iso(now) } }
  assert.deepEqual((await run(closed)).days, [])
  await run(fixture(), now, 'unknown')
  await run(empty(now + 35000), now + 35000, 'unknown')
  const { days } = await run(empty(now + 70000), now + 70000)
  assert.equal(messages.length, 2)
  assert.equal(days[0].eight.unknown, 2)
  assert.equal(days[0].eight.sent, 0)
  assert.equal(days[0].riemann.missed, 1)
  assert.equal(days[0].incidents, 1)
})

test('rollover closes pending picks after downtime and retains at most seven distinct active KST days', async () => {
  const { run } = monitor()
  await run(fixture(), now, 'retry')
  for (let i = 1; i < 9; i++) {
    const at = now + i * 86400000
    const data = empty(at)
    data.result.day = iso(at + 32400000).slice(0, 10).replaceAll('-', '')
    const { days } = await run(data, at)
    if (i === 1) assert.equal(days[1].eight.missed, 2)
    if (i === 8) {
      assert.equal(days.length, 7)
      assert.equal(days.at(-1).day, '2026-12-23')
    }
  }
})

test('one terminal scan failure is counted once, a newer publication is evidence for recovery', async () => {
  const { run } = monitor()
  const state = { at: iso(now), session: true, expected: { status: 'WAITING' },
    diagnostics: { phase: 'NO_DATA', startedAt: iso(now - 80000), finishedAt: iso(now - 1000), failures: { CHART: 60 } } }
  await run({ state })
  await run({ state }, now + 3000)
  const { days: [day] } = await run(empty(now + 30000), now + 30000)
  assert.deepEqual([day.scans, day.failed, day.incidents, day.recoveries], [2, 1, 1, 1])
  assert.equal(day.issues.find(x => x.code === 'CHART').count, 1)
})
