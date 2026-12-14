import { useEffect, useRef, useState } from 'react'
import { getFlowCoverage, getSearchProgress, type KeywordSearchMatch, type KeywordSearchResponse } from '../../api/keywordSearchApi'
import type { DailyConditionCheck, RiskCheckItem } from '../../api/engineApi'
import { canVerifyKeywordConditions, fellBackToNameSearch, isExactNameLookup, type SearchUpgrade, type TranslationIssue } from '../../hooks/useSearchUpgrade'
import { DailyConditionEvidence, DailyEvidence, EngineMatchCard, PastPerformance } from './SearchUpgradeViews'

interface KeywordSearchPanelProps {
  query: string
  loading: boolean
  error: string | null
  result: KeywordSearchResponse | null
  onClose: () => void
  onEdit?: () => void
  /** AI 조건검색 엔진 보강. 없으면 실데이터 결과만 보여준다. */
  upgrade?: SearchUpgrade
}

const outcomeLabel: Record<KeywordSearchResponse['outcome'], string> = {
  COMPLETE: '실데이터 검색 완료',
  PARTIAL: '일부 데이터로 검색',
  EMPTY: '조건 일치 0건',
  UNAVAILABLE: '데이터 조회 불가',
  UNSUPPORTED: '지원하지 않는 조건',
}
const outcomeMessage: Partial<Record<KeywordSearchResponse['outcome'], string>> = {
  EMPTY: '조회한 범위에서 조건에 맞는 종목이 없습니다.',
  UNAVAILABLE: '실데이터를 조회하지 못했습니다. 잠시 후 다시 검색해 주세요.',
  UNSUPPORTED: '지원하지 않는 조건이 있습니다. 아래 조건을 바꿔 다시 검색해 주세요.',
}
const nameOutcomeLabel: Record<KeywordSearchResponse['outcome'], string> = {
  COMPLETE: '종목명 조회 완료',
  PARTIAL: '종목명 검색 일부 확인',
  EMPTY: '종목명 검색 0건',
  UNAVAILABLE: '종목명 조회 불가',
  UNSUPPORTED: '지원하지 않는 종목명 검색',
}
const translationSourceLabels = new Map([
  ['rules', '규칙'],
  ['openai', 'OpenAI'],
  ['gemini', 'Gemini'],
])

function formatNumber(value: number | null | undefined, unit: string, signed = false) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '미확인'
  const formatted = value.toLocaleString('ko-KR', { maximumFractionDigits: 2 })
  return `${signed && value > 0 ? '+' : ''}${formatted}${unit}`
}

function sourceLabel(source: string | null | undefined) {
  if (source === 'NAVER_FINANCE') return '네이버 금융'
  if (source === 'KIWOOM_REST' || source === 'KIWOOM_REST_MOCK') return '키움 REST'
  return source || '미확인'
}

function environmentLabel(environment: string | null | undefined) {
  if (environment === 'MOCK') return '모의투자 서버 시장조회'
  if (environment === 'REAL') return '실전 서버 시장조회'
  return '환경 미확인'
}

function providerStatusLabel(status: string) {
  if (status === 'COMPLETE' || status === 'AVAILABLE') return '조건검색에 사용'
  if (status === 'PARTIAL') return '일부 데이터 사용'
  if (status === 'PENDING' || status === 'QUEUED') return '추가 조회 대기'
  if (status === 'UNAVAILABLE' || status === 'FAILED') return '조회 미확인'
  if (status === 'DISABLED') return '연결 꺼짐'
  if (status === 'NOT_REQUESTED' || status === 'NOT_REQUIRED') return '미조회'
  return '조회 상태 미확인'
}

function validCount(value: number | null | undefined) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 600
}

function providerCoverage(provider: NonNullable<KeywordSearchResponse['providers']>[number]) {
  const { requestedCount, availableCount, pendingCount } = provider
  if (!validCount(requestedCount) || !validCount(availableCount) || !validCount(pendingCount)
    || availableCount! > requestedCount! || pendingCount! > requestedCount!) return null
  return `근거 확인 ${availableCount} / 요청 ${requestedCount}종목 · 추가 확인 대기 ${pendingCount}종목`
}

