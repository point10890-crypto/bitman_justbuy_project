import { brand, guideIndex, guides, install, landing } from './site'
import { PerformanceGuide, StrategyGuide } from './RecordGuides'
import { SubscriptionGuide } from './SubscriptionGuide'
import { PageHead } from './PageHead'

function SearchGuide() {
  return <>
    <p className="lead">BitMan 홈의 ‘종목·조건 검색’에 시장과 기준을 함께 적어 보세요. 처음에는 거래대금처럼 결과를 확인하기 쉬운 조건 하나로 시작하면 됩니다.</p>
    <section id="search-type">
      <h2>조건검색과 AI 종목 분석 중 어느 쪽을 쓰면 되나요?</h2>
      <p>여러 종목 중 기준에 맞는 후보를 찾고 싶다면 ‘조건으로 찾기’에서 문장을 입력하고 ‘AI 조건검색’을 누르세요. 관심 종목을 정했다면 ‘AI 종목 분석’에서 종목명과 질문을 입력한 뒤 ‘분석 실행’을 누릅니다. 새 분석은 일일 분석 횟수에서 차감될 수 있습니다.</p>
      <p>아래 예시는 로그인 없이 읽거나 복사할 수 있습니다. 실제 검색과 상세 분석은 <a href={guides.subscription.path + '#preview'}>이용권 승인 후</a> 열립니다.</p>
    </section>
    <section id="examples">
      <h2>검색창에 바로 넣어 볼 문장</h2>
      <dl className="examples">
        <dt>거래대금 100억 이상인 코스피 종목</dt>
        <dd>검색 결과의 ‘적용한 조건’에서 시장이 코스피인지, 기준이 거래대금인지 확인하세요. 거래량은 주식 수를, 거래대금은 거래된 금액을 뜻합니다.</dd>
        <dt>외국인과 기관이 동시에 매수하는 종목</dt>
        <dd>가장 최근 수급이 확정된 하루에 외국인과 기관이 모두 순매수한 종목을 찾습니다. ‘외국인 기관 쌍끌이 매수 종목’은 기본적으로 최근 3거래일의 누적 순매수를 비교합니다.</dd>
        <dt>최근 52주 신고가를 기록한 종목</dt>
        <dd>최근 5거래일 중 하루라도 그날 고가가 직전 52주 최고가를 넘어섰는지 확인합니다. 최고가와 같은 가격은 제외합니다.</dd>
        <dt>20일선 돌파하면서 거래량이 증가한 종목</dt>
        <dd>종가가 20일 이동평균선 이하에서 선 위로 올라서고, 거래량도 바로 전 거래일보다 늘어야 합니다.</dd>
        <dt>20일선 돌파, 거래량 1.5배 이상 5개</dt>
        <dd>같은 돌파 조건에 거래량 기준을 더합니다. 직전 20거래일 평균 거래량의 1.5배 이상인 종목을 최대 5개 보여줍니다.</dd>
      </dl>
      <p>신고가, 돌파, 눌림목은 전 거래일까지의 일봉으로 확인합니다. 검색에 사용한 후보 수와 기준일은 결과의 조회 범위와 종목별 근거에서 확인하세요.</p>
    </section>
    <section id="volume-example">
      <h2>거래량 1.5배는 몇 주인가요?</h2>
      <p>직전 20거래일의 하루 평균 거래량이 10만 주라고 가정하면 기준은 15만 주입니다. 기준일 거래량이 16만 주면 거래량 조건을 통과합니다. 다만 주가가 전날부터 줄곧 20일선 위에 있었다면 새로 돌파한 날이 아니므로 마지막 예시의 두 조건을 모두 충족하지는 않습니다.</p>
      <p>실제 결과에서는 <a href={guides.evidence.path}>검출 근거</a>를 열어 비교 기간과 각 조건의 판정을 확인하세요.</p>
    </section>
    <section>
      <h2>급등 후 눌림목 반등 종목은 어떻게 찾나요?</h2>
      <p>홈에서 스윙 다음에 있는 ‘눌림목 반등’을 누르세요. 조정 뒤 직전 종가보다 1% 이상 오르고 양봉으로 마감한 후보를 기준일 거래대금 순으로 최대 3개 보여줍니다. <a href={guides.modes.path + '#pullback'}>급등·조정·반등 기준 보기</a></p>
      <p>조건을 직접 입력하려면 다음 순서로 검색하세요.</p>
      <ol>
        <li>홈에서 ‘급등 후 눌림목 반등 종목’ 예시를 누르세요. ‘급등 후 눌림목에서 반등하는 종목’을 직접 입력한 뒤 ‘AI 조건검색’을 눌러도 됩니다.</li>
        <li>결과에서 조회 범위와 적용한 조건을 확인합니다. 급등과 조정에 이어 반등일 종가가 시가보다 높았는지 확인하세요.</li>
        <li>해석되지 않은 조건이 있다면 ‘검색 조건 수정’으로 돌아가 문장을 짧게 바꿔 봅니다.</li>
      </ol>
    </section>
    <section>
      <h2>‘조건 일치 0건’과 ‘데이터 조회 불가’의 차이</h2>
      <dl>
        <dt>조건 일치 0건</dt><dd>조회한 범위에서 일치하는 종목이 없었습니다. 시장 전체를 조회했는지는 조회 범위에서 확인하세요.</dd>
        <dt>데이터 조회 불가</dt><dd>판정에 필요한 자료를 가져오지 못했습니다. 잠시 후 다시 검색하세요.</dd>
        <dt>일부 조건만 확인</dt><dd>표시된 종목은 확인할 수 있었던 조건에만 맞습니다. 빠진 조건이 중요하다면 해당 결과만으로 판단하기 어렵습니다.</dd>
      </dl>
    </section>
  </>
}

