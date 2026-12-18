import type { FormulaDeliveryStats, FormulaQuality, FormulaQualityDay } from '../api/authApi'
import { todayKst } from '../lib/memberTier'
import './AdminFormulaQuality.css'

const updatedTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

// Show fixed descriptions only. The monitor never needs a free-text field
// containing provider errors, private alert content or personal identifiers.
const actions = new Map(Object.entries({
  HEARTBEAT: '상태 갱신 중단 · 미니PC API와 감시 작업 실행 확인',
  SCAN: '검색 오류 · 마지막 KIS 조회와 다음 회차 결과 확인',
  COVERAGE: '일부 자료 미확인 · 421종목 중 누락 원인 점검',
  CARD: '카드 확인 실패 · 운영 앱과 전략별 API 응답 대조',
  TRANSPORT: '텔레그램 전송 장애 · 봇 연결과 전송 제한 확인',
  WARMUP_HISTORY: '장전 자료 부족 · 수정일봉 수집 범위 점검',
  CHART: '시세 조회 실패 · KIS 응답 지연과 호출 한도 확인',
  HISTORY: '일봉 부족 · 전 거래일까지의 수정일봉 확인',
  NO_SESSION_BAR: '당일 봉 누락 · 거래 상태와 조회 시각 확인',
  STALE: '시세 지연 · 수집부터 집계까지 소요 시간 점검',
  TECHNICAL_RECHECK: '기술 조건 재검증 실패 · 최신 봉과 계산 기록 대조',
  TOKEN_UNAVAILABLE: 'KIS 인증 실패 · 접근 토큰 갱신 확인',
  EVALUATOR: '수식 계산 오류 · 입력 자료와 계산 작업 점검',
  UNIVERSE: '감시 대상 오류 · 421종목 목록 확인',
  RIEMANN: '리만가설 검증 오류 · 기술 조건 통과 후 추가 조회 확인',
  RIEMANN_BUDGET: '리만가설 조회 시간 부족 · 보류 종목의 다음 회차 검증 확인',
  RIEMANN_STALE: '리만가설 시세 지연 · 일봉과 현재가 조회 간격 점검',
  RIEMANN_QUOTE: '리만가설 현재가 미확인 · 종목 거래 상태와 호가 점검',
  RIEMANN_TRADE: '리만가설 체결 미확인 · 최근 체결 시각과 강도 점검',
  RIEMANN_PRICE_MISMATCH: '리만가설 가격 불일치 · 현재가와 체결가 시각 대조',
  RIEMANN_BPS: '리만가설 재무 자료 부족 · 최근 결산 BPS 확인',
  RIEMANN_RECHECK: '리만가설 재검증 실패 · 최신 봉의 기술 조건 확인',
  MISSED: '알림 미전송 · 신호 유효시간과 전송 지연 확인',
  UNCONFIRMED: '알림 전송 미확인 · 중복 발송 전 개인 대화방 대조',
  RETRY: '텔레그램 재시도 · 전송 제한과 네트워크 점검',
}))
const action = (code: string) => actions.get(code) ?? '기타 감시 문제 · 미니PC 점검 기록 확인'

function RecurringIssues({ days }: { days: FormulaQualityDay[] }) {
  const frequency = new Map<string, number>()
  for (const day of days) {
    for (const code of new Set(day.issues.map(issue => issue.code))) {
      frequency.set(code, (frequency.get(code) ?? 0) + 1)
    }
  }
  const repeated = [...frequency].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1]).slice(0, 3)
  if (!repeated.length) return null
  return <>
    <h3>여러 날 반복된 문제</h3>
    <ul aria-label="반복 점검 항목">
      {repeated.map(([code, count]) => <li key={code}>
        <strong>최근 기록 {days.length}일 중 {count}일</strong> {action(code)}
      </li>)}
    </ul>
  </>
}

