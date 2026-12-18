'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { telegram } = require('./telegram.cjs')

const settings = (id = '42', token = '12:local_mock') =>
  'TELEGRAM_BOT_TOKEN=' + token + '\nTELEGRAM_CHAT_ID=' + id + '\nTELEGRAM_CHANNEL_CHAT_ID=-99'
const chat = { type: 'private', id: 42 }
const response = (body, ok = true) => ({ ok, json: async () => body })
const success = result => response({ ok: true, result })
const accepted = { chat, message_id: 7 }
const rejection = (error_code, retry_after) =>
  response({ ok: false, error_code, parameters: { retry_after }, description: 'never copy me' }, false)
const unavailable = code => new Error('never copy me', { cause: { code } })
const until = () => Date.now() + 60000

// Neither the real .env nor fetch is reachable in any of these tests.
function fixture(replies, read = settings) {
  const calls = []
  const client = telegram(read, async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) })
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return reply
  })
  const methods = () => calls.map(call => call.url.split('/').at(-1))
  return { client, calls, methods }
}

test('probe and send use the private operator only, plain text, HTTPS and a bounded request', async () => {
  const { client, calls, methods } = fixture([success(chat), success(accepted)])
  assert.deepEqual(await client.probe(), { status: 'private' })
  const text = '테스트E&A <신호> · 55%'
  assert.deepEqual(await client.send(text, until()), { status: 'sent' })
  assert.deepEqual(methods(), ['getChat', 'sendMessage'])
  for (const { url, options } of calls) {
    assert.match(url, /^https:\/\/api\.telegram\.org\/bot12:local_mock\/(getChat|sendMessage)$/)
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
  }
  assert.deepEqual(calls[0].body, { chat_id: '42' })
  assert.deepEqual(calls[1].body, { chat_id: '42', text, link_preview_options: { is_disabled: true } })
})

test('channel-only, nonnumeric, missing and unreadable configuration cannot send', async () => {
  for (const read of [() => settings(''), () => settings('-99'), () => settings('@group'),
    () => settings('42', 'invalid/token'), () => { throw unavailable('ENOENT') }]) {
    const { client, calls } = fixture([], read)
    assert.deepEqual(await client.send('x', until()), { status: 'retry', reason: 'CONFIG', seconds: 60 })
    assert.equal(calls.length, 0)
  }
})

test('wrong private ID, groups, channels and failed preflight do not reach sendMessage', async () => {
  for (const result of [{ ...chat, id: 43 }, { ...chat, type: 'channel' }, { ...chat, type: 'group' }, null]) {
    const { client, methods } = fixture([success(result)])
    assert.deepEqual(await client.send('x', until()), { status: 'retry', reason: 'NOT_PRIVATE', seconds: 300 })
    assert.deepEqual(methods(), ['getChat'])
  }
  const { client, methods } = fixture([unavailable('ETIMEDOUT')])
  assert.deepEqual(await client.send('x', until()), { status: 'retry', reason: 'PREFLIGHT', seconds: 0 })
  assert.deepEqual(methods(), ['getChat'])
})

test('configuration changes require fresh private chat verification, and expiry prevents posting', async () => {
  let env = settings()
  const { client, methods } = fixture([success(chat), success(chat), success(chat)], () => env)
  await client.probe()
  assert.deepEqual(await client.send('x', Date.now() - 1), { status: 'expired' })
  env = settings('42', '13:other_mock')
  assert.deepEqual(await client.probe(), { status: 'private' })
  env = settings('43', '13:other_mock')
  assert.equal((await client.send('x', until())).reason, 'NOT_PRIVATE')
  assert.deepEqual(methods(), ['getChat', 'getChat', 'getChat'])
})

test('explicit rejection keeps retry delay, sanitizes errors and invalidates cached verification', async () => {
  for (const [reply, reason, seconds] of [
    [rejection(429, 74), 'RATE_LIMIT', 74], [rejection(429, -1), 'RATE_LIMIT', 60],
    [rejection(403), 'ACCESS', 300], [rejection(500), 'REJECTED', 0],
  ]) {
    const { client, methods } = fixture([success(chat), reply, success(chat), success(accepted)])
    assert.deepEqual(await client.send('x', until()), { status: 'retry', reason, seconds })
    assert.deepEqual(await client.send('x', until()), { status: 'sent' })
    assert.deepEqual(methods(), ['getChat', 'sendMessage', 'getChat', 'sendMessage'])
  }
})

test('only definite connection failures are retryable after preflight', async () => {
  for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']) {
    const { client } = fixture([success(chat), unavailable(code)])
    assert.deepEqual(await client.send('x', until()), { status: 'retry', reason: 'CONNECT', seconds: 0 })
  }
})

test('ambiguous POST, wrong recipient and malformed acknowledgements are never marked sent or retried', async () => {
  for (const reply of [
    unavailable('ECONNRESET'), unavailable('ETIMEDOUT'), { json: () => { throw unavailable('PARSE') } },
    response({ ok: true, result: accepted }, false), response({ ok: 'true', result: accepted }),
    success({ chat }), success({ chat, message_id: 0 }), success({ chat, message_id: '7' }),
    success({ ...accepted, chat: { ...chat, id: 43 } }), success({ ...accepted, chat: { ...chat, type: 'channel' } }),
  ]) {
    const { client, methods } = fixture([success(chat), reply])
    assert.deepEqual(await client.send('x', until()), { status: 'unknown', reason: 'ACK_UNKNOWN' })
    assert.deepEqual(methods(), ['getChat', 'sendMessage'])
  }
})