function ModeGuide() {
  return <>
    <p className="lead">단타는 장중의 짧은 가격 움직임을, 스윙은 여러 거래일에 걸친 추세와 조정을 살핍니다. 급등과 조정 뒤 양봉으로 반등한 종목을 찾으려면 ‘눌림목 반등’을 여세요.</p>
    <section>
      <h2>BitMan 홈에서 어떤 화면을 열까요?</h2>
      <table>
        <thead><tr><th scope="col">화면</th><th scope="col">먼저 확인할 질문</th></tr></thead>
        <tbody>
          <tr><th scope="row">단타</th><td>장중 가격이 움직일 때 거래대금도 함께 늘었나요?</td></tr>
          <tr><th scope="row">스윙</th><td>여러 거래일에 걸쳐 상승 추세가 이어지나요? 조정을 거쳤나요?</td></tr>
          <tr><th scope="row">눌림목 반등</th><td>급등한 날의 종가에서 3~10% 조정된 뒤 1% 이상 반등하고 양봉으로 마감했나요?</td></tr>
          <tr><th scope="row">주도주</th><td>거래가 집중된 종목에서 외국인이나 기관의 수급도 확인되나요?</td></tr>
          <tr><th scope="row">테마주</th><td>종목들이 어떤 뉴스나 공시로 연결되나요? 해당 회사에 직접 관련된 자료가 있나요?</td></tr>
          <tr><th scope="row">종가매매</th><td>장 마감 전 어느 시점에 포착됐나요? 어떤 기준으로 목록에 올랐나요?</td></tr>
        </tbody>
      </table>
    </section>
    <section id="pullback">
      <h2>눌림목 반등은 어떤 순서로 확인하나요?</h2>
      <p>한국투자증권(KIS)이 제공하는 전 거래일까지의 수정 일봉을 사용합니다. 기준일은 마지막으로 확인한 거래일입니다.</p>
      <ol>
        <li>기준일보다 2~20거래일 앞선 기간에 하루 8% 이상 오른 날을 찾습니다. 여러 날이면 그중 가장 높은 종가를 고릅니다.</li>
        <li>기준일 직전 거래일의 종가가 그 가격보다 3~10% 낮은지 확인합니다.</li>
        <li>기준일 종가가 직전 거래일 종가보다 1% 이상 올랐는지 확인합니다.</li>
        <li>반등일 종가가 시가보다 높은 양봉이어야 합니다. 시가와 종가가 같은 도지나 갭 상승 후 음봉으로 마감한 종목은 제외합니다.</li>
      </ol>
      <p>예를 들어 직전 종가가 10,000원이고 기준일 종가가 10,200원이면 반등률은 2%입니다. 기준일 시가가 10,100원이면 양봉이지만, 10,300원이면 음봉이므로 제외됩니다.</p>
      <p>조회한 후보군 중 직전 20거래일 평균 거래대금이 50억 원 이상이고 위 조건을 모두 충족한 종목만 남깁니다. 기준일 거래대금이 큰 순서로 최대 3개를 보여줍니다.</p>
    </section>
    <section>
      <h2>같은 종목이 두 곳에 나타나면 어떻게 읽나요?</h2>
      <p>예를 들어 같은 종목이 주도주와 테마주에 함께 보이면 주도주에서 거래대금과 수급을, 테마주에서 관련 이슈를 확인하세요. 두 화면이 같은 자료를 근거로 삼았을 수도 있으니 출처와 관측 시각을 비교해 보세요.</p>
    </section>
    <section>
      <h2>종가매매 TOP3는 모두 같은 조건을 충족했나요?</h2>
      <p>세 자리가 모두 채워져도 종목별 선정 기준은 다를 수 있습니다. 종목명 옆 표시와 목록 상단의 기준 시각을 함께 읽으세요.</p>
      <dl>
        <dt>관찰 후보</dt><dd>별도의 관찰 기준을 충족한 종목입니다.</dd>
        <dt>순위 후보</dt><dd>조건을 충족한 종목이 세 개보다 적을 때 남은 자리에 한국투자증권(KIS) 순위에서 가져온 종목을 표시할 수 있습니다.</dd>
        <dt>오늘 이전 회차 후보</dt><dd>최신 회차 자료가 부족하거나 늦을 때 앞선 회차의 가격과 등락률이 보일 수 있습니다.</dd>
      </dl>
    </section>
  </>
}

