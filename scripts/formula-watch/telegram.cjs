'use strict'

const fs = require('node:fs')
const { parseEnv } = require('node:util')
const config = 'C:/bitman_justbuy/backend/.env'
const retry = (reason, seconds = 0) => ({ status: 'retry', reason, seconds })
const unknown = { status: 'unknown', reason: 'ACK_UNKNOWN' }

// Only this application's operator. No channel fallback, member lookup or forwarding.
function telegram(read = () => fs.readFileSync(config, 'utf8'), request = fetch) {
  let verified
  async function call(token, method, body) {
    return request('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
  }
  const privateChat = (chat, id) => chat?.type === 'private' && String(chat.id) === id
  function rejected(data) {
    const code = data?.error_code
    const seconds = data?.parameters?.retry_after
    if (code === 429) return retry('RATE_LIMIT', Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60)
    if (code === 401 || code === 403 || code === 404) return retry('ACCESS', 300)
    return retry('REJECTED')
  }
  async function target() {
    let token, id
    try {
      const env = parseEnv(read())
      token = env.TELEGRAM_BOT_TOKEN
      id = env.TELEGRAM_CHAT_ID
    } catch { return retry('CONFIG', 60) }
    if (!/^\d+:[a-zA-Z0-9_-]+$/.test(token) || !/^[1-9]\d+$/.test(id)) return retry('CONFIG', 60)
    if (verified?.token === token && verified.id === id) return verified
    try {
      const response = await call(token, 'getChat', { chat_id: id })
      const data = await response.json()
      if (!response.ok || data?.ok !== true) return rejected(data)
      if (!privateChat(data.result, id)) return retry('NOT_PRIVATE', 300)
      verified = { id, token }
      return verified
    } catch { return retry('PREFLIGHT') }
  }
  return {
    async probe() {
      const result = await target()
      return result.token ? { status: 'private' } : result
    },
    async send(text, expiresAt, beforePost = () => {}) {
      const dest = await target()
      if (!dest.token) return dest
      if (Date.now() >= expiresAt) return { status: 'expired' }
      beforePost()
      try {
        const response = await call(dest.token, 'sendMessage', {
          chat_id: dest.id, text, link_preview_options: { is_disabled: true },
        })
        const data = await response.json()
        if (data?.ok === false) {
          verified = undefined
          return rejected(data)
        }
        const result = data?.result
        if (response.ok && data?.ok === true && privateChat(result?.chat, dest.id)
          && Number.isSafeInteger(result.message_id) && result.message_id > 0) return { status: 'sent' }
        return unknown
      } catch (error) {
        // Never log the Telegram URL, response, dotenv contents or exception.
        const code = error?.cause?.code
        if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH',
          'EHOSTUNREACH'].includes(code)) return retry('CONNECT')
        // A lost acknowledgement after POST cannot safely be replayed.
        return unknown
      }
    },
  }
}

module.exports = { telegram }
