import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { SUBSCRIPTION_PLANS } from '../lib/subscriptionPlans'
import { brand, guideIndex, guides, home, install, landing, origin, type PublicPage } from './site'

const image = origin + '/images/bitman-agent-v1.png'
const publisher = { '@type': 'Organization', name: 'BitMan', url: origin + landing.path }
const appId = origin + landing.path + '#app'

function structuredData(page: PublicPage) {
  const url = origin + page.path
  const common = {
    '@context': 'https://schema.org', url, inLanguage: 'ko-KR', description: page.description, publisher, image,
  }
  if (page.path === home.path) {
    return {
      ...common, '@type': 'WebSite', name: brand, alternateName: ['비트맨 오늘 뭐사', 'BitMan'],
      '@id': url + '#website',
      about: { '@type': 'WebApplication', '@id': appId, name: brand, url: origin + landing.path },
    }
  }
  if (page.path === install.path) return { ...common, '@type': 'WebPage', name: page.title }
  if (page.path === guideIndex.path) {
    return {
      ...common, '@type': 'CollectionPage', name: page.title, dateModified: page.modified,
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: Object.values(guides).map((guide, i) => ({
          '@type': 'ListItem', position: i + 1, url: origin + guide.path, name: guide.title,
        })),
      },
    }
  }
  if (page.published) {
    return {
      ...common, '@type': 'Article', headline: page.title, mainEntityOfPage: url,
      datePublished: page.published, dateModified: page.modified, author: publisher,
      about: { '@type': 'WebApplication', '@id': appId, name: brand, url: origin + landing.path },
    }
  }
  return {
    ...common, '@type': 'WebApplication', '@id': appId, name: brand,
    applicationCategory: 'FinanceApplication', operatingSystem: 'Web',
    offers: SUBSCRIPTION_PLANS.map(plan => ({
      '@type': 'Offer', name: plan.label + ' 이용권', price: plan.price, priceCurrency: 'KRW', url: url + '#pricing',
    })),
  }
}

function JsonLd({ value }: { value: object }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{
    __html: JSON.stringify(value).replace(/</g, '\\u003c'),
  }} />
}

// The same metadata is used in the HTML response and after client-side navigation.
export function PageHead({ page }: { page?: PublicPage }) {
  if (!page) return <>
    <title>{brand}</title>
    <meta name="robots" content="noindex, follow" />
  </>
  const url = origin + page.path
  const trail = page.published ? [landing, guideIndex, page] : [landing, guideIndex]
  return <>
    <title>{page.title}</title>
    <meta name="description" content={page.description} />
    <link rel="canonical" href={url} />
    <meta property="og:locale" content="ko_KR" />
    <meta property="og:type" content={page.published ? 'article' : 'website'} />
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
    <JsonLd value={structuredData(page)} />
    {page.path.startsWith(guideIndex.path) && <JsonLd value={{
      '@context': 'https://schema.org', '@type': 'BreadcrumbList',
      itemListElement: trail.map((step, i) => ({
        '@type': 'ListItem', position: i + 1, name: i === 0 ? brand : step.title, item: origin + step.path,
      })),
    }} />}
  </>
}

export function RouteHead({ signedIn = false }: { signedIn?: boolean }) {
  const { pathname } = useLocation()
  const page = pathname === home.path && !signedIn ? home : pathname === landing.path ? landing : undefined
  return createPortal(<PageHead page={page} />, document.head)
}