function flowReadinessLabel(result: KeywordSearchResponse | null, shown: number, trackingError?: string | null, exhausted = false) {
  const coverage = getFlowCoverage(result)
  if (!coverage) return null
  if (coverage.pendingCount > 0) return trackingError ? '수급 추가 확인 중단' : exhausted ? '수급 자동 확인 종료' : '수급 조회 진행 중'
  if (coverage.unavailableCount > 0) return '수급 일부 자료 미확인'
  return shown === 0 ? '확인된 범위 조건 일치 0건' : null
}

function FlowReadiness({ result, trackingError, exhausted = false }: {
  result: KeywordSearchResponse | null; trackingError?: string | null; exhausted?: boolean
}) {
  const coverage = getFlowCoverage(result)
  if (!coverage) return null
  return (
    <section className="keyword-search-scope" aria-label="수급 근거 확인 상태">
      <p>수급 근거 확인 {coverage.availableCount} / 요청 {coverage.requestedCount}종목 · 추가 확인 대기 {coverage.pendingCount}종목 · 미확인 {coverage.unavailableCount}종목</p>
      {trackingError && <p>{trackingError} 확인된 결과는 유지합니다.</p>}
      {coverage.pendingCount > 0 && (exhausted
        ? <p>자동 확인을 마쳤습니다. 추가 자료의 확인 여부는 같은 조건으로 다시 검색해 주세요.</p>
        : !trackingError && <p>{getSearchProgress(result)
          ? '확인된 종목은 먼저 표시합니다. 수급 추가 확인 결과를 자동으로 갱신합니다.'
          : '수급 추가 조회가 진행 중입니다. 자동 확인 정보가 없어 같은 조건으로 다시 검색해 주세요.'}</p>)}
      {coverage.pendingCount === 0 && coverage.unavailableCount > 0 && <p>추가 조회는 종료됐습니다. 미확인 수급을 조건 미충족으로 간주하지 않습니다.</p>}
    </section>
  )
}

function observationSourceLabel(source: string | null | undefined, environment: string | null | undefined) {
  return `${sourceLabel(source)}${environment ? ` · ${environmentLabel(environment)}` : ''}`
}

function isCalendarDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function formatKstTimestamp(value: string | null | undefined) {
  const isoTimestamp = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/
  const match = value?.match(isoTimestamp)
  if (!value || !match || !isCalendarDate(match[1]) || !Number.isFinite(Date.parse(value))) return '미확인'
  return `${new Date(value).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  })} KST`
}

function formatEvidenceObservation(value: string) {
  const interval = value.match(/^(\d{4}-\d{2}-\d{2}) ~ (\d{4}-\d{2}-\d{2})$/)
  if (interval && isCalendarDate(interval[1]) && isCalendarDate(interval[2]) && interval[1] <= interval[2]) {
    return `관측 기간 ${interval[1]} ~ ${interval[2]}`
  }
  if (isCalendarDate(value)) return `관측 거래일 ${value}`
  return `관측 ${formatKstTimestamp(value)}`
}

function LiveMatchCard({ match, daily, dailyAsOf, conditionChecks }: {
  match: KeywordSearchMatch; daily?: RiskCheckItem | null; dailyAsOf?: string | null; conditionChecks?: DailyConditionCheck[]
}) {
  return (
    <article className="keyword-match">
      <div className="keyword-match-heading"><strong>{match.name}</strong><span>{match.code} · {match.market || '시장 미확인'}</span></div>
      <div className="keyword-match-values">
        <span>현재가 {formatNumber(match.currentPrice, '원')}</span>
        <span>등락률 {formatNumber(match.changePct, '%', true)}</span>
        <span>거래량 {formatNumber(match.volume, '주')}</span>
        <span>거래대금 {formatNumber(match.tradingValueKrw, '원')}</span>
      </div>
      <p className="keyword-match-source">시세 출처 {observationSourceLabel(match.quoteSource, match.quoteEnvironment)} · 확인 시각 {formatKstTimestamp(match.quoteCheckedAt)}</p>
      <p className="keyword-match-source">시세 관측 시각 {formatKstTimestamp(match.observedAt)}</p>
      {match.sourceObservations && match.sourceObservations.length > 0 && (
        <ul className="keyword-match-evidence" aria-label={`${match.name} 공급자별 조회값`}>
          {match.sourceObservations.map((observation, index) => (
            <li key={`${observation.source}-${index}`}>
              <strong>{sourceLabel(observation.source)} · {environmentLabel(observation.environment)}</strong>
              <span>현재가 {formatNumber(observation.currentPrice, '원')} · 등락률 {formatNumber(observation.changePct, '%', true)} · 거래량 {formatNumber(observation.volume, '주')} · 거래대금 {formatNumber(observation.tradingValueKrw, '원')}</span>
              <span>조회 {formatKstTimestamp(observation.fetchedAt)} · 관측 {formatKstTimestamp(observation.observedAt)}</span>
            </li>
          ))}
        </ul>
      )}
      {match.evidence.length > 0 && (
        <ul className="keyword-match-evidence" aria-label={`${match.name} 조건 판정 근거`}>
          {match.evidence.map((evidence, index) => (
            <li key={index}>
              <strong>{evidence.condition}</strong>
              <span>실측 {evidence.observedValue ? `${evidence.observedValue}${evidence.unit ?? ''}` : '미확인'} · 출처 {observationSourceLabel(evidence.source, evidence.environment)}</span>
              {evidence.observedAt && <span>{formatEvidenceObservation(evidence.observedAt)}</span>}
              {evidence.fetchedAt && <span>근거 조회 시각 {formatKstTimestamp(evidence.fetchedAt)}</span>}
            </li>
          ))}
        </ul>
      )}
      <DailyConditionEvidence checks={conditionChecks} />
      {daily && <DailyEvidence item={daily} asOf={dailyAsOf ?? null} />}
    </article>
  )
}

