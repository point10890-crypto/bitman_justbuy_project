# BitMan 오늘 뭐사? 공개 검색과 AI 인용 설계

2026년 12월 15일 기준

## 목표와 공개 범위

국내 주식 조건검색을 처음 쓰는 사람이 검색 결과에서 자기 질문에 맞는 설명을 바로 열고 실제 제품에서 같은 기능을 찾을 수 있게 한다. 설명은 로그인이나 자바스크립트 없이 읽을 수 있어야 한다. [Google의 생성형 검색 안내](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide)에 맞춰 앱에만 있는 검색 예시, 판정 문구, 예외와 출처를 중심으로 구성한다.

| 이용자가 하는 질문 | 대표 문서 | 확인할 내용 |
| --- | --- | --- |
| 국내 주식 AI 조건검색 앱에서 무료로 어디까지 볼 수 있나? | [서비스 소개](https://bitman-justbuy.pages.dev/landing) | 여섯 가지 화면, 미리보기 범위, 이용권과 승인 절차 |
| 외국인·기관 수급이나 급등 후 눌림목을 어떻게 검색하나? | [문장으로 조건검색](https://bitman-justbuy.pages.dev/guides/stock-screening) | 앱의 입력 예시와 일부 확인, 0건, 자료 조회 실패의 차이 |
| 단타와 스윙은 무엇이 다른가? 종가매매 TOP3는 모두 같은 조건인가? | [검색 기준 비교](https://bitman-justbuy.pages.dev/guides/screening-modes) | 여섯 화면 비교, 눌림목 반등의 일봉 기준, 관찰·순위 후보와 이전 회차 해석 |
| AI가 제시한 근거는 어디에서 확인하나? | [근거 확인](https://bitman-justbuy.pages.dev/guides/stock-evidence) | 조건별 판정, 관측 시각, KIS와 DART 원자료 확인 |
| 아이폰이나 안드로이드에 어떻게 설치하나? | [앱 설치](https://bitman-justbuy.pages.dev/install) | 휴대폰 설치와 실행 점검 |

공유에는 위 대표 주소를 사용한다. 앱 시작 경로 `/`는 회원 상태에 따라 다른 화면을 연다. 공유용 서비스 소개 주소는 `/landing`이다. `production.bitman-justbuy.pages.dev`는 [미리보기 배포](https://developers.cloudflare.com/pages/configuration/preview-deployments/)로 색인 제외 헤더를 유지한다. 별도 도메인을 연결하면 대표 주소, robots의 사이트맵 주소, 설치 안내, 검증 스크립트를 함께 점검한다.

## 배포 구조

- `frontend/src/discovery/site.ts`의 공개 목록으로 사이트맵과 보조 문서 목록인 `llms.txt`를 만든다. 둘 다 회원용 주소와 API를 포함하지 않는다. 검색 결과 노출이나 AI 인용은 보장되지 않는다.
- `npm run build`는 Vite 빌드 후 `scripts/build-public.mjs`로 실제 소개 화면을 렌더링하고 가이드와 설치 HTML을 생성한다. [Cloudflare Pages의 HTML 주소 처리](https://developers.cloudflare.com/pages/configuration/serving-pages/)에 맞춰 확장자 없는 경로를 사용한다. 가이드는 회원용 번들을 실행하지 않으며 복사 버튼은 공식 주소만 복사한다.
- 페이지별 제목, 설명, 대표 주소, 링크 미리보기와 JSON-LD는 `PageHead.tsx`에서 생성한다. 소개 화면의 이용료와 구조화 데이터는 `subscriptionPlans.ts`를 공유한다. 설명이나 가격이 바뀌면 공개 문구와 실제 가입 흐름을 함께 검토한다.
- 서비스 워커는 앱, 설치 안내, 소개, 각 가이드의 캐시를 분리한다. 검색 관련 파일은 네트워크에서 직접 읽는다. 기본 앱 HTML에는 `noindex`를 붙인다. robots에서 수집을 막은 URL은 [검색기가 noindex를 읽지 못할 수 있다](https://developers.google.com/search/docs/crawling-indexing/block-indexing). 회원 데이터 접근은 기존 서버 인증과 권한 검사로 통제한다.
- 공개 문서는 일반 크롤러에 허용한다. [OAI-SearchBot](https://developers.openai.com/api/docs/bots)과 [PerplexityBot](https://docs.perplexity.ai/docs/resources/perplexity-crawlers)도 공통 규칙을 적용받는다. 검색 노출을 위해 모델 학습 설정을 변경하지 않는다. 수집이 보이지 않으면 CDN 차단 기록과 공식 크롤러 정보를 함께 확인한다.

## 검증과 운영

프론트엔드 디렉터리에서 `npm test`, `npm run build` 후 `npm run preview`로 빌드 산출물을 연다. `npm run check:geo -- http://127.0.0.1:4173`에 실제 미리보기 포트를 사용한다. HTTP 검사는 원본 응답의 본문, 제목, 대표 주소, JSON-LD와 사이트맵을 확인한다. 브라우저에서도 공개 링크, 회원가입, 로그인 전환과 모바일 폭을 확인한다.

배포 후 `npm run check:geo -- https://bitman-justbuy.pages.dev`와 `npm run check:geo -- https://production.bitman-justbuy.pages.dev`를 실행한다. 앱 번들 해시와 서비스 워커 버전을 빌드 결과와 대조한다. 외부 계정 등록, 검색 서비스 제출, 이용자 추적은 빌드나 검사 과정에서 실행하지 않는다.

## 성과 측정

1. 배포 기준일에 다섯 URL이 모두 열리는지 기록한다. [Google 사이트맵 안내](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap)에 따라 소유권이 확인된 Search Console에서 사이트맵 처리 오류와 실제 색인 수를 구분해 본다.
2. 7일과 28일 후 같은 기간 길이로 공개 URL별 검색 노출, 클릭, 클릭률을 비교한다. 브랜드명이 포함된 질의와 일반 조건검색 질의를 나눈다. 기록이 없으면 미측정으로 둔다.
3. 표의 질문을 같은 언어와 검색 옵션으로 반복해 답변의 출처 링크를 직접 확인한다. 서비스별 질문 수, 이름만 언급한 횟수, 공식 URL을 인용한 횟수, 잘못 알려진 가격이나 기능을 따로 기록한다. 인용률은 공식 링크를 인용한 답변 수를 전체 확인한 답변 수로 나눈다.
4. 기존에 수집 승인을 받은 집계 통계가 있을 때만 가이드에서 소개·가입으로 이어지는 방문을 비교한다. 회원 식별자, 검색한 종목, 개인별 투자 내역은 공개 분석에 사용하지 않는다. 질의별로 놓친 설명을 보완하고 검토한 문서만 갱신한다.
