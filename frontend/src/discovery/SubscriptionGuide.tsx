import { formatWon, SUBSCRIPTION_PLANS, subscribePath } from '../lib/subscriptionPlans'
import { guides, monthly, monthlyAverage, sixMonthSaving, sixMonths } from './site'

export function SubscriptionGuide() {
  return <>
    <p className="lead">BitMan에 처음 가입하면 종목명과 가격이 가려진 홈에서 포착 시각과 성과 요약을 볼 수 있습니다. 종목명, 가격, 조건별 검출 근거와 AI 분석은 입금 확인 후 승인된 이용권으로 열립니다.</p>
    <section id="preview">
      <h2>가입하기 전에 검색을 체험할 수 있나요?</h2>
      <p><a href={guides.search.path}>조건검색 예시</a>에서 거래대금이나 수급을 어떤 문장으로 입력하는지 로그인 없이 살펴볼 수 있습니다. 예시는 실시간 시세를 조회하지 않습니다.</p>
      <p>화면 구성을 보려면 <a href="/register">무료 가입</a> 후 홈 미리보기를 이용하세요. 이용권을 먼저 선택했다면 가입 후 선택한 기간의 구독 신청 화면으로 이동합니다.</p>
    </section>
    <section id="plans">
      <h2>이용권마다 기능이 다른가요?</h2>
      <p>두 이용권에 포함된 기능은 같습니다. 기간별 금액을 한 번에 계좌이체하며 자동 결제는 없습니다.</p>
      <table aria-label="BitMan 이용권별 납부 금액">
        <thead><tr><th scope="col">이용 기간</th><th scope="col">한 번에 내는 금액</th><th scope="col">신청 화면</th></tr></thead>
        <tbody>{SUBSCRIPTION_PLANS.map(plan =>
          <tr key={plan.id}>
            <th scope="row">{plan.label}</th>
            <td>{formatWon(plan.price)}</td>
            <td><a href={subscribePath(plan.id)}>{plan.label} 선택</a></td>
          </tr>)}</tbody>
      </table>
      <p>{sixMonths.label} 이용권은 한 달에 {formatWon(monthlyAverage)}꼴입니다. {monthly.label} 이용권을 {sixMonths.months}번 구입할 때보다 총 {formatWon(sixMonthSaving)}을 절약합니다.</p>
    </section>
    <section id="approval">
      <h2>입금했는데 승인 대기로 표시되면 어떻게 하나요?</h2>
      <ol>
        <li>로그인 후 구독 화면에서 선택한 기간과 입금 금액을 확인합니다.</li>
        <li>안내된 계좌로 이체한 뒤 실제 입금자명을 입력하고 ‘구독 신청하기’를 누릅니다.</li>
        <li>승인 대기 중이면 관리자가 입금 내역과 신청 내용을 대조합니다. 이미 송금했다면 다시 입금하지 마세요. 입금자명을 잘못 썼거나 신청 내역이 보이지 않으면 구독 화면의 ‘입금 · 승인 문의’를 이용하세요.</li>
      </ol>
    </section>
    <section id="expiry">
      <h2>언제부터 이용하고, 연장하면 남은 기간은 어떻게 되나요?</h2>
      <p>신규 이용권은 승인일에 시작하며 한국 시간으로 만료일 당일까지 이용할 수 있습니다. 연장 승인을 기다리는 동안에도 기존 만료일까지 계속 이용할 수 있습니다.</p>
      <p>예를 들어 만료일이 6월 15일이고 6월 10일에 1개월 연장이 승인되면 새 만료일은 7월 15일입니다. 기존 기간이 지난 뒤 승인되면 승인일부터 새 기간을 계산합니다.</p>
    </section>
  </>
}
