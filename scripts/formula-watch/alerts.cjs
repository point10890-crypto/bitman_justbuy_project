'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { signals } = require('./alert-signals.cjs')
const { health } = require('./alert-health.cjs')
const { telegram } = require('./telegram.cjs')
const { dayOf, strategyUrl } = require('./verify.cjs')
const { observe, recordDelivery, summary, keyOf } = require('./quality.cjs')
const card = strategy => '\n\n운영 앱 카드 ' + (strategy ? strategyUrl(strategy) : 'https://bitman-justbuy.pages.dev/#formula-agent')
const footer = card()
const minute = 60000
const hour = 60 * minute
const fresh = () => ({
  version: 1, seen: [], notices: [], health: {}, failures: 0, retryAt: 0,
  totals: { sent: 0, stocks: 0, unknown: 0, expired: 0, retries: 0 },
})

// Rebuild unsent stock batches from the CURRENT publication on every attempt.
// A withdrawn, expired or previous-session hit must not be replayed after an outage.
function batches(hits, seen) {
  const result = []
  const used = new Set(seen)
  let batch
  for (const hit of hits) {
    const key = keyOf(hit)
    if (used.has(key)) continue
    used.add(key)
    const body = '\n\n' + hit.body
    if (!batch || batch.kind !== hit.strategy || batch.keys.length >= 6
      || batch.text.length + body.length + card(hit.strategy).length > 3800) {
      batch = { kind: hit.strategy, text: hit.header, keys: [], expiresAt: hit.expiresAt }
      result.push(batch)
    }
    batch.keys.push(key)
    batch.text += body
    batch.expiresAt = Math.min(batch.expiresAt, hit.expiresAt)
  }
  for (const message of result) message.text += card(message.kind)
  return result
}

function enqueue(book, text, now, kind = 'health') {
  book.notices.push({ kind, text, keys: [], expiresAt: now + 24 * hour })
}

// An administrator can request one delivery check via a private empty marker.
// No free text or stock codes from a file can be passed through this path.
function deliveryCheck(book, root, at) {
  const marker = path.join(root, 'delivery/check-now')
  if (!fs.existsSync(marker)) return
  const stat = fs.lstatSync(marker)
  if (!stat.isFile() || stat.size || stat.mtimeMs === book.checkId || Math.abs(at - stat.mtimeMs) > minute) return
  book.checkId = stat.mtimeMs
  const time = new Date(at + 9 * hour).toISOString().slice(0, 19).replace('T', ' ')
  enqueue(book, 'BitMan 미니PC · 텔레그램 연결 점검\n' + time + ' KST\n'
    + '421종목 장중 감시 알림을 시작했습니다.\n8신호 · 리만가설 우량주의 신규 검출 근거와 감시 오류·복구 결과를 이 대화방에 보냅니다.\n'
    + '이번 메시지는 연결 확인용입니다.' + footer, at, 'check')
}

// Called on a fresh process if the last POST was interrupted before its result
// was durably recorded. Distinguish this from an explicit Telegram rejection.
function settle(book, result, now) {
  const { keys, kind } = book.inflight
  recordDelivery(book, result, now)
  delete book.inflight
  book.last = { at: now, kind, status: result.status, reason: result.reason, stocks: keys.length }
  if (result.status === 'retry') {
    book.totals.retries++
    book.failures++
    book.retryAt = now + Math.max(result.seconds, Math.min(300, 5 * 2 ** Math.min(6, book.failures - 1))) * 1000
    return
  }
  if (!keys.length) book.notices.shift()
  if (result.status === 'expired') {
    book.totals.expired++
    return
  }
  book.seen.push(...keys)
  book.retryAt = now + 1200
  book.failures = 0
  if (result.status === 'sent') {
    book.totals.sent++
    book.totals.stocks += keys.length
    book.lastSent = now
  } else {
    book.totals.unknown++
    if (kind !== 'transport' && now - (book.lastWarning ?? 0) >= 30 * minute) {
      book.lastWarning = now
      enqueue(book, 'BitMan 수식 감시 · 텔레그램 수신 확인 불가\n'
        + '직전 알림의 전송 응답이 유실되어 중복 발송을 보류했습니다. 운영 앱을 확인해 주세요.' + footer, now, 'transport')
    }
    book.retryAt = now + 30000
  }
}

