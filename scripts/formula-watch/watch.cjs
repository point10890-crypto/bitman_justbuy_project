'use strict'

// A single Task Scheduler invocation. No interactive desktop, login or persistent profile.
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { verify, verifyHistory, verifyReplay, includesSnapshot, ProbeError, strategyUrl } = require('./verify.cjs')
const root = path.dirname(__dirname)
const inbox = path.join(root, 'inbox')
const reports = path.join(root, 'reports')
const ui = 'https://bitman-justbuy.pages.dev'
const api = 'https://api.bit-man.net'
const base = api + '/api/analysis/formula-agent/'
const me = api + '/api/auth/me'
const strategies = ['riemann', 'eight-signal']
const dates = { today: '오늘 누적', previous: '이전 거래일' }
const historyUrl = (mode, query) => base + mode + '/history' + (query ? '?date=' + query : '')
const reads = new Set([me, ...strategies.flatMap(mode => [
  base + mode, historyUrl(mode), ...Object.keys(dates).map(query => historyUrl(mode, query)),
])])
const day = date => new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 10)
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const now = () => new Date().toISOString()
function fail(code) { throw new ProbeError(code) }
function reason(error, stage) {
  // Never write URLs, request/response bodies, tokens, raw exception strings or browser traces.
  return error instanceof ProbeError && /^[A-Z][A-Z0-9_]{1,60}$/.test(error.message) ? error.message : stage
}
function save(target, value) {
  fs.writeFileSync(target + '.tmp', JSON.stringify(value) + '\n')
  fs.renameSync(target + '.tmp', target)
}
function report(record) {
  const date = day(new Date())
  fs.appendFileSync(path.join(reports, date + '.jsonl'), JSON.stringify(record) + '\n')
  save(path.join(reports, 'latest.json'), record)
  if (record.outcome === 'VERIFIED') save(path.join(reports, 'last-complete.json'), record)
  for (const entry of fs.readdirSync(reports, { withFileTypes: true })) {
    if (/^\d{4}-\d\d-\d\d\.jsonl$/.test(entry.name) && entry.isFile()
      && entry.name.slice(0, 10) < day(new Date(Date.now() - 31 * 86400000))) {
      fs.unlinkSync(path.join(reports, entry.name))
    }
  }
}

function probeRead(url) {
  if (reads.has(url)) return true
  const date = url.match(/\?date=(\d{4}-\d\d-\d\d)$/)?.[1]
  return !!date && strategies.some(mode => historyUrl(mode, date) === url)
}

function networkAllowed(method, url) {
  if (method !== 'GET') return false
  const target = new URL(url)
  return probeRead(url) || (target.origin === ui && !target.pathname.startsWith('/api/'))
}

