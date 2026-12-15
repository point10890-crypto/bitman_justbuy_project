import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { SUBSCRIPTION_PLANS } from '../lib/subscriptionPlans'
import { brand, guidesUpdated, install, landing, origin } from './site'

type Page = typeof landing

function structuredData(page: Page) {
  const url = origin + page.path
  const publisher = { '@type': 'Organization', name: 'BitMan', url: origin + landing.path }
  const common = { '@context': 'https://schema.org', url, inLanguage: 'ko-KR', description: page.description }
  if (page.path === install.path) return { ...common, '@type': 'WebPage', name: page.title }
  if (page.path !== landing.path) {
    return {
      ...common, '@type': 'Article', headline: page.title, datePublished: '2026-12-14', dateModified: guidesUpdated, author: publisher, publisher,
      image: origin + '/images/bitman-agent-v1.png',
      about: { '@type': 'WebApplication', '@id': origin + landing.path + '#app', name: brand },
    }
  }
  return {
    ...common, '@type': 'WebApplication', '@id': url + '#app', name: brand, publisher,
    applicationCategory: 'FinanceApplication', operatingSystem: 'Web',
    image: origin + '/images/bitman-agent-v1.png',
    offers: SUBSCRIPTION_PLANS.map(plan => ({
      '@type': 'Offer', name: plan.label + ' 이용권', price: plan.price, priceCurrency: 'KRW', url: url + '#pricing',
    })),
  }
}

// The same metadata is used in the HTML response and after client-side navigation.
export function PageHead({ page }: { page?: Page }) {
  if (!page) return <>
    <title>{brand}</title>
    <meta name="robots" content="noindex, follow" />
  </>
  const url = origin + page.path
  const image = origin + '/images/bitman-agent-v1.png'
  return <>
    <title>{page.title}</title>
    <meta name="description" content={page.description} />
    <link rel="canonical" href={url} />
    <meta property="og:locale" content="ko_KR" />
    <meta property="og:type" content={page.path.startsWith('/guides/') ? 'article' : 'website'} />
    <meta property="og:site_name" content={brand} />
    <meta property="og:title" content={page.title} />
    <meta property="og:description" content={page.description} />
    <meta property="og:url" content={url} />
    <meta property="og:image" content={image} />
    <meta property="og:image:alt" content="BitMan의 금색 로봇" />
    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content={page.title} />
    <meta name="twitter:description" content={page.description} />
    <meta name="twitter:image" content={image} />
    <script type="application/ld+json" dangerouslySetInnerHTML={{
      __html: JSON.stringify(structuredData(page)).replace(/</g, '\\u003c'),
    }} />
  </>
}

export function RouteHead() {
  const { pathname } = useLocation()
  return createPortal(<PageHead page={pathname === landing.path ? landing : undefined} />, document.head)
}
