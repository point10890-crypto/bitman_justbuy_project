import { formatWon, getSubscriptionPlan, SUBSCRIPTION_PLANS } from '../lib/subscriptionPlans'

export const origin = 'https://bitman-justbuy.pages.dev'
export const brand = 'BitMan 오늘 뭐사?'
export const monthly = getSubscriptionPlan('MONTHLY')
export const sixMonths = getSubscriptionPlan('SIX_MONTHS')
export const sixMonthSaving = monthly.price * sixMonths.months - sixMonths.price
export const monthlyAverage = sixMonths.price / sixMonths.months

export type PublicPage = {
  path: string
  title: string
  description: string
  modified: string
  published?: string
}

export const home = {
  modified: '2026-12-26',
  path: '/',
  title: 'BitMan 오늘 뭐사? 공식 홈 | 국내 주식 AI 조건검색 앱',
  description: '비트맨 오늘 뭐사?에서 외국인·기관 순매수와 거래대금을 문장으로 검색하고, 눌림목 반등 양봉을 찾는 기준과 포착 후 성과를 확인하세요. 무료 가입으로 홈을 미리 볼 수 있습니다.',
}

export const landing = {
  modified: '2026-12-26',
  path: '/landing',
  title: 'BitMan 오늘 뭐사? | 국내 주식 AI 조건검색과 종목 분석',
  description: '‘BitMan 오늘 뭐사?’는 국내 주식 조건검색 웹앱입니다. 단타·스윙·눌림목 반등·주도주·테마주·종가매매 후보를 찾고 시세, 수급, 공시와 AI 요약으로 포착 근거를 확인하세요.',
}

export const guideIndex = {
  path: '/guides/',
  title: 'BitMan 오늘 뭐사? 사용 가이드',
  description: '국내 주식 조건검색 예시부터 검출 근거, 전략별 기록과 성과 해석, 무료 미리보기와 구독 요금까지 궁금한 주제를 골라 보세요.',
  modified: '2026-12-26',
}

export const guides = {
  search: {
    published: '2026-12-14', modified: '2026-12-26',
    label: '조건검색 예시',
    path: '/guides/stock-screening',
    title: '국내 주식 조건검색, 어떤 문장으로 시작할까요?',
    description: 'BitMan에서 거래대금, 이동평균선, 외국인·기관 수급을 문장으로 검색하는 방법과 조건 일치 0건, 일부 확인, 조회 불가의 차이를 예시로 알아봅니다.',
  },
  modes: {
    published: '2026-12-14', modified: '2026-12-15',
    label: '검색 기준 비교',
    path: '/guides/screening-modes',
    title: '단타·스윙·눌림목 반등 등 여섯 가지 조건검색은 어떻게 다를까요?',
    description: '단타, 스윙, 눌림목 반등, 주도주, 테마주, 종가매매의 기준을 비교합니다. 급등 후 조정 폭과 반등률, 양봉 조건, 종가매매 TOP3의 관찰 후보를 확인하세요.',
  },
  evidence: {
    published: '2026-12-14', modified: '2026-12-15',
    label: '검출 근거',
    path: '/guides/stock-evidence',
    title: 'AI 종목 분석의 근거는 어디서 확인하나요?',
    description: 'BitMan 검출 근거에서 시세·수급의 출처와 기준 시각을 읽고, 전자공시 원문과 AI 해석을 구분하는 방법을 안내합니다.',
  },
  strategy: {
    published: '2026-12-26', modified: '2026-12-26',
    label: '전략별 기록',
    path: '/guides/strategy-history',
    title: '주식 조건검색에서 오늘 포착된 종목과 과거 재현 결과를 어떻게 구분하나요?',
    description: 'BitMan에서 8신호 장중 감시와 저장 자료 재현을 구분하고, 날짜별 검출 이력에서 최초 포착 시각과 기록이 없는 날을 확인하는 방법입니다.',
  },
  performance: {
    published: '2026-12-26', modified: '2026-12-26',
    label: '성과 해석',
    path: '/guides/performance',
    title: '종목 포착 뒤 성과 기록은 어떻게 읽나요?',
    description: 'BitMan 홈의 성과 요약과 기간별 성적표를 예시로 살펴봅니다. 조건검색 결과를 비교할 때 확인할 기준 가격과 검증 건수를 설명합니다.',
  },
  subscription: {
    published: '2026-12-26', modified: '2026-12-26',
    label: '가입과 요금',
    path: '/guides/subscription',
    title: 'BitMan 무료 가입으로 어디까지 볼 수 있나요? 구독 요금과 이용 기간',
    description: '무료 미리보기와 전체 분석의 차이, 1개월 ' + formatWon(monthly.price) + '과 6개월 ' + formatWon(sixMonths.price) + ' 이용권의 계좌이체 신청, 승인과 만료 기준을 확인하세요.',
  },
}

export const install = {
  modified: '2026-12-26',
  path: '/install',
  title: 'BitMan 앱 설치 · 실행 점검',
  description: 'Android Chrome과 iPhone Safari에서 별도 APK 없이 BitMan을 홈 화면에 추가하는 방법입니다.',
}

export const publicPages = [home, landing, guideIndex, ...Object.values(guides), install]

export const questions = [
  {
    question: '회원가입만 해도 종목을 볼 수 있나요?',
    answer: '가입은 무료입니다. 구독 이력이 없는 신규 회원은 홈에서 종목명과 가격을 가린 미리보기를 볼 수 있습니다. 전체 종목과 상세 분석은 이용권 승인 후 열립니다.',
  },
  {
    question: '이용권 가격과 결제 방식은 어떻게 되나요?',
    answer: SUBSCRIPTION_PLANS.map(plan => plan.label + ' ' + formatWon(plan.price)).join(', ')
      + '입니다. 플랜을 선택하고 입금 후 구독을 신청하면 관리자가 입금을 확인하고 승인합니다. 자동 결제는 없습니다.',
  },
  {
    question: '검색된 종목은 AI의 매수 추천인가요?',
    answer: '검색 결과는 관측 시점에 조건에 포착된 후보입니다. 일부 조건은 자료가 없어 확인하지 못할 수 있습니다. 원자료와 위험 요인을 함께 확인하세요. BitMan은 주문을 실행하거나 수익을 보장하지 않습니다.',
  },
]
