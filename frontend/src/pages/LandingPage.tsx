import { useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { PWAInstallPrompt } from '../components/app/PWAInstallPrompt'
import { useAuth } from '../contexts/AuthContext'
import { AgentMascot } from '../components/app/AgentMascot'
import { formatWon, SUBSCRIPTION_PLANS, subscribePath } from '../lib/subscriptionPlans'
import { guideIndex, guides, questions, install, monthly, monthlyAverage, sixMonthSaving, sixMonths } from '../discovery/site'
import './LandingPage.css'

const KAKAO_URL = 'https://open.kakao.com/o/sJVLbWUe'

const featureCards = [
  { title: '단타', desc: '장중 거래대금과 가격 움직임을 보고 돌파 후보를 찾습니다.' },
  { title: '스윙', desc: '여러 거래일에 걸쳐 가격이 조정을 거친 뒤 추세를 회복하는지 살핍니다.' },
  { title: '눌림목 반등', desc: '급등 후 조정을 거쳐 직전 종가 대비 1% 이상 오르고 양봉으로 마감한 종목을 찾습니다.' },
  { title: '주도주', desc: '거래대금과 외국인·기관 수급을 확인해 자금이 몰린 종목을 찾습니다.' },
  { title: '테마주', desc: '뉴스나 공시에서 어떤 이슈로 종목들이 함께 묶였는지 확인합니다.' },
  { title: '종가매매', desc: '장 마감 전 포착된 종목과 별도 관찰·순위 후보를 구분해 봅니다.' },
]

const examples = [
  { name: '수급', query: '외국인 기관 쌍끌이 매수 종목', checks: ['외국인 순매수', '기관 순매수'], note: '두 투자 주체의 순매수를 각각 확인합니다. 한쪽 자료가 비어 있다면 쌍끌이로 단정할 수 없습니다.' },
  { name: '거래대금', query: '코스피 거래대금 100억원 이상', checks: ['코스피', '거래대금 100억 원 이상'], note: '주식 수를 세는 거래량과 거래된 금액을 합산하는 거래대금을 구분해 결과를 읽습니다.' },
  { name: '기술적 분석', query: '20일선 돌파, 거래량 1.5배 이상 5개', checks: ['20일선 돌파', '거래량 1.5배 이상', '최대 5개'], note: '전 거래일 종가가 20일선을 상향 돌파하고, 거래량이 직전 20거래일 평균의 1.5배 이상인지 확인합니다.' },
]

function SearchWalkthrough({ staticPage }: { staticPage: boolean }) {
  const [index, select] = useState(0)
  const example = examples[index]
  return <section className="bm-section walkthrough" id="example" aria-labelledby="example-title">
    <div>
      <h2 id="example-title">검색 한 줄에 담긴 조건을<br />직접 확인해 보세요.</h2>
      <p>보고 싶은 기준을 고르면 문장을 어떻게 읽는지 보여드립니다. 실제 종목 조회가 발생하지 않는 사용 예시입니다.</p>
      <a href={guides.search.path}>검색 예시와 결과 해석 읽기</a>
    </div>
    <div className="walkthrough-search">
      {!staticPage && <div role="group" aria-label="검색 예시 선택">
        {examples.map((item, i) => <button key={item.name} type="button" aria-pressed={i === index} onClick={() => select(i)}>{item.name}</button>)}
      </div>}
      <div aria-live="polite" aria-atomic="true">
        <h3>{example.query}</h3>
        <ul>{example.checks.map(item => <li key={item}>{item}</li>)}</ul>
        <p>{example.note}</p>
      </div>
    </div>
  </section>
}

export default function LandingPage() {
  const { user, isLoading } = useAuth()

  if (isLoading) return <LandingContent staticPage />

  if (user) return <Navigate to="/" replace />

  return <LandingContent />
}

// The pre-rendered version uses ordinary links until browser controls are ready.
export function LandingContent({ staticPage = false }: { staticPage?: boolean }) {
  return (
    <main id="top" className="bm-landing agent-landing member-landing">
      <nav className="bm-landing-nav">
        <a className="bitman-logo-lockup" href="#top">
          <span className="bitman-logo-mark">
            B
            <i />
            <em />
          </span>
          <span className="bitman-logo-copy">
            <strong><span>BitMan</span> 오늘 뭐사?</strong>
            <small>AI STOCK ANALYSIS ENGINE</small>
          </span>
        </a>
        <div>
          <Link to="/login">로그인</Link>
          {staticPage ? <a href={install.path}>앱 설치</a> : (
            <PWAInstallPrompt variant="nav-button" className="bm-install-button" showWhenDismissed label="앱 설치" />
          )}
          <Link className="bm-plan-button" to="/subscribe">구독 플랜 보기</Link>
        </div>
      </nav>

      <section className="bm-hero">
        <div className="bm-hero-media">
          <div className="agent-landing-mascot">
            {staticPage
              ? <img className="bitman-mascot" src="/images/bitman-agent-v1.png" alt="BitMan의 금색 로봇" width="1280" height="1280" />
              : <AgentMascot />}

          </div>
        </div>

        <div className="bm-hero-copy">
          <p className="bm-eyebrow">국내 주식 AI 조건검색</p>
          <h1>BitMan 오늘 뭐사?</h1>
          <p className="bm-hero-desc">“외국인과 기관이 동시에 매수하는 종목”처럼 조건을 문장으로 검색하고, 포착 근거와 이후의 가격 변화를 확인하세요.</p>
          <div className="bm-hero-actions">
            <Link to="/register">무료 가입하고 둘러보기</Link>
            <a href="#pricing">이용권 비교</a>
          </div>
          <p className="preview-disclosure">가입 시 종목명·가격이 가려진 미리보기를 제공합니다.<br />전체 분석은 {monthly.label} {formatWon(monthly.price)}부터 이용할 수 있습니다.</p>
          <a className="bm-search-example" href="#example">가입 없이 조건검색 예시 보기</a>
        </div>
      </section>

      <SearchWalkthrough staticPage={staticPage} />

      <section className="bm-section" id="features">
        <div className="bm-section-head">

          <h2>어떤 기준으로 종목을 찾을 수 있나요?</h2>
          <p>여섯 가지 화면에서 후보를 찾고, AI 요약에 나온 포착 이유와 주의점을 실제 관측값과 비교해 보세요.</p>
        </div>
        <div className="bm-feature-grid">
          {featureCards.map(card => (
            <article key={card.title}>
              <h3>{card.title}</h3>
              <p>{card.desc}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="bm-section bm-guides" id="guides">
        <div className="bm-section-head">
          <h2>조건검색 사용 가이드</h2>
          <p>포착 조건부터 성적표 읽는 법까지 로그인 없이 확인하세요.</p>
          <a className="bm-directory-link" href={guideIndex.path}>질문별 가이드 전체 보기</a>
        </div>
        <nav aria-label="조건검색 사용 가이드">
          {Object.values(guides).map(guide => (
            <a href={guide.path} key={guide.path}><span>{guide.label}</span>{guide.title}</a>
          ))}
        </nav>
      </section>

      <section className="bm-section bm-flow-section">
        <div className="bm-section-head">

          <h2>전체 분석은 이렇게 시작하세요</h2>
        </div>
        <div className="bm-flow">
          <div><strong>1</strong><span>무료 가입 · 로그인</span></div>
          <div><strong>2</strong><span>이용 기간 선택</span></div>
          <div><strong>3</strong><span>입금 · 구독 신청</span></div>
          <div><strong>4</strong><span>승인 후 분석 시작</span></div>
        </div>
      </section>

      <section className="bm-pricing bm-plan-pricing" id="pricing">
        <div className="bm-plan-intro">
          <h2>나에게 맞는 이용 기간을 선택하세요</h2>
          <p>두 이용권 모두 포착 종목과 검출 근거, AI 요약, 성과 기록을 제공합니다. 차이는 이용 기간과 납부 금액입니다.</p>
        </div>
        <div className="bm-plan-grid">
          {SUBSCRIPTION_PLANS.map(plan => (
            <article className={`bm-plan-card${plan.id === 'SIX_MONTHS' ? ' six-months' : ''}`} key={plan.id}>
              <div className="bm-plan-heading"><h3>{plan.label} 이용권</h3>{plan.id === 'SIX_MONTHS' && <span>{formatWon(sixMonthSaving)} 절약</span>}</div>
              <strong className="bm-price">{formatWon(plan.price)}</strong>
              <p className="bm-plan-payment">{plan.id === 'SIX_MONTHS' ? plan.label + ' 일시 납부 · 월 ' + formatWon(monthlyAverage) + '꼴' : plan.label + ' 일시 납부'}</p>
              <p>{plan.id === 'SIX_MONTHS' ? monthly.label + ' 이용권 ' + sixMonths.months + '회 대비 ' + formatWon(sixMonthSaving) + ' 저렴합니다.' : '한 달 동안 BitMan 전체 분석을 이용하세요.'}</p>
              <Link to={subscribePath(plan.id)}>{plan.label} 구독 선택</Link>
            </article>
          ))}
        </div>
        <p className="bm-plan-note">가입은 무료이며, 계좌 입금 확인 후 이용권이 활성화됩니다. 자동 결제는 되지 않습니다. <a href={guides.subscription.path + '#expiry'}>승인과 연장 기준 보기</a></p>
      </section>

      <section className="bm-section bm-questions" id="faq">
        <div className="bm-section-head"><h2>자주 묻는 질문</h2></div>
        {questions.map(({ question, answer }) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
        <a href={install.path}>휴대폰 설치 방법과 실행 점검</a>
      </section>

      <footer className="bm-footer">
        <a href={KAKAO_URL} target="_blank" rel="noreferrer">카카오톡 문의</a>
        <strong>BitMan 오늘 뭐사? AI 조건검색기</strong>
        <span>본 서비스는 투자 참고 정보를 제공하며 투자 판단과 책임은 본인에게 있습니다.</span>
      </footer>

    </main>
  )
}