function TranslationLimits({ issue, blocked = false, onEdit }: { issue: TranslationIssue; blocked?: boolean; onEdit?: () => void }) {
  const t = issue.translation
  const unresolved = [...new Set([...(t?.unsupported ?? []), ...(t?.unparsed ?? [])])]
  return (
    <section className="keyword-search-scope keyword-translation-limits" aria-label="일봉 조건 해석 상태" aria-live="polite">
      <h3>{blocked ? '일봉 조건 해석이 필요합니다' : '일봉 조건 보강 미완료'}</h3>
      <p>{blocked ? issue.message : '실데이터로 확인된 검색 결과를 표시합니다.'}</p>
      {!blocked && unresolved.length === 0 && <p>{issue.message}</p>}
      {unresolved.length > 0 && (
        <>
          <p>일봉으로 확인하지 못한 조건</p>
          <ul>{unresolved.map(term => <li key={term}>{term}</li>)}</ul>
        </>
      )}
      {blocked && t && t.conditions.length > 0 && (
        <>
          <p>해석된 조건식</p>
          <ul>{t.conditions.map((condition, index) => <li key={`${condition}-${index}`}>{condition}</li>)}</ul>
        </>
      )}
      {onEdit && <button className="keyword-edit-button" type="button" onClick={onEdit}>검색 조건 수정</button>}
    </section>
  )
}