async function tick(book, input, send, persist, now = Date.now) {
  const at = now()
  if (book.inflight) settle(book, { status: 'unknown', reason: 'INTERRUPTED' }, at)
  const day = dayOf(at)
  if (book.day !== day) {
    book.day = day
    book.seen = []
  }
  let hits = []
  let invalidResult = false
  try { hits = signals(input.state, at, () => { invalidResult = true }) }
  catch { invalidResult = true }
  const { next, messages } = health(book.health, { ...input, invalidResult }, at)
  observe(book, input, hits, next, invalidResult, at)
  book.health = next
  for (const text of messages) enqueue(book, text, at)
  while (book.notices[0]?.expiresAt <= at) {
    book.notices.shift()
    book.totals.expired++
  }
  if (!book.checkedAt || at - book.checkedAt >= minute) book.checkedAt = at
  let message = book.notices[0] ?? batches(hits, book.seen)[0]
  // A rejected pick may disappear before Telegram becomes available again.
  // Deliver a factual outage notice instead of silently abandoning the retry.
  if (!message && book.quality.transport && !book.quality.noticeAttempted
      && at >= book.retryAt && at - book.quality.transport >= 30000) {
    enqueue(book, 'BitMan 수식 감시 · 알림 전송 점검\n이전 알림을 전송하는 중 오류가 발생했습니다. '
      + '이 안내가 도착하면 텔레그램 연결이 재개된 것입니다. 미발송 내역은 관리자 시스템 관리에서 확인해 주세요.', at, 'transport')
    message = book.notices[0]
  }
  if (!message || at < book.retryAt) {
    persist(book)
    return 4000
  }
  const { kind, keys } = message
  persist(book)
  const result = await send(message.text, message.expiresAt, () => {
    book.inflight = { kind, keys }
    persist(book)
  })
  book.inflight ??= { kind, keys }
  settle(book, result, now())
  persist(book)
  return result.status === 'sent' ? 1250 : 4000
}

// Browser reports are untrusted. Never follow links, run code from them, or
// use them for stock details, Telegram destinations or recovery commands.
function readLimited(file, max, tail = false) {
  if (!fs.lstatSync(file).isFile()) throw new Error('NOT_FILE')
  const fd = fs.openSync(file, 'r')
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || (!tail && info.size > max)) throw new Error('INVALID_INPUT')
    const length = Math.min(info.size, max)
    const data = Buffer.alloc(length)
    const bytes = fs.readSync(fd, data, 0, length, info.size - length)
    return data.toString('utf8', 0, bytes)
  } finally { fs.closeSync(fd) }
}

function readInputs(root) {
  const json = (file, max) => {
    try { return JSON.parse(readLimited(path.join(root, file), max)) } catch { return null }
  }
  // health() persists the timestamp of the most recent accepted guard line.
  const events = []
  try {
    const log = readLimited(path.join(root, 'inbox/recovery.log'), 65536, true)
    for (const line of log.trim().split(/\r?\n/)) {
      const match = /^(\S+) ([A-Z_ ]+)$/.exec(line)
      if (match) events.push({ at: Date.parse(match[1]), action: match[2] })
    }
  } catch { /* The log is created only when recovery is needed. */ }
  return { state: json('inbox/state.json', 4 * 1024 * 1024), report: json('reports/latest.json', 262144), events }
}

function ledger(file) {
  let saved = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  const book = saved === null ? fresh() : JSON.parse(saved)
  if (book.version !== 1 || !Array.isArray(book.seen) || !Array.isArray(book.notices)) throw new Error('LEDGER')
  function persist(value) {
    const text = JSON.stringify(value)
    if (text === saved) return
    fs.writeFileSync(file + '.tmp', text, { flush: true })
    fs.renameSync(file + '.tmp', file)
    saved = text
  }
  return { book, persist }
}

function writeQuality(file, book) {
  // Independent of delivery. If a dashboard write fails, retain the last
  // successful report and retry on the next tick without replaying a POST.
  const text = JSON.stringify(summary(book))
  if (text === writeQuality.previous) return
  fs.writeFileSync(file + '.tmp', text)
  fs.renameSync(file + '.tmp', file)
  writeQuality.previous = text
}

async function main() {
  const root = path.dirname(__dirname)
  const delivery = path.join(root, 'delivery')
  const { book, persist } = ledger(path.join(delivery, 'ledger.json'))
  const client = telegram()
  // Windows Task Scheduler uses IgnoreNew and checks each minute and on boot.
  // A release change drains the previous worker after its current POST.
  while (fs.existsSync(path.join(root, 'inbox/enabled'))
    && fs.readFileSync(path.join(delivery, 'active.txt'), 'utf8').trim() === path.basename(__dirname)) {
    deliveryCheck(book, root, Date.now())
    const wait = await tick(book, readInputs(root), client.send, persist)
    try { writeQuality(path.join(delivery, 'quality.json'), book) }
    catch { /* The admin screen flags a missing or stale summary. */ }
    await pause(wait)
  }
}

if (require.main === module) main().catch(() => { process.exitCode = 3 })
module.exports = { tick, readInputs, ledger, fresh, batches, deliveryCheck }