function Strategy({ name, stats, measured }: { name: string; stats: FormulaDeliveryStats; measured: boolean }) {
  const details = [
    stats.missed && `미전송 ${stats.missed}`,
    stats.unknown && `전송 미확인 ${stats.unknown}`,
    stats.pending && `대기 ${stats.pending}`,
  ].filter(Boolean)
  return <div className="formula-quality-strategy">
    <strong>{name}</strong>
    {measured || stats.detected > 0 ? <>
      <span>검출 {stats.detected}건 · 전송 확인 {stats.sent}건</span>
      {details.length > 0 && <span className="formula-quality-warn">{details.join(' · ')}</span>}
    </> : <span>판정 자료 대기</span>}
  </div>
}

function Day({ row, previous }: { row: FormulaQualityDay; previous?: FormulaQualityDay }) {
  const measured = row.scans > row.failed
  const trend = previous && row.scans > 0 && previous.scans > 0
    ? 100 * (row.failed / row.scans - previous.failed / previous.scans) : null
  const issues = row.issues.map(({ code, count }) => <li key={code}>
    <strong>{count}{['MISSED', 'UNCONFIRMED'].includes(code) ? '건' : '회'}</strong> {action(code)}
  </li>)
  return <>
    <div className="formula-quality-metrics">
      <span>{row.scans ? `검색 ${row.scans}회 · 부분 판정 ${row.partial} · 실패 ${row.failed}` : '검색 기록 대기'}</span>
      <span>{row.cardChecks ? `카드 점검 ${row.cardChecks}회 · 실패 ${row.cardFailures}` : '카드 점검 기록 대기'}</span>
      <span>장애 {row.incidents}건 · 복구 {row.recoveries}건 · 전송 재시도 {row.retries}회</span>
      {trend !== null && <span>이전 기록일 {previous?.day} 대비 검색 실패율 {trend > 0 ? '+' : ''}{trend.toFixed(1)}%p</span>}
    </div>
    <div className="formula-quality-strategies">
      <Strategy name="8신호" stats={row.eight} measured={measured} />
      <Strategy name="리만가설 우량주" stats={row.riemann} measured={measured} />
    </div>
    {row.partial > 0 && <p>부분 판정 회차는 자료를 확인한 종목만 집계했습니다.</p>}
    {issues.length > 0 && <ul aria-label={row.day + ' 점검 항목'}>{issues.slice(0, 3)}</ul>}
    {issues.length > 3 && <details>
      <summary>점검 항목 {issues.length - 3}개 더 보기</summary>
      <ul>{issues.slice(3)}</ul>
    </details>}
  </>
}

export function AdminFormulaQuality({ report }: { report?: FormulaQuality }) {
  const [latest, ...earlier] = report?.days ?? []
  const today = todayKst()
  return <section className="formula-quality" aria-label="수식 감시 개선 기록">
    <div className="admin-run-summary">
      <strong>수식 감시 개선 기록</strong>
      {report && <span>{updatedTime.format(report.updatedAt)} KST 기준</span>}
    </div>
    {!report ? <p>감시 기록을 확인하지 못했습니다. 미니PC 알림 작업과 기록 갱신을 확인하세요.</p> : <>
      {report.stale && <p className="formula-quality-warn" role="alert">갱신 지연 · 마지막 저장 기록입니다. 미니PC 알림 작업을 확인하세요.</p>}
      {report.open.length > 0 && <div className="formula-quality-warn">
        <strong>우선 점검 · 복구 미확인 {report.open.length}건</strong>
        <ul>{report.open.map(id => <li key={id}>{action(id.toUpperCase())}</li>)}</ul>
      </div>}
      <RecurringIssues days={report.days} />
      {latest?.day !== today && <p>오늘 장중 기록을 기다리고 있습니다.</p>}
      {latest && <>
        <h3>{latest.day === today ? '오늘' : '최근 기록일'} · {latest.day}</h3>
        <Day row={latest} previous={earlier[0]} />
        <p>전략별 하루 첫 검출을 집계합니다. 연결 점검과 장애 안내는 종목 전송 건수에서 제외합니다.</p>
        {earlier.map(row => <details key={row.day}>
          <summary>{row.day} · 장애 {row.incidents}건 · 복구 {row.recoveries}건</summary>
          <Day row={row} />
        </details>)}
      </>}
    </>}
  </section>
}