function KeywordBody({ result: initialResult, upgrade }: { result: KeywordSearchResponse; upgrade?: SearchUpgrade }) {
  const enriched = upgrade?.status === 'done' && upgrade.mode === 'keyword' ? upgrade : null
  const result = enriched?.updatedResult ?? initialResult
  const coverage = getFlowCoverage(result)
  const flowUnconfirmed = coverage !== null && (coverage.pendingCount > 0 || coverage.unavailableCount > 0)
  const canUseFlowLabel = result.outcome !== 'UNSUPPORTED' && (flowUnconfirmed || result.outcome === 'EMPTY' || result.outcome === 'COMPLETE')
  const isNameLookup = fellBackToNameSearch(result)
  const isPartialMatch = result.outcome === 'PARTIAL' && result.unsupportedTerms.length > 0
  const matchTitle = isNameLookup ? '종목명 검색 결과' : isPartialMatch ? '확인한 조건의 후보' : '조건 일치 종목'
  const label = isNameLookup ? nameOutcomeLabel[result.outcome] : isPartialMatch ? '일부 조건만 확인' : canUseFlowLabel
    ? flowReadinessLabel(result, result.matches.length, enriched?.trackingError, enriched?.trackingExhausted) ?? outcomeLabel[result.outcome]
    : outcomeLabel[result.outcome]
  const emptyMessage = isNameLookup && result.outcome === 'EMPTY'
    ? '조회한 범위에서 해당 이름을 포함한 종목이 없습니다.' : outcomeMessage[result.outcome]
  const matchCountLabel = isNameLookup ? '종목명 일치' : isPartialMatch ? '확인한 조건에 일치' : '조건 일치'
  const showMatches = result.matches.length > 0 && (isNameLookup || isPartialMatch || canVerifyKeywordConditions(result))
  return (
    <>
      <div className="keyword-search-status" role="status">
        <strong>{label}</strong>
        <span>조회 시각 {formatKstTimestamp(result.fetchedAt)}</span>
      </div>
      {emptyMessage && <p className="keyword-search-empty">{emptyMessage}</p>}
      <FlowReadiness result={result} trackingError={enriched?.trackingError} exhausted={enriched?.trackingExhausted} />
      {result.providers && result.providers.length > 0 && (
        <section className="keyword-search-scope" aria-label="조회 출처와 상태">
          <h3>조건검색 데이터 출처</h3>
          {result.providers.map((provider, index) => (
            <div key={`${provider.source}-${index}`}>
              <p><strong>{sourceLabel(provider.source)} · {environmentLabel(provider.environment)} · {providerStatusLabel(provider.status)}</strong></p>
              {provider.scope && <p>{provider.scope}</p>}
              {providerCoverage(provider) && <p>{providerCoverage(provider)}</p>}
              <p>조회 결과 확인 {formatKstTimestamp(provider.checkedAt)}</p>
            </div>
          ))}
          {!getFlowCoverage(result) && result.providers.some(provider => provider.status === 'PENDING' || provider.status === 'QUEUED'
            || validCount(provider.pendingCount) && provider.pendingCount! > 0) && (
            <p>확인된 종목은 먼저 표시합니다. 추가 조회가 끝난 뒤 같은 조건으로 다시 검색해 주세요.</p>
          )}
        </section>
      )}
      <section className="keyword-search-scope" aria-label="검색 조건과 범위">
        <h3>적용한 조건</h3>
        {result.appliedConditions.length > 0
          ? <ul>{result.appliedConditions.map((condition, index) => <li key={index}>{condition}</li>)}</ul>
          : <p>적용한 조건이 없습니다.</p>}
        <p>검색 범위: {result.scope.label}</p>
        <p>시세 확인 {result.scope.examinedCount.toLocaleString('ko-KR')}개 · 시세 조건 통과 {result.scope.eligibleCount.toLocaleString('ko-KR')}개 · {matchCountLabel} {result.scope.matchedCount.toLocaleString('ko-KR')}개</p>
        {showMatches && result.matches.length < result.scope.matchedCount && (
          <p>{matchCountLabel} {result.scope.matchedCount.toLocaleString('ko-KR')}종목 중 {result.matches.length.toLocaleString('ko-KR')}종목 표시</p>
        )}
        {result.scope.truncated && <p className="keyword-search-caution">검색 범위 제한</p>}
      </section>
      {(result.unsupportedTerms.length > 0 || result.warnings.length > 0) && (
        <section className="keyword-search-warnings" aria-label="검색 제한과 확인 필요 사항">
          {result.unsupportedTerms.length > 0 && <p>적용하지 못한 조건: {result.unsupportedTerms.join(', ')}</p>}
          {result.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
        </section>
      )}
      {showMatches && (
        <section className="keyword-search-matches" aria-label={matchTitle}>
          <h3>{matchTitle}</h3>
          {result.matches.map(match => (
            <LiveMatchCard key={match.code} match={match} daily={enriched?.risk[match.code]} dailyAsOf={enriched?.riskAsOf} />
          ))}
        </section>
      )}
      {enriched?.backtest && enriched.translation && (
        <PastPerformance backtest={enriched.backtest} conditions={enriched.translation.conditions} basis={enriched.translation.realtime_query ? 'mixed' : 'live'} />
      )}
      {enriched?.translationIssue && <TranslationLimits issue={enriched.translationIssue} />}
      <p className="keyword-search-note">조회 시각과 시세 관측 시각은 다를 수 있습니다.</p>
    </>
  )
}

function EngineBody({ up }: { up: Extract<SearchUpgrade, { mode: 'engine' }> }) {
  const { translation: t, screen: s, realtime, combined, combinedExcluded } = up
  const live = realtime?.result ?? null
  const mixed = !!t.realtime_query
  const shown = mixed ? combined?.length ?? 0 : s.results.length
  const flowLabel = mixed ? flowReadinessLabel(live, shown, realtime?.trackingError, realtime?.trackingExhausted) : null
  const label = realtime?.error ? '수급 조건 조회 실패'
    : s.regime_blocked ? '현재 시장 국면에서 쓰지 않는 조건'
    : flowLabel ? flowLabel
    : mixed && live?.outcome === 'PARTIAL' ? `일부 자료 미확인 · 확인 범위에서 ${shown}종목 일치`
    : mixed && live?.scope.truncated ? `수급 조회 범위에서 ${shown}종목 일치`
    : shown > 0 ? (combined ? '검색 완료 · 수급과 일봉 조건 결합' : '검색 완료') : '조건 일치 0건'
  const notes = [
    ...(t.fallback_reason ? [t.fallback_reason] : []),
    ...t.warnings,
    ...t.unsupported.map(u => `적용하지 못한 조건: ${u}`),
    ...(t.unparsed.length ? [`이해하지 못한 단어: ${t.unparsed.join(', ')}`] : []),
    ...(s.regime_blocked ? [`현재 시장 국면(${s.regime.label})에서는 이 조건을 쓰지 않습니다. 검증 결과 이 국면에서 성과가 나빴습니다.`] : []),
    ...(!combined && s.excluded.length
      ? [`위험 신호로 제외: ${s.excluded.slice(0, 6).map(r => `${r.name ?? r.code}(${r.risk.flags.map(f => f.label).join('·')})`).join(', ')}${s.counts.guard_excluded > 6 ? ` 외 ${s.counts.guard_excluded - 6}개` : ''}`]
      : []),
    ...(combinedExcluded.length ? [`수급 조건은 맞지만 위험 신호로 제외: ${combinedExcluded.map(m => m.name).join(', ')}`] : []),
    ...(realtime?.error ? [`수급 조건(${realtime.query})을 실데이터로 조회하지 못했습니다: ${realtime.error}`] : []),
    ...(live?.unsupportedTerms ?? []).map(term => `수급 조건 미확인: ${term}`),
    ...(up.riskError ? [up.riskError] : []),
    ...(s.counts.unranked ? [`정렬 기준의 관측값이 없는 ${s.counts.unranked}종목은 순위에서 제외했습니다.`] : []),
    ...(live?.scope.truncated ? ['수급 검색 범위 제한: 조회한 범위의 확인된 종목만 결합했습니다.'] : []),
    ...(live?.warnings ?? []),
  ]
  return (
    <>
      <div className="keyword-search-status" role="status">
        <strong>{label}</strong>
        <span>일봉 {s.as_of} 확정 종가{live ? ` · 수급 조회 ${formatKstTimestamp(live.fetchedAt)}` : ''}</span>
      </div>
      <FlowReadiness result={live} trackingError={realtime?.trackingError} exhausted={realtime?.trackingExhausted} />
      <section className="keyword-search-scope" aria-label="검색 조건과 범위">
        <h3>적용한 조건</h3>
        <p>조건 해석 · {translationSourceLabels.get(t.source) ?? '출처 미확인'}</p>
        <ul>
          {s.conditions.map((condition, index) => <li key={`d-${index}`}>{condition}</li>)}
          {(live?.appliedConditions ?? []).map(c => <li key={`r-${c}`}>{/^결과\s+최대\s+\d+\s*종목$/.test(c) ? `수급 조회 ${c}` : c}</li>)}
        </ul>
        {mixed && <p>최종 결합 결과 최대 {s.strategy.top_n}종목</p>}
        {t.assumptions.map(a => <p key={a}>{a}</p>)}
        <p>일봉 검색 범위 {s.counts.universe.toLocaleString('ko-KR')}종목 · 조건 통과 {s.counts.passing.toLocaleString('ko-KR')}종목 · 위험 신호 제외 {s.counts.guard_excluded.toLocaleString('ko-KR')}종목{!mixed && ` · 표시 ${shown.toLocaleString('ko-KR')}종목`} · 시장 국면 {s.regime.label}</p>
        {live && !realtime?.error && <p>수급 조건: {live.scope.label} · 조건 일치 {live.scope.matchedCount.toLocaleString('ko-KR')}개 → 두 조건 모두 일치 {combined?.length ?? 0}개</p>}
      </section>
      {notes.length > 0 && (
        <section className="keyword-search-warnings" aria-label="검색 제한과 확인 필요 사항">
          {notes.map(n => <p key={n}>{n}</p>)}
        </section>
      )}
      {shown > 0 && (
        <section className="keyword-search-matches" aria-label="조건 일치 종목">
          <h3>조건 일치 종목</h3>
          {combined
            ? combined.map(c => c.live && <LiveMatchCard key={c.code} match={c.live} daily={c.daily} dailyAsOf={s.as_of} conditionChecks={c.conditionChecks} />)
            : s.results.map(r => <EngineMatchCard key={r.code} r={r} asOf={s.as_of} />)}
        </section>
      )}
      {up.backtest && (!mixed || !realtime?.error) && <PastPerformance backtest={up.backtest} conditions={s.conditions} basis={mixed ? 'mixed' : 'daily'} />}
      <p className="keyword-search-note">일봉 조건은 최근 확정 종가 기준입니다. 위험 등급과 변동 범위는 과거 통계이며 목표가가 아닙니다.</p>
    </>
  )
}

export function KeywordSearchPanel({ query, loading, error, result, onClose, onEdit, upgrade }: KeywordSearchPanelProps) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const [openedNameLookup, setOpenedNameLookup] = useState<KeywordSearchResponse | null>(null)
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    return () => { previousFocus?.focus() }
  }, [])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      // Keep keyboard focus inside the modal: Tab cycles through its own controls only.
      if (event.key === 'Tab') {
        const focusables = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? [])
        if (!focusables.length) return
        const i = focusables.indexOf(document.activeElement as HTMLElement)
        const next = event.shiftKey ? (i <= 0 ? focusables.length - 1 : i - 1) : (i === -1 || i === focusables.length - 1 ? 0 : i + 1)
        event.preventDefault()
        focusables[next].focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const engineLed = upgrade?.status === 'done' && upgrade.mode === 'engine' ? upgrade : null
  const upgrading = upgrade?.status === 'working' && !loading && result?.verificationMode !== 'KIS_RULES'
  const exactNameLookup = isExactNameLookup(result, query)
  const hasNameFallback = fellBackToNameSearch(result) && !exactNameLookup
  const nameFallbackOpen = hasNameFallback && openedNameLookup === result
  const showKeywordResult = result && !loading && (exactNameLookup || nameFallbackOpen
    || !hasNameFallback && (!upgrading || canVerifyKeywordConditions(result)))

  return (
    <div ref={dialogRef} className="maker-analysis-panel keyword-search-panel" role="dialog" aria-modal="true" aria-label="실데이터 조건검색">
      <div className="maker-analysis-sheet">
        <header>
          <div>
            <strong>실데이터 조건검색</strong>
            <span>{query}</span>
          </div>
          <button ref={closeRef} type="button" onClick={onClose}>닫기</button>
        </header>
        <div className="maker-analysis-body keyword-search-body">
          {loading && <div className="analysis-loading" role="status">실데이터를 조회하고 조건을 확인하고 있습니다.</div>}
          {upgrading && !exactNameLookup && (
            <div className="analysis-loading" role="status">일봉으로 확인할 수 있는 조건을 해석하고 있습니다.</div>
          )}
          {engineLed ? <EngineBody up={engineLed} /> : (
            <>
              {/* 엔진이 이어받을 수 있는 결과(미지원·조회 실패·종목명 대체)는 판단이 끝날 때까지 보류한다 */}
              {error && !upgrading && <div className="auth-error" role="alert">{error}</div>}
              {upgrade?.status === 'blocked' && <TranslationLimits issue={upgrade.issue} blocked onEdit={onEdit} />}
              {upgrade?.status === 'failed' && <div className="auth-error" role="alert">{upgrade.message}</div>}
              {hasNameFallback && !loading && !upgrading && (
                <button className="keyword-edit-button" type="button" aria-expanded={nameFallbackOpen}
                  onClick={() => setOpenedNameLookup(nameFallbackOpen ? null : result)}>
                  {nameFallbackOpen ? '종목명 검색 접기' : '종목명으로 검색'}
                </button>
              )}
              {showKeywordResult && <KeywordBody result={result} upgrade={upgrade} />}
              {onEdit && upgrade?.status !== 'blocked' && !upgrading && !loading
                && (result?.outcome === 'UNSUPPORTED' || !!result?.unsupportedTerms.length) && (
                <button className="keyword-edit-button" type="button" onClick={onEdit}>검색 조건 수정</button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
