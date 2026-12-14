import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const canonical = 'https://bitman-justbuy.pages.dev'
const guides = ['/guides/stock-screening', '/guides/screening-modes', '/guides/stock-evidence']
const pages = ['/landing', ...guides, '/install']
const appShellPaths = ['/', '/login', '/admin', '/my', '/subscribe', '/register', '/supply', '/history/closing-bet', '/research/events', '/performance']
const noindex = /\b(?:noindex|none)\b/i

assert(process.argv[2], 'Usage: node scripts/check-geo.mjs <base-url>')
const base = new URL(process.argv[2])
assert(/^https?:$/.test(base.protocol) && base.href === base.origin + '/', 'Use a plain HTTP(S) origin')

async function get(path) {
  const response = await fetch(new URL(path, base), { redirect: 'manual', signal: AbortSignal.timeout(15000) })
  assert.equal(response.status, 200, `${path} returned HTTP ${response.status}`)
  if (base.origin === canonical && pages.includes(path)) {
    assert(!noindex.test(response.headers.get('x-robots-tag')), `${path} blocked by X-Robots-Tag`)
  }
  return response.text()
}

const xml = new JSDOM(await get('/sitemap.xml'), { contentType: 'application/xml' }).window.document
const urls = pages.map(path => canonical + path)
assert.deepEqual([...xml.querySelectorAll('urlset > url > loc')].map(el => el.textContent.trim()).sort(),
  [...urls].sort(), 'Unexpected sitemap URLs')
const robots = await get('/robots.txt')
assert(robots.split(/\r?\n/).some(line => /^sitemap:\s*(\S+)/i.exec(line.trim())?.[1] === canonical + '/sitemap.xml'),
  'Missing Sitemap directive')
const links = (await get('/llms.txt')).match(/https:\/\/[^\s)<>]+/g) ?? []
for (const url of urls) assert(links.includes(url), `Missing ${url} in llms.txt`)

const titles = new Set()
const descriptions = new Set()
for (const path of [...pages, ...appShellPaths]) {
  const html = await get(path)
  const doc = new JSDOM(html, { url: canonical + path }).window.document
  const meta = selector => doc.head.querySelector(selector)?.content?.trim()
  const canonicals = doc.head.querySelectorAll('link[rel="canonical"]')
  const blocked = [...doc.head.querySelectorAll('meta[name="robots"]')].some(tag => noindex.test(tag.content))
  if (appShellPaths.includes(path)) {
    assert(blocked && !canonicals.length, `${path} needs noindex and no canonical`)
    continue
  }

  assert(!blocked, `${path} has a robots noindex tag`)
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
  const copy = [...doc.querySelectorAll('p, li, dd')].map(el => el.textContent.trim()).join('')
  assert(copy.length >= 80, `${path} missing static body copy`)
  assert(meta('meta[property="og:title"]'), `${path} missing og:title`)
  assert.equal(meta('meta[property="og:url"]'), canonical + path, `${path} og:url`)
  assert(/^https:\/\//.test(meta('meta[property="og:image"]')), `${path} missing absolute og:image`)
  if (guides.includes(path)) {
    assert(doc.querySelector('#copy-link') && doc.querySelector('script[src="/guide.js"]'), path + ' sharing unavailable')
  }
  const schemas = doc.querySelectorAll('script[type="application/ld+json"]')
  assert(schemas.length, `${path} missing JSON-LD`)
  for (const script of schemas) {
    const nodes = [JSON.parse(script.textContent)].flat()
    assert(nodes.length && nodes.every(node => node?.['@context'] && (node['@type'] || node['@graph']?.length)), `${path} invalid JSON-LD`)
  }
  if (path === '/landing') {
    const hrefs = [...doc.querySelectorAll('a[href]')].map(el => el.href)
    for (const guide of guides) assert(hrefs.includes(canonical + guide), `Missing link to ${guide}`)
  }
}
console.log(`GEO smoke passed on ${base.origin} (${pages.length} public, ${appShellPaths.length} noindex)`)
