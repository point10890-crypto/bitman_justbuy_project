import { Link } from 'react-router-dom'
import { formatWon, subscribePath } from '../lib/subscriptionPlans'
import { brand, guideIndex, guides, install, landing, monthly, sixMonths } from './site'
import '../pages/LandingPage.css'
import './Welcome.css'

export function Welcome() {
  return <main className="bm-welcome agent-landing">
    <header className="welcome-bar">
      <a className="bitman-logo-lockup" href="/" aria-label={brand + ' 홈'}>
        <span className="bitman-logo-mark" aria-hidden="true">B<i /><em /></span>
        <strong>BitMan</strong>
      </a>
      <nav aria-label="계정과 설치">
        <Link to="/login">로그인</Link>
        <a href={install.path}>앱 설치</a>
      </nav>
    </header>

    <section className="welcome-hero" aria-labelledby="welcome-title">
      <div>
        <p className="welcome-label">국내 주식 AI 조건검색 웹앱</p>
        <h1 id="welcome-title">{brand}</h1>
        <p className="welcome-intro">궁금한 조건을 한 문장으로 적어 보세요.<br />어떤 종목이 언제, 왜 포착됐는지 시세와 수급 자료로 확인할 수 있습니다.</p>
        <div className="welcome-actions">
          <Link to="/register">무료 가입하고 미리보기</Link>
          <Link to={landing.path}>상세 기능·이용권 보기</Link>
        </div>
        <p className="welcome-note">무료 가입 후 포착 시각과 성과 요약을 볼 수 있습니다.<br />종목명과 가격은 가려지며 직접 검색과 상세 분석은 구독 승인 후 열립니다.</p>
      </div>
      <div className="agent-landing-mascot">
        <img className="bitman-mascot" width="1280" height="1280" src="/images/bitman-agent-v1.png" alt="인사하는 비트맨 로봇" />
      </div>
    </section>

    <section className="welcome-learn" aria-labelledby="welcome-search">
      <div className="welcome-heading">
        <h2 id="welcome-search">이렇게 검색해 보세요</h2>
        <a href={guideIndex.path}>사용 가이드 전체 보기</a>
      </div>
      <div className="welcome-examples">
        <article>
          <h3>거래대금과 외국인·기관 수급을 문장으로 찾으려면?</h3>
          <p>‘조건으로 찾기’에서 <strong>코스피 거래대금 100억원 이상</strong>을 입력하고 ‘AI 조건검색’을 누르세요.</p>
          <p><strong>외국인 기관 쌍끌이 매수 종목</strong>을 검색하면 최근 3거래일 동안 외국인과 기관이 각각 순매수했는지 합산해 확인합니다.</p>
          <div>
            <a href={guides.search.path}>조건검색 예시</a>
            <a href={guides.evidence.path}>검출 근거 읽기</a>
          </div>
        </article>
        <article>
          <h3>눌림목 반등 양봉과 포착 이력은 어디서 보나요?</h3>
          <p><strong>급등 후 눌림목 반등 종목</strong>을 검색하세요. 전 거래일까지의 일봉에서 급등일 종가보다 3~10% 조정된 뒤 직전 종가보다 1% 이상 오르고 양봉으로 마감했는지 확인합니다.</p>
          <p>날짜별 검출 이력은 8신호 전략에서 볼 수 있습니다. 홈의 ‘포착 후 성과’는 5거래일 뒤의 가격을 비교한 요약이며 눌림목 전용 이력은 제공하지 않습니다.</p>
          <div>
            <a href={guides.modes.path}>6개 모드 비교</a>
            <a href={guides.strategy.path}>8신호 이력</a>
            <a href={guides.performance.path}>성과 기록 읽기</a>
          </div>
        </article>
      </div>
    </section>

    <section className="welcome-plans" aria-labelledby="welcome-plans">
      <div>
        <h2 id="welcome-plans">전체 분석 이용권</h2>
        <p>계좌이체 후 신청하면 관리자가 입금을 확인하고 승인합니다. 자동 결제는 없습니다.</p>
        <a href={guides.subscription.path}>구독 요금과 이용 기간 안내</a>
      </div>
      <div className="welcome-prices">
        {[monthly, sixMonths].map(plan => <div key={plan.id}>
          <strong>{formatWon(plan.price)}</strong>
          <Link to={subscribePath(plan.id)}>{plan.label} 구독 선택</Link>
        </div>)}
      </div>
    </section>
    <footer>
      <strong>비트맨 오늘 뭐사 공식 서비스</strong>
      <p>국내 주식 투자 참고 정보를 제공합니다. 주문을 실행하거나 수익을 보장하지 않습니다.</p>
    </footer>
  </main>
}
