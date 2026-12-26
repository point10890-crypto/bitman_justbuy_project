import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom'
import { LandingContent } from '../pages/LandingPage'
import { Welcome } from './Welcome'
import { Guide } from './Guide'
import { PageHead } from './PageHead'
import { brand, guideIndex, guides, home, install, landing, origin, publicPages } from './site'

// Only these editorial pages are public. Never derive this list from application routes.
export function guideDocuments() {
  const documents = new Map<string, string>()
  documents.set(guideIndex.path, '<!doctype html>' + renderToStaticMarkup(<Guide />))
  for (const topic of Object.keys(guides) as Array<keyof typeof guides>) {
    documents.set(guides[topic].path, '<!doctype html>' + renderToStaticMarkup(<Guide topic={topic} />))
  }
  return documents
}

function replaceRequired(html: string, pattern: RegExp, replacement: string) {
  if (!pattern.test(html)) throw new Error('Missing public HTML template slot ' + pattern)
  return html.replace(pattern, () => replacement)
}

// Pages falls back to index.html for unknown paths unless 404.html exists.
// These are the public, noindex React shells for the authenticated app and account routes.
const appRoutes = ['login', 'register', 'admin', 'my', 'subscribe', 'supply', 'history/closing-bet', 'research/events', 'performance']

function publicAppPage(shell: string, page: typeof home) {
  const head = renderToStaticMarkup(<PageHead page={page} />)
    .replace(/<(title|link|meta|script)\b/g, '<$1 data-route-head')
  const content = page.path === home.path ? <Welcome /> : <LandingContent staticPage />
  const body = renderToStaticMarkup(<StaticRouter location={page.path}>{content}</StaticRouter>)
  const html = replaceRequired(shell, /<!-- route-head -->[\s\S]*?<!-- \/route-head -->/, head)
  return replaceRequired(html, /<!-- route-body -->[\s\S]*?<!-- \/route-body -->/, body)
}

export function publicFiles(shell: string, installer: string) {
  const files = new Map<string, string>()
  for (const path of appRoutes) files.set(path + '.html', shell)
  files.set('index.html', publicAppPage(shell, home))
  files.set('landing.html', publicAppPage(shell, landing))
  files.set('install.html', replaceRequired(installer, /<title>[^<]*<\/title>/, renderToStaticMarkup(<PageHead page={install} />)))
  for (const [path, document] of guideDocuments()) {
    const name = path.endsWith('/') ? path + 'index' : path
    files.set(name.slice(1) + '.html', document)
  }
  const urls = publicPages.map(page => '  <url><loc>' + origin + page.path + '</loc><lastmod>' + page.modified + '</lastmod></url>')
  files.set('sitemap.xml', [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls, '</urlset>', '',
  ].join('\n'))
  files.set('llms.txt', [
    '# ' + brand, '', '> ' + home.description, '',
    '종목명과 가격은 이용권 승인 후 확인합니다. 검색 결과는 투자 참고 정보이며 수익을 보장하지 않습니다.', '',
    '## 공개 문서', '', ...publicPages.map(page => '- [' + page.title + '](' + origin + page.path + ') — ' + page.description), '',
  ].join('\n'))
  return files
}
