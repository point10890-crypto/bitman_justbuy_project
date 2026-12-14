import { Link, Navigate } from 'react-router-dom'
import { PWAInstallPrompt } from '../components/app/PWAInstallPrompt'
import { useAuth } from '../contexts/AuthContext'
import { AgentMascot } from '../components/app/AgentMascot'
import { formatWon, SUBSCRIPTION_PLANS, subscribePath } from '../lib/subscriptionPlans'
import { guides, questions, install, landing } from '../discovery/site'
import './LandingPage.css'

const KAKAO_URL = 'https://open.kakao.com/o/sJVLbWUe'

const featureCards = [
  { title: '단타', desc: '장중 거래대금과 가격 움직임을 보고 돌파 후보를 찾습니다.' },
  { title: '스윙', desc: '가격이 조정을 거친 뒤 반등하거나 추세를 회복하는지 살핍니다.' },
  { title: '주도주', desc: '거래대금과 외국인·기관 수급을 확인해 자금이 몰린 종목을 찾습니다.' },
  { title: '테마주', desc: '뉴스나 공시에서 어떤 이슈로 종목들이 함께 묶였는지 확인합니다.' },
  { title: '종가매매', desc: '장 마감 전 포착된 종목과 별도 관찰·순위 후보를 구분해 봅니다.' },
  { title: 'AI 요약', desc: '종목이 포착된 이유와 주의점을 읽고, 실제 관측값과 비교합니다.' },
]

export default function LandingPage() {
  const { user, isLoading } = useAuth()

  if (isLoading) return <LandingContent staticPage />

  if (user) return <Navigate to="/" replace />

  return <LandingContent />
}

// The pre-rendered version uses ordinary links until browser controls are ready.
export function LandingContent({ staticPage = false }: { staticPage?: boolean }) {
  return (
    <main id="top" className="bm-landing agent-landing with-public-contact">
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
            <span>나의 AI 분석 파트너, BitMan</span>
          </div>
        </div>

        <div className="bm-hero-copy">
          <p className="bm-eyebrow">국내 주식 AI 조건검색</p>
          <h1>BitMan 오늘 뭐사?</h1>
          <p className="bm-hero-desc">{landing.description}</p>
          <div className="bm-hero-actions">
            <a href="#pricing">구독 플랜 보기</a>
            {staticPage ? <a href={install.path}>앱 설치하기</a> : (
              <PWAInstallPrompt variant="hero-button" className="bm-install-button" showWhenDismissed label="앱 설치하기" />
            )}
            <Link to="/register">무료 회원가입</Link>
          </div>
          <a className="bm-search-example" href={guides.search.path}>
            <span>“급등 후 눌림목 반등 종목”</span> 검색 예시 보기
          </a>
        </div>
      </section>

      <section className="bm-section" id="features">
        <div className="bm-section-head">
          <p>핵심 기능</p>
          <h2>어떤 기준으로 종목을 찾을 수 있나요?</h2>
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
          <p>로그인 없이 읽을 수 있습니다.</p>
        </div>
        <nav aria-label="조건검색 사용 가이드">
          {Object.values(guides).map(guide => (
            <a href={guide.path} key={guide.path}>{guide.title}</a>
          ))}
        </nav>
      </section>

      <section className="bm-section bm-flow-section">
        <div className="bm-section-head">
          <p>사용 흐름</p>
          <h2>이용권을 선택하고, 오늘 포착된 종목을 확인하세요</h2>
        </div>
        <div className="bm-flow">
          <div><strong>1</strong><span>플랜 선택</span></div>
          <div><strong>2</strong><span>무료 가입 · 로그인</span></div>
          <div><strong>3</strong><span>입금 · 구독 신청</span></div>
          <div><strong>4</strong><span>승인 후 전체 공개</span></div>
        </div>
      </section>

      <section className="bm-pricing bm-plan-pricing" id="pricing">
        <div className="bm-plan-intro">
          <h2>나에게 맞는 이용 기간을 선택하세요</h2>
          <p>두 이용권 모두 전체 종목, AI 요약과 종목 알림이를 제공합니다. 선택한 플랜은 가입 후에도 이어집니다.</p>
        </div>
        <div className="bm-plan-grid">
          {SUBSCRIPTION_PLANS.map(plan => (
            <article className={`bm-plan-card${plan.id === 'SIX_MONTHS' ? ' six-months' : ''}`} key={plan.id}>
              <div className="bm-plan-heading"><h3>{plan.label} 이용권</h3>{plan.id === 'SIX_MONTHS' && <span>30,000원 절약</span>}</div>
              <strong className="bm-price">{formatWon(plan.price)}</strong>
              <p className="bm-plan-payment">{plan.id === 'SIX_MONTHS' ? '6개월 일시 납부 · 월 25,000원꼴' : '1개월 일시 납부'}</p>
              <p>{plan.id === 'SIX_MONTHS' ? '1개월 이용권 6회 대비 30,000원 저렴합니다.' : '한 달 동안 BitMan 전체 분석을 이용하세요.'}</p>
              <Link to={subscribePath(plan.id)}>{plan.label} 구독 선택</Link>
            </article>
          ))}
        </div>
        <p className="bm-plan-note">가입은 무료이며, 계좌 입금 확인 후 이용권이 활성화됩니다. 자동 결제는 되지 않습니다.</p>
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
        <strong>BitMan 오늘 뭐사? AI 조건검색기</strong>
        <span>본 서비스는 투자 참고 정보를 제공하며 투자 판단과 책임은 본인에게 있습니다.</span>
      </footer>
      <a className="public-contact-bottom" href={KAKAO_URL} target="_blank" rel="noreferrer">
        <span className="kakao-nav-mark">톡</span>
        <strong>카카오톡 문의</strong>
      </a>
    </main>
  )
}
