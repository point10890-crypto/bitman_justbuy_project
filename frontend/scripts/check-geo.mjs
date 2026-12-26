import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const canonical = 'https://bitman-justbuy.pages.dev'
const hub = '/guides/'
const guides = ['stock-screening', 'screening-modes', 'stock-evidence', 'strategy-history', 'performance', 'subscription']
  .map(slug => hub + slug)
const pages = ['/', '/landing', hub, ...guides, '/install']
const appShellPaths = ['/login', '/admin', '/my', '/subscribe', '/register', '/supply', '/history/closing-bet', '/research/events', '/performance']
const noindex = /\b(?:noindex|none)\b/i
const crawlers = ['*', 'oai-searchbot', 'googlebot', 'bingbot', 'yeti', 'perplexitybot']

assert(process.argv[2], 'Usage: node scripts/check-geo.mjs <base-url>')
const base = new URL(process.argv[2])
assert(/^https?:$/.test(base.protocol) && base.href === base.origin + '/', 'Use a plain HTTP(S) origin')

async function get(path) {
  const url = new URL(path, base)
  assert.equal(url.origin, base.origin, 'Only check the supplied site')
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) })
  assert.equal(response.status, 200, `${path} returned HTTP ${response.status}`)
  // Cloudflare preview deployments intentionally send noindex.
  if (base.origin === canonical && pages.includes(path)) {
    assert(!noindex.test(response.headers.get('x-robots-tag')), `${path} blocked by X-Robots-Tag`)
  }
  return response
}

const getText = async path => (await get(path)).text()

// A named crawler group replaces the wildcard group. Repeated matching groups
// combine their rules; the longest matching path wins, with Allow winning ties.
function checkRobots(text, paths) {
  const groups = new Map()
  let agents = []
  let hasRules = false
  for (const line of text.split(/\r?\n/)) {
    const directive = line.split('#')[0].trim().match(/^([\w-]+)\s*:\s*(.*)$/)
    if (!directive) continue
    const key = directive[1].toLowerCase()
    const value = directive[2].trim()
    if (key === 'user-agent') {
      if (hasRules) agents = []
      hasRules = false
      const name = value.toLowerCase()
      if (!groups.has(name)) groups.set(name, [])
      agents.push(name)
    } else if (key === 'allow' || key === 'disallow') {
      hasRules = true
      if (!value) continue
      const pattern = value.replace(/\$$/, '').split('*').map(s => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('.*')
      const match = new RegExp('^' + pattern + (value.endsWith('$') ? '$' : ''))
      for (const agent of agents) groups.get(agent).push({ match, length: value.length, allow: key === 'allow' })
    }
  }
  assert(groups.has('*'), 'Missing default robots group')
  for (const agent of crawlers) {
    const rules = groups.get(agent) ?? groups.get('*')
    for (const path of paths) {
      const [winner] = rules.filter(rule => rule.match.test(path))
        .sort((a, b) => b.length - a.length || Number(b.allow) - Number(a.allow))
      assert(!winner || winner.allow, `robots.txt blocks ${agent} on ${path}`)
    }
  }
}

const xml = new JSDOM(await getText('/sitemap.xml'), { contentType: 'application/xml' }).window.document
const urls = pages.map(path => canonical + path)
const entries = [...xml.querySelectorAll('urlset > url')].map(entry => [
  entry.querySelector('loc')?.textContent.trim(), entry.querySelector('lastmod')?.textContent.trim(),
])
assert.deepEqual(entries.map(([url]) => url).sort(), [...urls].sort(), 'Unexpected sitemap URLs')
const lastmod = new Map(entries)
const robots = await getText('/robots.txt')
assert(robots.split(/\r?\n/).some(line => /^sitemap:\s*(\S+)/i.exec(line.trim())?.[1] === canonical + '/sitemap.xml'),
  'Missing Sitemap directive')
const links = (await getText('/llms.txt')).match(/https:\/\/[^\s)<>]+/g) ?? []
for (const url of urls) assert(links.includes(url), `Missing ${url} in llms.txt`)

function dateOnly(date, label) {
  const day = date?.slice(0, 10)
  assert(/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(date))
    && new Date(day).toISOString().startsWith(day), label + ' missing or invalid date')
  return day
}

