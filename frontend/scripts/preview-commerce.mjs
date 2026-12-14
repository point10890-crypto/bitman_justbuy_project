// Disposable rehearsal with no production API or published assets. Use fictitious data only.
import { build, preview } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const plans = [
  { id: 'MONTHLY', label: '1개월', months: 1, price: 30000 },
  { id: 'SIX_MONTHS', label: '6개월', months: 6, price: 150000 },
]
const now = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, -1)
const base = {
  createdAt: now(), subscriptionRequestedAt: null, subscriptionApprovedAt: null, subscriptionEndDate: null,
  subscriptionPlan: null, requestedSubscriptionPlan: null, depositorName: null, telegramLinked: false,
}
const member = { ...base, id: 'member', role: 'USER', subscription: 'FREE', name: '가상회원', email: 'member@example.invalid' }
const admin = { ...base, id: 'admin', role: 'ADMIN', subscription: 'PRO', name: '가상관리자', email: 'admin@example.invalid' }
const history = []
const ledger = new Map()

function record(eventType, plan) {
  const recordedAt = now()
  const month = recordedAt.slice(0, 7)
  const row = ledger.get(month) ?? {
    month, applications: 0, firstCount: 0, renewalCount: 0, firstKrw: 0, renewalKrw: 0, rejected: 0, unconfirmed: 0,
  }
  const renewal = !!member.subscriptionApprovedAt
  if (eventType === 'APPLIED') row.applications++
  if (eventType === 'REJECTED') row.rejected++
  if (eventType === 'CONFIRMED') {
    const prefix = renewal ? 'renewal' : 'first'
    row[prefix + 'Count']++
    row[prefix + 'Krw'] += plan.price
  }
  ledger.set(month, row)
  history.unshift({
    id: history.length + 1, eventType, planId: plan.id, renewal, recordedAt,
    amountKrw: eventType === 'CONFIRMED' ? plan.price : null, accessUntil: member.subscriptionEndDate,
  })
}

function extend(end, months) {
  const day = now().slice(0, 10)
  const date = new Date((end && end > day ? end : day) + 'T00:00:00Z')
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0))
  last.setUTCDate(Math.min(date.getUTCDate(), last.getUTCDate()))
  return last.toISOString().slice(0, 10)
}

// The login client sends email first. Inspect only this first field, never a password.
async function loginAccount(req) {
  let first = ''
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const comma = chunk.indexOf(44)
    first += chunk.subarray(0, comma < 0 ? chunk.length : comma).toString()
    if (first.length > 128 || comma !== -1) break
  }
  req.resume()
  const prefix = first.replaceAll(' ', '').toLowerCase()
  return [member, admin].find(user => prefix === '{"email":"' + user.email + '"')
}

async function payload(req) {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    body += chunk
    if (body.length > 4096) throw new Error()
  }
  return JSON.parse(body)
}

function conditions(user) {
  const asOf = now()
  const sections = {}
  for (const [key, slug, title, mode] of [
    ['shortTerm', 'short-term', '단타', 'BREAKOUT'], ['swing', 'swing', '스윙', 'REVERSAL_EDGE'],
    ['leaders', 'leaders', '주도주', 'FLOW_LEADER'], ['themes', 'themes', '테마주', 'CATALYST_BURST'],
    ['closingBet', 'closing-bet', '종가매매', 'JONGGA_V2'], ['alerts', 'alerts', '종목 알림이', 'ALERTS'],
  ]) {
    sections[key] = { key, slug, title, mode, endpoint: '/api/conditions/' + slug, asOf, signals: [], sourceStatus: 'REALTIME_EMPTY' }
  }
  const active = user.subscription === 'PRO' || user.subscriptionEndDate >= asOf.slice(0, 10)
  return {
    sections, asOf, preview: !active, tier: active ? 'ACTIVE' : user.subscription === 'PENDING' ? 'PENDING' : 'NONE',
    trackRecord: { totalSignals: 0, avgMaxReturnPct: '-', winRate5d: '-' }, notice: '로컬 테스트 · 시장 데이터 없음',
  }
}

