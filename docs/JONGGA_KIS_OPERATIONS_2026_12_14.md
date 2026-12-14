# 종가매매 수집과 AI 분석 점검

## 종가매매

한국 시간 기준 거래일 14시 41분, 46분, 51분에 전용 스케줄러가 동작한다. 마지막 회차가 정상 완료되고 표시할 종목이 3개면 복구를 생략한다. 부분 완료 또는 후보 부족이면 14시 53분에 새 기준 시각으로 한 번 더 확인한다. 복구 회차는 이전 회차의 가격을 섞지 않는다.

- 거래대금, 외국인 순매수, 거래량, 상승률 순위를 합쳐 중복을 제거한다. 종목코드 다섯 번째 자리에 영문 대문자가 들어가는 국내 주식을 허용한다. 명확히 식별한 ETF·ETN·스팩은 주식 후보에서 제외한다.
- 1회 조회 예산은 60초, 검증 상한은 32개다. KIS 호출 간격과 시간 제한은 기존 공용 클라이언트가 관리한다.
- 거래대금과 당일 고가는 KRX 일봉에서 가져온다. 진행 중인 분은 제외하고 직전 20개 완료 분봉을 검사한다. 기본 분봉이 부족하면 같은 거래일과 기준 시각으로 [KIS 일별 분봉](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/inquire_time_dailychartprice/inquire_time_dailychartprice.py)을 한 번 더 요청한다. 가상 체결과 이전 날짜는 받지 않는다.
- 확인된 분봉의 거래량이 0이면 해당 종목은 유동성 조건에서 탈락한다. 시각·가격·거래량 누락, 중복, 출처 간 불일치는 미확인으로 남긴다. 자료가 부족하면 종목을 임의로 만들어 채우지 않는다.

운영 로그에서 `[JonggaPreclose]`의 `started`, `cutoff`, `recovery`를 확인한다. `rankings`는 순위별 상태, `zeroVolumeCandidates`는 무거래로 제외한 수, `missingObservations`는 관측하지 못한 수, `unknownJudgements`는 측정했지만 판정하지 못한 수다. `budgetStopped`와 `evidenceLimited`는 각각 시간 및 후보 상한을 뜻한다. `KIS cutoff`가 붙은 로그의 `result`와 `history`로 보강 성공 여부와 20거래일 자료 상태를 확인한다.

장 마감 후에 조회한 일봉에는 장중 결정 시각 이후의 가격과 거래대금이 들어갈 수 있다. 사후 검사는 응답 형식과 판정 로직 검증에 한정하고 운영 스냅샷과 성과 기록을 수정하지 않는다.

## Grok과 Gemini

Grok은 미니PC의 BitMan 서비스 설정인 `backend/.env`의 `XAI_API_KEY`를 사용한다. 이 변수가 없을 때는 `GROK_API_KEY`도 인식한다. 빈 값을 넣은 기본 키와 별칭을 함께 사용하지 않는다. 키는 이 프로젝트 전용으로 관리하며 저장소, 명령줄 인수, 로그에 넣지 않는다.

키 설정 변경 후 API를 재시작하면 [공개 상태 확인](https://api.bit-man.net/api/health)의 `agents.grok.available`에서 설정 인식 여부를 확인할 수 있다. 실제 응답은 `[Orchestrator]`의 공급자별 완료 로그에서 확인한다. 등록된 키가 없거나 Grok 응답이 실패하면 설정된 Gemini가 해당 분석을 한 번 대신한다. Grok이 정상 응답하면 Gemini에 중복 요청하지 않는다. 실제 호출된 공급자의 사용료가 발생할 수 있다. 종가매매의 KIS 수집과 판정은 이 경로와 독립적이다.
