// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { Link, MemoryRouter } from 'react-router-dom'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { publicFiles } from '../discovery/render'
import { renderToStaticMarkup } from 'react-dom/server'
import { PageHead, RouteHead } from '../discovery/PageHead'
import { guides, landing, origin, publicPages, questions } from '../discovery/site'
import { SUBSCRIPTION_PLANS } from '../lib/subscriptionPlans'

const files = publicFiles(readFileSync('index.html', 'utf8'), readFileSync('public/install.html', 'utf8'))
const parse = (file: string) => new DOMParser().parseFromString(files.get(file)!, 'text/html')
afterEach(cleanup)

describe('public search documents', () => {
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
    expect([...sitemap.querySelectorAll('loc')].map(el => el.textContent)).toEqual(publicPages.map(page => origin + page.path))
    for (const page of publicPages) {
      const doc = parse(page.path.slice(1) + '.html')
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(origin + page.path)
      expect(doc.querySelectorAll('h1')).toHaveLength(1)
      expect(doc.title).toBe(page.title)
      expect(files.get('llms.txt')).toContain(origin + page.path)
      if (page.path.startsWith('/guides/')) {
        expect(doc.querySelector('script[type="module"]')).toBeNull()
        expect(doc.querySelectorAll('article h2').length).toBeGreaterThan(1)
      }
    }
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