function EvidenceGuide() {
  return <>
    <p className="lead">BitMan 홈에서 종목 행의 ‘검출 근거 펼치기’를 누르세요. 조건별로 관측값과 출처, 기준 시각을 먼저 확인한 뒤 저장된 설명과 AI 해석을 읽으면 됩니다.</p>
    <section>
      <h2>‘미충족’과 ‘미확인’은 어떻게 다른가요?</h2>
      <p>거래대금, 기술적 분석, 재료, 기본적 분석, 수급 항목을 펼치면 조건별 판정을 볼 수 있습니다. 예를 들어 ‘거래대금 100억 원 이상’이라는 조건을 다음과 같이 읽습니다.</p>
      <dl>
        <dt>통과</dt><dd>해당 시점에 확인한 거래대금이 100억 원 이상입니다.</dd>
        <dt>미충족</dt><dd>거래대금 자료를 확인했지만 기준인 100억 원에 미치지 못했습니다.</dd>
        <dt>미확인</dt><dd>관측값이나 판정에 필요한 근거가 부족합니다. 거래대금을 0원으로 간주할 수 없습니다.</dd>
      </dl>
    </section>
    <section>
      <h2>시세와 공시를 원자료에서 확인하는 순서</h2>
      <ol>
        <li>시세·수급의 출처가 한국투자증권(KIS)이면 종목 코드와 기준 시각을 함께 확인하세요. 어떤 자료를 제공하는지는 <a href="https://apiportal.koreainvestment.com/">한국투자증권 Open API</a>에서 살펴볼 수 있습니다.</li>
        <li>공시가 포착 이유라면 <a href="https://dart.fss.or.kr/">금융감독원 전자공시시스템(DART)</a>에서 회사명과 공시 날짜로 보고서를 찾으세요. 같은 제목의 정정 공시가 있는지도 확인하세요.</li>
        <li>공급계약이라면 원문의 계약 기간과 금액을 확인하세요. 공시에 적힌 사실과 AI가 설명한 향후 영향은 구분해서 읽어야 합니다.</li>
      </ol>
    </section>
    <section>
      <h2>화면을 방금 열었는데 왜 시간이 다를까요?</h2>
      <p>조회 시각은 결과를 요청한 때이고, 기준 시각은 자료를 관측한 때입니다. 종목이 처음 포착된 후 거래대금만 다시 조회하면 두 항목의 시각이 다를 수 있습니다.</p>
      <p>‘눌림목 반등’의 반등 종가는 <a href={guides.modes.path + '#pullback'}>일봉 기준</a>으로 계산합니다. ‘기술적 분석’에서 반등일 시가와 종가를 비교해 양봉 여부를 확인하세요.</p>
      <p>마지막으로 ‘위험·무효화 조건’을 확인하세요. 자료가 오래됐거나 포착 당시의 전제가 달라졌다면 기존 요약을 현재 상황에 그대로 적용하기 어렵습니다.</p>
    </section>
  </>
}

