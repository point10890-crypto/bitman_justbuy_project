// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { Link, MemoryRouter } from 'react-router-dom'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { publicFiles } from '../discovery/render'
import { renderToStaticMarkup } from 'react-dom/server'
import { PageHead, RouteHead } from '../discovery/PageHead'
import { brand, guides, landing, origin, publicPages, questions } from '../discovery/site'
import { SUBSCRIPTION_PLANS } from '../lib/subscriptionPlans'

const files = publicFiles(readFileSync('index.html', 'utf8'), readFileSync('public/install.html', 'utf8'))
const parse = (file: string) => new DOMParser().parseFromString(files.get(file)!, 'text/html')
const appPaths = ['/login', '/admin', '/my', '/subscribe', '/register', '/supply', '/history/closing-bet', '/research/events', '/performance']
const htmlFile = (path: string) => path.slice(1) + (path.endsWith('/') ? 'index.html' : '.html')
const hasNoindex = (doc: Document) => [...doc.head.querySelectorAll<HTMLMetaElement>('meta[name="robots"]')]
  .some(tag => /\b(?:noindex|none)\b/i.test(tag.content))

afterEach(cleanup)

describe('public search documents', () => {
  it('publishes the official home with its own website identity and public entry points', () => {
    const home = parse('index.html')
    const website = [...home.querySelectorAll('script[type="application/ld+json"]')]
      .flatMap(script => [JSON.parse(script.textContent!)].flat().flatMap(node => node['@graph'] ?? node))
      .find(node => node['@type'] === 'WebSite')
    expect(website?.url).toBe(origin + '/')
    expect(website.name).toBe(brand)
    expect([website.alternateName].flat().some(name => typeof name === 'string' && name.trim())).toBe(true)
    expect(home.title).not.toBe(landing.title)
    for (const path of ['/landing', '/guides/']) expect(home.querySelector('a[href="' + path + '"]')).not.toBeNull()
  })

  it.each(['/', '/landing'])('keeps one nonempty search verification tag per provider on %s', path => {
    const doc = parse(htmlFile(path))
    for (const name of ['google-site-verification', 'naver-site-verification']) {
      const tags = doc.head.querySelectorAll<HTMLMetaElement>('meta[name="' + name + '"]')
      // Assert counts and presence only so failures never print the verification content.
      expect(tags.length, name).toBe(1)
      expect(Boolean(tags[0].content.trim()), name).toBe(true)
    }
  })

  it.each(appPaths)('keeps %s on its own non-indexable app shell', path => {
    const file = htmlFile(path)
    expect(files.has(file)).toBe(true)
    const doc = parse(file)
    expect(hasNoindex(doc)).toBe(true)
    expect(doc.head.querySelector('link[rel="canonical"]')).toBeNull()
  })

  it('renders answers and plan prices from the same data as the landing page, without a browser', () => {
    const doc = parse('landing.html')
    const schema = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!)
    expect(schema['@type']).toBe('WebApplication')
    expect(schema.offers.map((offer: { price: number }) => offer.price)).toEqual(SUBSCRIPTION_PLANS.map(plan => plan.price))
    for (const { answer } of questions) expect(doc.body.textContent).toContain(answer)
    expect(doc.querySelector('meta[name="robots"]')).toBeNull()
    expect(doc.querySelector('a[href="/register"]')).not.toBeNull()
    for (const guide of Object.values(guides)) {
      expect(doc.querySelector('a[href="' + guide.path + '"]')).not.toBeNull()
    }
  })

  it('publishes the six screens and links pullback instructions to the completed-day criteria', () => {
    const expected = ['단타', '스윙', '눌림목 반등', '주도주', '테마주', '종가매매']
    const intro = parse('landing.html')
    const modes = parse('guides/screening-modes.html')
    expect([...intro.querySelectorAll('#features h3')].map(el => el.textContent)).toEqual(expected)
    expect([...modes.querySelectorAll('tbody th')].map(el => el.textContent)).toEqual(expected)
    expect(files.get('llms.txt')).toContain('눌림목 반등')
    expect(intro.querySelector('#features')?.textContent).toContain('1% 이상 오르고 양봉')
    expect(modes.querySelector('meta[name="description"]')?.getAttribute('content')).toContain('양봉 조건')
    const criteria = modes.getElementById('pullback')?.textContent
    for (const rule of ['전 거래일까지의 수정 일봉', '2~20거래일', '8% 이상', '3~10%', '1% 이상',
      '반등일 종가가 시가보다 높은 양봉', '도지', '갭 상승 후 음봉',
      '20거래일 평균 거래대금이 50억 원 이상', '기준일 거래대금이 큰 순서로 최대 3개']) {
      expect(criteria).toContain(rule)
    }
    for (const guide of [guides.search, guides.evidence]) {
      const article = parse(guide.path.slice(1) + '.html')
      expect(article.querySelector('article a[href="' + guides.modes.path + '#pullback"]')).not.toBeNull()
    }
  })

  it('keeps editorial text inside the JSON-LD block when it contains markup', () => {
    const description = '문장 안의 </script> 태그'
    const head = renderToStaticMarkup(<PageHead page={{ ...landing, description }} />)
    const doc = new DOMParser().parseFromString(head, 'text/html')
    expect(JSON.parse(doc.querySelector('script')!.textContent!).description).toBe(description)
  })

  it('limits discovery to the public list and never sends the member app bundle to guide readers', () => {
    const sitemap = new DOMParser().parseFromString(files.get('sitemap.xml')!, 'application/xml')
    const urls = [...sitemap.querySelectorAll('loc')].map(el => el.textContent)
    expect(urls).toHaveLength(10)
    expect(urls).toContain(origin + '/')
    expect(urls).toEqual(publicPages.map(page => origin + page.path))
    const links = files.get('llms.txt')?.match(/https:\/\/[^\s)<>]+/g)
    for (const page of publicPages) {
      const doc = parse(htmlFile(page.path))
      expect(hasNoindex(doc), page.path).toBe(false)
      const canonicals = doc.head.querySelectorAll('link[rel="canonical"]')
      expect(canonicals.length).toBe(1)
      expect(canonicals[0].getAttribute('href')).toBe(origin + page.path)
      expect(doc.querySelectorAll('h1')).toHaveLength(1)
      expect(doc.querySelector('h1')?.textContent).toMatch(/\S/)
      expect(doc.title).toBe(page.title)
      expect(links).toContain(origin + page.path)
      if (page.path.startsWith('/guides/')) {
        expect(doc.querySelector('script[type="module"]')).toBeNull()
        if (page.path !== '/guides/') expect(doc.querySelectorAll('article h2').length).toBeGreaterThan(1)
      }
    }
  })

  it('removes the official website metadata when the member home replaces it at the same URL', () => {
    const head = (signedIn: boolean) => <MemoryRouter initialEntries={['/']}><RouteHead signedIn={signedIn} /></MemoryRouter>
    const { rerender } = render(head(false))
    const canonical = () => document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')
    expect(canonical()).toBe(origin + '/')
    expect(hasNoindex(document)).toBe(false)
    rerender(head(true))
    expect(canonical()).toBeUndefined()
    expect(hasNoindex(document)).toBe(true)
    expect(document.head.querySelector('script[type="application/ld+json"]')).toBeNull()
    rerender(head(false))
    expect(canonical()).toBe(origin + '/')
    expect(hasNoindex(document)).toBe(false)
  })

  it('removes public metadata when navigating away and restores it on re-entry', () => {
    render(<MemoryRouter initialEntries={['/landing?utm_source=test']}>
      <RouteHead />
      <Link to="/login">로그인</Link><Link to="/landing">소개</Link>
    </MemoryRouter>)
    const canonical = () => document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')
    expect(canonical()).toBe(origin + landing.path)
    fireEvent.click(screen.getByText('로그인'))
    expect(canonical()).toBeUndefined()
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('noindex')
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull()
    expect(document.querySelector('meta[property="og:url"]')).toBeNull()
    fireEvent.click(screen.getByText('소개'))
    expect(canonical()).toBe(origin + landing.path)
    expect(document.querySelector('meta[name="robots"]')).toBeNull()
    expect(document.querySelectorAll('title')).toHaveLength(1)
  })

  it.each([true, false])('only shares a canonical guide URL, clipboard allowed = %s', async allowed => {
    const doc = parse('guides/stock-screening.html')
    const writeText = vi.fn(async () => { if (!allowed) throw Error('denied') })
    runInNewContext(readFileSync('public/guide.js', 'utf8'), { document: doc, navigator: { clipboard: { writeText } } })
    const button = doc.querySelector<HTMLButtonElement>('#copy-link')!
    expect(button.hidden).toBe(false)
    button.click()
    const url = origin + guides.search.path
    expect(writeText).toHaveBeenCalledWith(url)
    await waitFor(() => expect(doc.getElementById('copy-status')?.textContent).toContain(allowed ? '복사했습니다' : url))
  })
})