async function checkPage(browser, job) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul',
    serviceWorkers: 'block', acceptDownloads: false,
  })
  // The site only sees a placeholder. Attach the short-lived grant to the exact
  // permitted requests in transit. No dashboard refresh, replay, AI or order calls.
  const marker = 'formula-card-probe'
  await context.addInitScript(({ origin, marker }) => {
    if (location.origin === origin) sessionStorage.setItem('bitman_token', marker)
  }, { origin: ui, marker })
  await context.route('**/*', async route => {
    const req = route.request()
    if (!networkAllowed(req.method(), req.url())) return route.abort()
    if (!probeRead(req.url())) return route.continue()
    if (req.headers().authorization !== 'Bearer ' + marker) return route.abort()
    return route.continue({ headers: { ...req.headers(), authorization: 'Bearer ' + job.token } })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(9500)
  const card = page.locator('#formula-agent')
  const history = card.locator('.formula-history')
  const checks = {}
  const responseFor = (url, timeout) =>
    page.waitForResponse(r => r.url() === url && r.request().method() === 'GET', { timeout })
  async function captureHistory(mode, query = '', replayOnly = false) {
    const region = replayOnly ? card.getByRole('region', { name: '8신호 재현 이력' }) : history
    const response = await responseFor(historyUrl(mode, query), query ? 5000 : 12000)
      .catch(() => fail('CARD_HISTORY_REQUEST'))
    if (response.status() !== 200) fail('STRATEGY_HTTP_' + response.status())
    const received = now()
    const payload = await response.json().catch(() => fail('CARD_HISTORY_JSON'))
    let last = 'CARD_HISTORY_RENDER'
    for (let i = 0; i < 20; i++) {
      const dom = await region.evaluate(el => {
        const buttons = Array.from(el.querySelectorAll('button')).filter(b => b.getClientRects().length)
        const input = el.querySelector('input[type=date]')
        const card = el.closest('#formula-agent')
        const tabs = card.querySelector('.formula-strategies')
        const status = card.querySelector(':scope > [role="status"]')
        const replay = el.querySelector('[data-replay-date]')
        const prior = el.querySelector('[data-prior-date]')
        const visibleText = el => el?.getClientRects().length ? el.innerText : ''
        const detections = attr => Array.from(el.querySelectorAll('[' + attr + ']'), row => {
          const summary = row.querySelector('summary')
          return { code: row.getAttribute(attr), text: visibleText(summary), change: summary?.querySelector('b')?.innerText }
        })
        return {
          strategy: el.dataset.strategy, date: el.dataset.date, state: el.dataset.state,
          text: el.innerText, input: input?.value,
          historyFirst: !!(tabs?.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
            && !!(status?.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING),
          controls: !!input?.getClientRects().length &&
            ['오늘 누적', '이전 거래일'].every(name => buttons.some(b => b.innerText.trim() === name)),
          rows: detections('data-history-code'),
          prior: prior && { date: prior.dataset.priorDate, text: visibleText(prior), rows: detections('data-prior-code') },
          replay: replay && { date: replay.dataset.replayDate, text: visibleText(replay),
            rows: Array.from(el.querySelectorAll('[data-replay-code]'), row =>
              ({ code: row.dataset.replayCode, text: visibleText(row) })) },
          fits: el.scrollWidth <= el.clientWidth + 1 && el.clientWidth > 0,
        }
      })
      if (!dom.fits) fail('CARD_HISTORY_OVERFLOW')
      try {
        if (replayOnly) {
          if (payload?.strategy !== mode || dom.rows.length || dom.prior ||
            (!payload.replay && !dom.text.includes('저장된 재현 결과가 없습니다'))) fail('CARD_REPLAY_DISPLAY')
          return { summary: verifyReplay(mode, payload.replay, dom.replay, payload.today) }
        }
        return { summary: verifyHistory(mode, payload, dom, received, query), payload }
      }
      catch (e) { last = reason(e, 'CARD_HISTORY_MISMATCH') }
      await pause(100)
    }
    fail(last)
  }
  async function selectDate(mode, query) {
    const [result] = await Promise.all([
      captureHistory(mode, query),
      dates[query] ? history.getByRole('button', { name: dates[query], exact: true }).click()
        : history.getByLabel('조회 날짜', { exact: true }).fill(query),
    ])
    return result
  }
  async function stored(mode, live, result) {
    if (includesSnapshot(live, result.payload)) return result
    // A scan can complete between the history GET and the live GET.
    const retry = await selectDate(mode, 'today')
    if (!includesSnapshot(live, retry.payload)) fail('CARD_HISTORY_MISSING')
    return retry
  }
  async function capture(mode, poll = false) {
    const response = await responseFor(base + mode, poll ? 40000 : 12000)
    if (response.status() !== 200) fail('STRATEGY_HTTP_' + response.status())
    const payload = await response.json()
    const received = now()
    // React commits asynchronously. A scan may also finish while the page is open.
    let last = 'CARD_RENDER'
    for (let i = 0; i < 26; i++) {
      const dom = await card.evaluate(el => {
        const all = s => Array.from(el.querySelectorAll(s)).filter(e => !e.closest('.formula-history'))
        return {
          active: el.querySelector('button[aria-pressed=true] code')?.innerText,
          text: all(':scope > *').map(e => e.innerText).join('\n'),
          codes: all('summary small').filter(e => e.getClientRects().length).map(e => e.innerText.trim()),
          counts: all('.formula-counts dd').map(e => Number(e.innerText)),
          times: all('time').map(e => e.dateTime),
          fits: el.scrollWidth <= el.clientWidth + 1 && el.clientWidth > 0,
        }
      })
      if (!dom.fits) fail('CARD_OVERFLOW')
      const frame = read(path.join(inbox, 'state.json'))
      const matches = [frame.expected, job.expected].find(s =>
        (s.result?.snapshot_time ?? null) === (payload.result?.snapshot_time ?? null)
        && (s.status === 'CLOSED') === (payload.status === 'CLOSED'))
      if (matches) {
        try { return { ...verify(mode, payload, dom, matches, received), received } }
        catch (e) { last = reason(e, 'CARD_MISMATCH') }
      } else last = 'SNAPSHOT_ROLLOVER'
      await pause(i < 4 ? 100 : 500)
    }
    fail(last)
  }
  const [auth, html] = await Promise.all([
    page.waitForResponse(r => r.url() === me && r.request().method() === 'GET', { timeout: 15000 }),
    page.goto(strategyUrl(job.poll), { waitUntil: 'domcontentloaded', timeout: 15000 }),
  ])
  if (!html?.ok() || new URL(page.url()).origin !== ui) fail('PAGES_LOAD')
  if (auth.status() !== 200) fail('AUTH_HTTP_' + auth.status())
  if ((await auth.json()).name !== 'Formula Probe') fail('UNEXPECTED_SESSION')
  await card.waitFor({ state: 'visible' })
  // Test the same Telegram link before a manual click can hide wrong routing.
  const active = card.locator('button[aria-pressed=true] code')
  if ((await active.innerText()).trim() !== 'GET /api/analysis/formula-agent/' + job.poll) fail('CARD_DEEP_LINK')
  await card.getByRole('status').filter({ hasText: '421종목 범위' }).first().waitFor({ state: 'visible' })
  // Always switch tabs. An in-flight request from the deep link cannot satisfy
  // the first pair of waits, and the last tab stays active for the timer check.
  let linkedHistory
  for (const mode of [strategies.find(s => s !== job.poll), job.poll]) {
    const [live, initial] = await Promise.all([
      capture(mode), captureHistory(mode),
      card.locator('.formula-strategies button').filter({ hasText: 'GET /api/analysis/formula-agent/' + mode }).click(),
    ])
    const checked = await stored(mode, live, initial)
    if (mode === job.poll) linkedHistory = checked
    checks[mode] = { ...live, history: checked.summary }
    if (live.status === 'CLOSED') {
      const byDate = {}
      for (const query of ['today', initial.payload.previousTradingDay, 'previous']) {
        const result = await selectDate(mode, query)
        byDate[dates[query] ? query : 'calendar'] = result.summary
      }
      const expected = byDate.today.status === 'CLOSED' ? byDate.previous : byDate.today
      if (initial.summary.date !== expected.date) fail('CARD_HISTORY_DEFAULT')
      checks[mode].byDate = byDate
    } else if (live.status !== 'UNAVAILABLE' && initial.summary.date !== day(new Date(live.received))) {
      fail('CARD_HISTORY_DEFAULT')
    }
  }
  // Observe the application's own timer, not a test-triggered refresh.
  const polled = await capture(job.poll, true)
  const current = await stored(job.poll, polled, linkedHistory)
  // Inspect the saved result on card selection only. Never press the separate rerun action.
  if (polled.status === 'CLOSED' && checks['eight-signal'].status === 'CLOSED') {
    const [saved] = await Promise.all([
      captureHistory('eight-signal', '', true),
      card.locator('.formula-strategies button').filter({ hasText: '8신호 저장 자료 재현' }).click(),
    ])
    checks['eight-signal'].savedCard = saved.summary
  }
  return { checks, linked: job.poll, polled: { mode: job.poll, ...polled, history: current.summary } }
}

async function runAttempt(job, index) {
  const { chromium } = require('playwright-core')
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(file => fs.existsSync(file))
  if (!candidates.length) fail('BROWSER_MISSING')
  const browser = await chromium.launch({
    executablePath: candidates[index % candidates.length], headless: true,
    chromiumSandbox: true, timeout: 12000,
  }).catch(() => fail('BROWSER_START'))
  try { return await checkPage(browser, job) }
  finally { await browser.close().catch(() => {}) }
}

function outcome({ checks, polled }) {
  const states = [...strategies.map(mode => checks[mode].status), polled.status]
  if (states.every(s => s === 'CLOSED')) return 'CLOSED'
  if (states.every(s => s === 'READY')) return 'VERIFIED'
  if (states.includes('UNAVAILABLE')) return 'UNAVAILABLE'
  if (states.includes('WAITING')) return 'WAITING'
  return 'PARTIAL'
}

async function inspect(job, attempt = runAttempt) {
  const errors = []
  const started = now()
  for (let i = 0; i < 2; i++) {
    try {
      const data = await attempt(job, i)
      return { id: job.id, started, finished: now(), outcome: outcome(data), errors, ...data, diagnostics: job.diagnostics }
    } catch (failure) {
      errors.push(reason(failure, 'BROWSER_OR_NETWORK'))
      if (Date.now() - Date.parse(job.at) > 87000) break
    }
  }
  return { id: job.id, started, finished: now(), outcome: 'FAILED', errors, diagnostics: job.diagnostics }
}

async function main() {
  const file = path.join(inbox, 'job.json')
  if (!fs.existsSync(path.join(inbox, 'enabled')) || !fs.existsSync(file)) return
  const job = read(file)
  const age = Date.now() - Date.parse(job.at)
  if (!(age >= -2000 && age < 80000) || !strategies.includes(job.poll)) return
  const last = path.join(reports, 'latest.json')
  if (fs.existsSync(last)) {
    try { if (read(last).id === job.id) return } catch { /* Replace an incomplete report. */ }
  }
  const result = await inspect(job)
  report(result)
  if (result.outcome === 'FAILED') process.exitCode = 2
}

if (require.main === module) main().catch(() => { process.exitCode = 3 })
module.exports = { networkAllowed, inspect, outcome }