const articles = {
  search: SearchGuide, modes: ModeGuide, evidence: EvidenceGuide,
  strategy: StrategyGuide, performance: PerformanceGuide, subscription: SubscriptionGuide,
}

function Directory() {
  return <>
    <p className="lead">BitMan은 국내 주식 후보를 조건으로 찾고, 포착 근거와 이후의 가격 변화를 확인하는 웹앱입니다. 궁금한 질문을 고르면 로그인 없이 답을 볼 수 있습니다.</p>
    <nav className="directory" aria-label="질문별 사용 가이드">
      {Object.values(guides).map(guide => (
        <a href={guide.path} key={guide.path}>
          <span>{guide.label}</span>
          <h2>{guide.title}</h2>
          <p>{guide.description}</p>
        </a>
      ))}
    </nav>
  </>
}

export function Guide({ topic }: { topic?: keyof typeof guides }) {
  const page = topic ? guides[topic] : guideIndex
  const Content = topic ? articles[topic] : Directory
  return <html lang="ko">
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="theme-color" content="#10141b" />
      <link rel="icon" href="/icons/icon-192.png" />
      <link rel="stylesheet" href="/guide.css" />
      <PageHead page={page} />
      <script defer src="/guide.js" />
    </head>
    <body>
      <header>
        <a className="brand" href={landing.path}><img src="/icons/icon-192.png" width="36" height="36" alt="" />{brand}</a>
        <a href={install.path}>앱 설치</a>
      </header>
      <main>
        <nav className="breadcrumb" aria-label="현재 위치">
          <a href={landing.path}>앱 소개</a>
          {topic ? <>
            <a href={guideIndex.path}>사용 가이드</a>
            <span aria-current="page">{guides[topic].label}</span>
          </> : <span aria-current="page">사용 가이드</span>}
        </nav>
        <article>
          <h1>{page.title}</h1>
          <div className="byline">
            <span>BitMan 작성 · <time dateTime={page.modified}>{page.modified.replaceAll('-', '.')}</time> 기준</span>
            <button type="button" id="copy-link" hidden>링크 복사</button>
          </div>
          <p id="copy-status" role="status" />
          <Content />
        </article>
        <aside>
          <strong>BitMan 홈 미리보기</strong>
          <p>처음 가입하면 포착 시각과 성과 요약을 볼 수 있습니다. 종목명, 가격과 상세 분석은 이용권 승인 후 열립니다.</p>
          <div className="guide-actions">
            <a className="action" href="/register">무료 가입하고 둘러보기</a>
            <a href={landing.path + '#pricing'}>이용권 비교</a>
          </div>
        </aside>
        {topic && <nav aria-label="다른 사용 가이드">
          <h2>함께 읽기</h2>
          {Object.values(guides).filter(item => item !== page).map(item =>
            <a href={item.path} key={item.path}>{item.title}</a>)}
        </nav>}
        <p className="disclaimer">검색 결과와 과거 성과는 투자 참고 정보입니다. BitMan은 주문을 실행하거나 수익을 보장하지 않습니다.</p>
      </main>
      <footer><a href={guideIndex.path}>전체 가이드</a><a href={landing.path + '#faq'}>자주 묻는 질문</a></footer>
    </body>
  </html>
}