async function api(req, res, path) {
  const route = req.method + ' ' + path
  function send(data, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(data))
  }
  const missing = () => send({ message: '로컬 테스트에 없는 API입니다.' }, 404)
  const session = user => send({ user, token: 'fixture-' + user.id })

  if (route === 'POST /api/auth/register') {
    req.resume()
    return session(member)
  }
  if (route === 'POST /api/auth/login') {
    const account = await loginAccount(req)
    return account ? session(account) : send({ message: '테스트 전용 이메일을 입력하세요.' }, 401)
  }
  if (route === 'GET /api/subscription/plans') return send(plans)
  if (route.startsWith('GET /api/market/chart/')) return send({ chart: { result: [], error: null } })

  const user = [member, admin].find(account => req.headers.authorization === 'Bearer fixture-' + account.id)
  if (route === 'GET /api/auth/me') return user ? send(user) : send({ message: '로그인 필요' }, 401)
  if (!user) return missing()
  if (route === 'GET /api/subscription/history') return send(user === member ? history.slice(0, 20) : [])
  if (route === 'POST /api/subscription/apply' && user === member) {
    const { plan: id } = await payload(req)
    const plan = plans.find(item => item.id === id)
    if (!plan || member.subscription === 'PENDING') return send({ message: '신청 정보를 확인하세요.' }, 409)
    Object.assign(member, {
      subscription: 'PENDING', subscriptionRequestedAt: now(), requestedSubscriptionPlan: plan.id, depositorName: '가상회원',
    })
    record('APPLIED', plan)
    return send(member)
  }
  if (route === 'GET /api/main' || route === 'GET /api/main/conditions') return send(conditions(user))
  if (route.startsWith('GET /api/conditions/')) {
    const sections = Object.values(conditions(user).sections)
    if (path === '/api/conditions/capture-times' || sections.some(item => path === item.endpoint + '/capture-times')) {
      return send({ asOf: now(), endpoint: path, sourceStatus: 'REALTIME_EMPTY', captures: [], totalCount: 0 })
    }
    const section = sections.find(item => item.endpoint === path)
    return section ? send(section) : missing()
  }
  if (user !== admin) return missing()
  if (route === 'GET /api/admin/subscriptions/member/history') return send(history.slice(0, 20))
  if (route === 'GET /api/admin/users') return send([member, admin])
  if (route === 'GET /api/admin/system/status') return send({
    timestamp: now(), status: 'LOCAL_PREVIEW', engines: [], cache: [], conditionRuns: [], recentAnalyses: [],
    dataSources: [], schedulerEnabled: false, totalAgents: 0, availableAgents: 0, kisAvailable: false,
  })
  if (route === 'GET /api/admin/subscriptions/pending') return send(member.subscription === 'PENDING' ? [member] : [])
  if (route === 'GET /api/admin/subscriptions/ledger') return send([...ledger.values()].reverse())
  const approve = route === 'POST /api/admin/subscriptions/member/approve'
  if (approve || route === 'POST /api/admin/subscriptions/member/reject') {
    const decision = await payload(req)
    const plan = plans.find(item => item.id === member.requestedSubscriptionPlan)
    if (member.subscription !== 'PENDING' || !plan || decision.requestedAt !== member.subscriptionRequestedAt
      || decision.plan !== plan.id || (approve && decision.confirmedKrw !== plan.price)) {
      return send({ message: '입금액 또는 신청 내역을 다시 확인하세요.' }, 409)
    }
    if (approve) {
      member.subscriptionEndDate = extend(member.subscriptionEndDate, plan.months)
      record('CONFIRMED', plan)
      member.subscriptionApprovedAt = now()
      member.subscriptionPlan = plan.id
    } else {
      record('REJECTED', plan)
      member.depositorName = null
    }
    member.subscription = member.subscriptionEndDate >= now().slice(0, 10) ? 'PRO' : 'FREE'
    member.subscriptionRequestedAt = null
    member.requestedSubscriptionPlan = null
    return send(member)
  }
  return missing()
}

const sandbox = {
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false, envFile: false,
  build: { outDir: 'node_modules/.vite/bitman-commerce-preview', emptyOutDir: false },
}
let mockedBank = false
await build({
  ...sandbox,
  define: { 'import.meta.env.VITE_API_BASE_URL': '""' },
  plugins: [react(), tailwind(), {
    name: 'fixture-only-payment-details', enforce: 'pre',
    transform(_code, id) {
      if (id.endsWith('/src/lib/subscriptionPayment.ts')) {
        mockedBank = true
        return "export const SUBSCRIPTION_BANK_ACCOUNT = { bankName: '테스트', accountNumber: '송금 불가', accountHolder: '가상회원' }"
      }
      if (id.endsWith('/src/main.tsx')) {
        return _code.replace("if ('serviceWorker' in navigator)", 'if (false)') +
          `
          document.addEventListener('click', event => {
            const link = event.target.closest?.('a')
            if (link && link.origin !== location.origin) { event.preventDefault(); event.stopPropagation() }
          }, true)`
      }
    },
    transformIndexHtml(html) {
      return html.replace('<body>', '<body><div style="text-align:center;padding:8px;background:#FFE587;color:#181300;font:bold 14px system-ui">연습용 · 가상 정보만 사용 · 송금 금지</div>')
    },
  }],
})
if (!mockedBank) throw new Error('Test payment details were not substituted.')
execFileSync(process.execPath, ['scripts/build-public.mjs', '--rehearsal'], { cwd: sandbox.root })
const server = await preview({
  ...sandbox,
  preview: {
    host: '127.0.0.1', port: 4187, strictPort: true, cors: false, open: false,
    headers: {
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'",
      'Cache-Control': 'no-store',
    },
  },
  plugins: [{
    name: 'local-commerce-preview',
    configurePreviewServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.headers.host !== '127.0.0.1:4187') {
          res.writeHead(403).end()
          return
        }
        const path = new URL(req.url, 'http://127.0.0.1:4187').pathname
        if (path !== '/api' && !path.startsWith('/api/')) return next()
        api(req, res, path).catch(() => {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end('{"message":"Invalid fixture request"}')
        })
      })
    },
  }],
})
server.printUrls()