function checkSchema(doc, path) {
  const nodes = [...doc.querySelectorAll('script[type="application/ld+json"]')].flatMap(script =>
    [JSON.parse(script.textContent)].flat().flatMap(node => {
      assert(node?.['@context'] && (node['@type'] || node['@graph']?.length), `${path} invalid JSON-LD`)
      return node['@graph'] ?? node
    }))
  const url = canonical + path
  const type = { '/': 'WebSite', '/landing': 'WebApplication', '/install': 'WebPage', [hub]: 'CollectionPage' }[path] ?? 'Article'
  const primary = nodes.find(node => node['@type'] === type)
  assert.equal(primary?.url, url, `${path} missing or mismatched ${type} URL`)
  if (path === '/') {
    assert(typeof primary.name === 'string' && primary.name.trim(), 'Missing WebSite name')
    assert([primary.alternateName].flat().some(name => typeof name === 'string' && name.trim()), 'Missing WebSite alternateName')
  }
  if (!path.startsWith(hub)) return

  const updated = dateOnly(lastmod.get(url), `${path} sitemap lastmod`)
  if (type === 'Article' || primary.dateModified) {
    assert.equal(dateOnly(primary.dateModified, `${path} dateModified`), updated, `${path} lastmod mismatch`)
  }
  if (type === 'Article') {
    assert([primary.author].flat().some(author => author?.name?.trim()), `${path} missing author`)
    assert(dateOnly(primary.datePublished, `${path} datePublished`) <= updated, `${path} publication after update`)
  }

  const crumbs = nodes.find(node => node['@type'] === 'BreadcrumbList')?.itemListElement
  assert(Array.isArray(crumbs) && crumbs.length >= 2, `${path} missing breadcrumbs`)
  crumbs.forEach(({ position, name, item }, i) => {
    assert(position === i + 1 && name?.trim(), `${path} invalid breadcrumb`)
    const href = typeof item === 'string' ? item : item?.['@id']
    if (position < crumbs.length) assert(urls.includes(href), `${path} unknown breadcrumb URL ${href}`)
    else if (item != null) assert.equal(href, url, `${path} final breadcrumb URL`)
  })
}

const titles = new Set()
const descriptions = new Set()
const images = new Set()
const documents = new Map()
for (const path of [...pages, ...appShellPaths]) {
  const html = await getText(path)
  const doc = new JSDOM(html, { url: canonical + path }).window.document
  const meta = selector => doc.head.querySelector(selector)?.content?.trim()
  const canonicals = doc.head.querySelectorAll('link[rel="canonical"]')
  const blocked = [...doc.head.querySelectorAll('meta[name]')].filter(tag => noindex.test(tag.content))
    .map(tag => tag.name.toLowerCase())
  if (appShellPaths.includes(path)) {
    assert(blocked.includes('robots') && !canonicals.length, `${path} needs noindex and no canonical`)
    continue
  }

  documents.set(path, doc)
  if (path === '/' || path === '/landing') {
    for (const name of ['google-site-verification', 'naver-site-verification']) {
      const tags = doc.head.querySelectorAll(`meta[name="${name}"]`)
      assert.equal(tags.length, 1, `${path} needs exactly one ${name} tag`)
      assert(Boolean(tags[0].content.trim()), `${path} empty ${name} tag`)
    }
  }
  assert(!blocked.some(name => name === 'robots' || crawlers.includes(name)), `${path} has a robots noindex tag`)
  assert.equal(canonicals.length, 1, `${path} needs one canonical`)
  assert.equal(canonicals[0].getAttribute('href'), canonical + path, `${path} canonical`)
  const title = doc.title.trim()
  const description = meta('meta[name="description"]')
  assert(title && !titles.has(title), `${path} needs a unique title`)
  assert(description && !descriptions.has(description), `${path} needs a unique description`)
  titles.add(title)
  descriptions.add(description)
  const headings = doc.querySelectorAll('h1')
  assert(headings.length === 1 && headings[0].textContent.trim(), `${path} needs one h1`)
  const copy = [...doc.querySelectorAll('p, li, dd, article > a')].map(el => el.textContent.trim()).join('')
  assert(copy.length >= 80, `${path} missing static body copy`)
  assert(meta('meta[property="og:title"]'), `${path} missing og:title`)
  assert.equal(meta('meta[property="og:url"]'), canonical + path, `${path} og:url`)
  const image = meta('meta[property="og:image"]')
  assert(image?.startsWith(canonical + '/'), `${path} missing absolute local og:image`)
  images.add(image.slice(canonical.length))
  if (path.startsWith(hub)) {
    assert(doc.querySelector('button#copy-link') && doc.querySelector('script[src="/guide.js"]'), `${path} sharing unavailable`)
  }
  checkSchema(doc, path)
}

checkRobots(robots, [...pages, ...images, '/guide.js', '/guide.css', '/sitemap.xml', '/llms.txt'])
for (const path of images) {
  const response = await get(path)
  assert(/^image\//i.test(response.headers.get('content-type')), `${path} did not return an image`)
  assert((await response.arrayBuffer()).byteLength > 0, `${path} empty image`)
}

// Only static public links have corresponding HTML targets. Member routes and
// the Android intent set by install.js are not public HTML destinations.
for (const [path, doc] of documents) {
  const linked = new Set()
  for (const link of doc.querySelectorAll('a[href]')) {
    const target = new URL(link.href)
    if (target.origin !== canonical) continue
    const { pathname, hash } = target
    if (/^\/guides(?:\/|$)/.test(pathname)) assert(documents.has(pathname), `${path} unknown guide ${pathname}`)
    if (!documents.has(pathname)) continue
    linked.add(pathname)
    if (hash) assert(documents.get(pathname).getElementById(decodeURIComponent(hash.slice(1))), `${path} broken link to ${target.href}`)
  }
  const expected = path === '/' ? ['/landing', hub]
    : path === '/landing' ? [hub, ...guides] : path === hub ? guides : guides.includes(path) ? [hub] : []
  for (const url of expected) assert(linked.has(url), `${path} missing link to ${url}`)
}
console.log(`GEO smoke passed on ${base.origin} (${pages.length} public, ${appShellPaths.length} noindex)`)