describe('question-led guide navigation', () => {
  it('publishes a browsable collection with real links, breadcrumbs and a public-only sitemap', () => {
    const hub = parse('guides/index.html')
    const collection = JSON.parse(hub.querySelector('script[type="application/ld+json"]')!.textContent!)
    const articles = Object.values(guides)
    expect(collection['@type']).toBe('CollectionPage')
    expect(collection.mainEntity.itemListElement.map((entry: { url: string }) => entry.url))
      .toEqual(articles.map(guide => origin + guide.path))
    expect(parse('landing.html').querySelector('a[href="/guides/"]')).not.toBeNull()
    const sitemap = new DOMParser().parseFromString(files.get('sitemap.xml')!, 'application/xml')
    for (const guide of articles) {
      expect(hub.querySelector('main a[href="' + guide.path + '"]')?.textContent).toContain(guide.title)
      const article = parse(guide.path.slice(1) + '.html')
      const [data, trail] = [...article.querySelectorAll('script[type="application/ld+json"]')].map(script => JSON.parse(script.textContent!))
      const loc = [...sitemap.querySelectorAll('loc')].find(el => el.textContent === data.url)
      expect(data.dateModified).toBe(loc?.nextElementSibling?.textContent)
      expect(article.querySelector('time')?.dateTime).toBe(data.dateModified)
      expect(data.datePublished <= data.dateModified).toBe(true)
      expect(trail.itemListElement.map((item: { item: string }) => item.item)).toEqual([origin + '/landing', origin + '/guides/', data.url])
      expect(article.querySelector('a[href="/guides/"]')).not.toBeNull()
      expect(article.querySelector('a[href="/register"]')).not.toBeNull()
      expect(article.querySelector('a[href="/landing#pricing"]')).not.toBeNull()
    }
    for (const path of [...appPaths, '/api/']) {
      for (const name of ['sitemap.xml', 'llms.txt']) expect(files.get(name)).not.toContain(origin + path)
    }
  })

  it('shows terms, the masked preview and the same amounts as the signup flow', () => {
    const doc = parse('guides/subscription.html')
    const article = doc.querySelector('article')!.textContent!
    for (const plan of SUBSCRIPTION_PLANS) {
      expect(article).toContain(plan.label)
      expect(article).toContain(plan.price.toLocaleString('ko-KR') + '원')
    }
    for (const text of ['미리보기', '입금자명', '자동 결제', '만료일', '한국 시간']) expect(article).toContain(text)
    expect(doc.querySelector('a[href="/subscribe?plan=SIX_MONTHS"]')).not.toBeNull()
  })
})

it('copies only the example query without its control or referral data', async () => {
  const doc = parse('guides/stock-screening.html')
  const writeText = vi.fn().mockResolvedValue(undefined)
  runInNewContext(readFileSync('public/guide.js', 'utf8'), { document: doc, navigator: { clipboard: { writeText } } })
  const example = doc.querySelector<HTMLButtonElement>('.examples dt button')!
  example.click()
  await waitFor(() => expect(example.textContent).toBe('복사 완료'))
  expect(writeText).toHaveBeenCalledWith('거래대금 100억 이상인 코스피 종목')
})
