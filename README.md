# 우리가족 여행지도 PoC

카카오맵 + Google Apps Script + Claude Haiku 5.5로 만드는 가족 여행 지도 PoC 소스입니다.
설계 배경과 검증 기준은 `docs/여행지도 개발 매뉴얼 v1.2.pdf`에 있습니다.

## v1.2 (2026-12-15): 장소 빼기

- 대시보드 › 장소 › **'지도에서 빼기'**: 출발 공항처럼 동선에 넣고 싶지 않은 장소를 뺌. 그 장소에 묶인 사진 반경(최소 `cluster_m`)을 시트 **'제외'** 탭에 기록하고, 그 안의 사진은 그 여행의 장소·동선 계산에서 뺌. 사진점은 지우지 않음
- 단축어를 다시 실행해도 빠진 채 유지. 여행 카드 아래 **'뺀 장소 n곳 되돌리기'**로 원래대로
- 빼거나 되돌린 뒤 남은 장소 이름·요약을 Claude로 다시 정리(약 1원)
- 적용: Code.gs 교체 → `setup` 한 번 실행('제외' 탭 생성) → 새 버전 배포 → 새 `web/index.html`(CONFIG 값 넣어서) GitHub에 교체

## 2026-12-15 수정

- 느린 길(12-9d) '텍스트'의 생성일이 ISO가 아니면(`2023. 7. 31. 오후 1:57`) 서버가 그 줄을 조용히 버려, 위치 없는 사진이 섞인 묶음이 통째로 빠지던 문제. 2,391장 공유 앨범에서 190장만 올라감 → 단축어 12-9d를 ISO 8601·시간 포함으로 바꾸자 1,692장
- 서버가 한국어 날짜 형식(`2023. 7. 31. 오후 1:57:23`, `2023년 7월 31일 오후 2:05`)도 읽어 ISO(+09:00)로 저장. 못 읽은 줄 수를 응답 `invalid`와 실행 기록 경고로 남김
- 단축어 안내 12-9d에 날짜 형식 지정 문구 추가(이전 안내에서 빠져 있었음)

## v1.1 (2026-12-14): 공유 앨범만 보기 + 이동 중 사진 거르기

- **'여행지도 올리기'가 그 여행의 공유 앨범만 봄**: 9번 '사진 찾기'에 '앨범이 [변수 albumName]' 조건. 8-1이 여행 이름(메뉴의 `title`)을 기본값으로 공유 앨범 이름을 묻고, 부부 중 한 사람만 실행하면 됨. 이 iOS의 앨범 조건에는 '매번 묻기'가 없지만 앨범 이름 텍스트 변수는 동작함(실행 확인). 앨범 조건이 없으면 내 보관함과 구독 중인 모든 공유 앨범이 함께 검색되어 다른 앨범 사진이 섞일 수 있었음
- **이동 중 사진 거르기**: 앞뒤 5분 안의 사진이 1km 이상, 시속 `max_speed_kmh`(설정 탭, 기본 150) 넘게 움직였으면 비행기·KTX로 보고 장소 계산에서 뺌. 0이면 끔. 응답에 뺀 사진 수(`moving`)를 함께 돌려줌
- 적용: Code.gs 교체 → `setup` 한 번 실행 → 새 버전 배포 → 단축어 9번에 앨범 조건 추가

## 2026-12-14 수정

- 서버 처리 중 예상 못 한 오류가 나도 오류 페이지 대신 JSON(`{"error": "서버 오류: …", "ask": []}`)으로 돌려줌. 단축어의 '리치 텍스트를 사전으로 변환할 수 없음' 오류를 막음
- 동시에 올릴 때 잠금을 30초까지 기다리고, 그래도 안 되면 `다른 올리기가 아직 진행 중` 오류를 돌려줌
- 단축어 12-10a: 묶음 요청 결과에 error가 있으면 알림으로 보여 주고 멈춤
- 적용: Code.gs 교체 → 새 버전 배포, 단축어에 12-10a 추가

## v1.0에서 바뀐 것 (2026-12-10, 장소 기준)

- **장소 기준을 시트 '설정' 탭에서 바꿈**: `cluster_m`(같은 장소로 묶는 반경, 기본 300), `min_photos`(최소 사진 수, 3), `min_stay_min`(또는 최소 머문 분, 20), `isolated_km`(외딴 사진 살리기 거리, 2·0이면 끔), v1.1부터 `max_speed_kmh`(이동 중 사진 거르기, 150·0이면 끔). 잘못된 값이면 기본값을 씀
- **외딴 사진 살리기**: 기준에 못 미친 1~2장 묶음이라도 다른 장소에서 `isolated_km` 이상 떨어져 있으면 장소로 남김. 그 근처의 다른 작은 묶음은 같은 장소로 합침
- 같은 사진 확인을 여행 안에서만 함(날짜가 겹치는 다른 여행에도 사진이 들어감)
- 적용: 새 `Code.gs` 붙여 넣기 → `setup` 한 번 실행(설정 탭에 4줄 추가) → 새 버전 배포. 이미 올린 여행은 '여행지도 올리기'를 다시 실행하면 새 기준으로 다시 묶임

## v0.9에서 바뀐 것 (2026-12-10, 4차)

- **'여행지도 올리기'가 사진을 200장씩 묶어 묶음마다 바로 서버로 보냄.** 묶음마다 빠른 길(목록째)/느린 길(그 묶음만 반복)을 고르고, 대표 사진 지명은 모아 두었다가 마지막에 `nameTrip` 한 번으로 보냄
- 이유: 단축어는 실행이 끝날 때까지 동작 결과를 들고 있어, 1,200장을 한 번에 다루면 결과가 쌓여 멈춤. 묶음마다 보내면 쌓이는 양이 묶음 하나 분량
- 서버 변경 없음(가짜 환경 시험: 1,203장 · 7묶음 · 장소 20곳 · 지명 조회 26번 · Claude 1회)
- 적용: `shortcuts/단축어 만들기.md`의 '이미 만든 단축어를 고치는 순서 (12월 10일 4차)'

## v0.7에서 바뀐 것 (2026-12-10, 2차)

- **사진 위치를 반복 없이 목록째 보냄(빠른 길)**: 사진 목록 전체에서 생성일·위도·경도 목록을 한 번에 뽑아 `times_text`, `lats_text`, `lngs_text`로 보내고, 서버가 같은 줄끼리 짝지음
- 위치 없는 사진이 섞여 사진 수와 위도 수가 다르면 가벼운 반복(동작 2개)으로 `points_text`를 만드는 느린 길로 감
- 서버는 위도·경도가 빈 줄과 0,0 좌표를 버림. 세 목록의 줄 수가 다르면 `줄 수가 다릅니다` 오류
- 적용: `shortcuts/단축어 만들기.md`의 '이미 만든 단축어를 고치는 순서 (12월 10일 2차)'
- 3차: 사진 1,200장에서 생성일을 한꺼번에 꺼내다 멈춰서, 생성일만 200장씩 나눠 꺼내도록 단축어를 바꿈(서버 변경 없음)

## v0.6에서 바뀐 것 (2026-12-10)

- **'여행지도 올리기'를 두 번에 나눠 보냄**: 사진마다 `번호|생성일|위도|경도`만 보내고(지명 조회 없음), 서버가 돌려준 장소별 대표 사진만 도시·이름을 조회해 `nameTrip`으로 보냄
- 이유: 도시·이름은 Apple 서버의 지명 조회(횟수 제한)라, 사진 1,200장마다 조회하면 몇 시간 걸리다 오류로 멈춤. 이제 장소 수만큼만 조회
- 적용: 새 `Code.gs` 붙여 넣기 → 새 버전 배포 → 단축어는 `shortcuts/단축어 만들기.md`의 '이미 만든 단축어를 고치는 순서'대로 3군데 수정. 예전 형식 단축어도 그대로 동작함

## v0.5에서 바뀐 것 (2026-12-09)

- **대시보드 새 화면**: 상단 앱 바(아이콘·앱 이름·한 줄 소개), 하단 탭 지도·여행·설정
- **여행 탭**: 여행 카드 목록, 검색·연도 필터, '지도에서 보기'로 지도 이동, 여행 수정·삭제
- **지도 탭**: 여행 고르면 경로와 장소 번호, 장소 이름·종류 고치기
- **설정 탭**: 앱 이름·소개·대표 색·아이콘(6종 또는 내 사진) 변경 → 홈 화면에 다시 추가하면 아이콘이 바뀜
- **단축어**: 사진 찾기 조건을 '촬영한 날짜' 대신 **'생성일'**로

### 이미 쓰고 있다면 (업데이트 순서)

1. Apps Script에 새 `Code.gs` 붙여 넣기 → 저장 → 함수 `setup` 한 번 실행('설정' 탭에 앱 설정 줄이 추가됨, 기존 데이터는 그대로)
2. 배포 › 배포 관리 › 연필 › 버전 '새 버전' › 배포
3. 새 `web/index.html`의 `CONFIG`에 웹 앱 URL과 카카오 JavaScript 키를 넣어 GitHub의 index.html 교체
4. 대시보드 › 설정 › 편집 키에 내 token 등록(수정·삭제용, 기기마다 한 번)
5. 단축어 '여행지도 올리기' 9번과 10-3의 '촬영한 날짜'를 '생성일'로 변경

## 폴더 구성

| 파일 | 넣는 곳 |
|---|---|
| `apps-script/Code.gs` | 구글 시트 › 확장 프로그램 › Apps Script 편집기의 Code.gs |
| `apps-script/appsscript.json` | 같은 프로젝트의 매니페스트 (프로젝트 설정 › '편집기에서 appsscript.json 매니페스트 파일 표시' 체크) |
| `web/index.html` | GitHub 공개 저장소의 루트 → GitHub Pages로 공개 |
| `shortcuts/단축어 만들기.md` | iPhone 단축어 앱에서 보고 따라 만들기 (단축어는 파일로 가져올 수 없어 직접 만듭니다) |
| `docs/` | 개발 매뉴얼 PDF |

## 바꿔 넣을 값

| 위치 | 자리 표시 | 넣을 값 |
|---|---|---|
| `web/index.html` 맨 아래 `CONFIG.KAKAO_KEY` | `JAVASCRIPT_KEY` | 카카오 앱의 JavaScript 키 (REST API 키 아님) |
| `web/index.html` 맨 아래 `CONFIG.API` | `DEPLOYMENT_ID` | 웹 앱 URL에서 `/s/`와 `/exec` 사이 값 (URL 전체를 붙여 넣어도 됨) |
| 단축어 | `API` | 웹 앱 URL 전체 (`https://script.google.com/macros/s/…/exec`) |
| 단축어 | `TOKEN` | 시트 '가족' 탭의 내 token |
| 가족 링크 | `VIEW_TOKEN` | `setup` 실행 로그에 나온 값 |
| 대시보드 › 설정 › 편집 키 | 내 token | 시트 '가족' 탭의 내 token (이 기기에만 저장) |

토큰은 저장소에 커밋하지 않습니다. 카카오 JavaScript 키와 웹 앱 주소는 공개 저장소에 있어도 됩니다
(키는 등록 도메인에서만 동작하고, 서버는 토큰 없이는 데이터를 주지 않습니다).

## 설치 순서 (약 1시간)

1. **카카오 디벨로퍼스**: 앱 생성 → [카카오맵] › [사용 설정] 상태 ON → 앱 키에서 JavaScript 키 복사
   → JavaScript SDK 도메인에 `https://깃허브ID.github.io`(경로 없이)와 테스트용 `http://localhost:8080` 등록
   - 무료 쿼터는 개발자 계정에서 처음 카카오맵을 켠 앱에만 붙습니다.
2. **구글 시트** 새로 만들기 → 확장 프로그램 › Apps Script → `Code.gs` 내용 붙여 넣기, `appsscript.json` 교체 → 저장
3. 함수 `setup` 실행 → 권한 허용 → 실행 로그의 `VIEW_TOKEN` 메모
4. 프로젝트 설정 › 스크립트 속성 › `ANTHROPIC_API_KEY` = Claude API 키 (가계부에서 쓰는 키를 함께 써도 됨)
5. 시트 '설정' 탭: `home_lat`, `home_lng`(집 좌표) 입력. '가족' 탭: 이름·색·token (`newToken` 실행 로그 값, 사람마다 다르게)
6. 함수 `testAi` 실행 → 로그에 places 2개와 summary가 나오면 Haiku 연결 성공
7. (선택) 함수 `seedSample` 실행 → '샘플 제주 여행'과 장소 5곳이 생겨 단축어 없이 지도 화면을 확인할 수 있음
8. 배포 › 새 배포 › 유형 '웹 앱' › 실행 사용자 '나', 액세스 '모든 사용자' → 웹 앱 URL 메모
9. 브라우저에서 `웹앱URL?action=trips&token=VIEW_TOKEN` 열어 JSON이 오는지 확인
10. `web/index.html` 맨 아래 `CONFIG`의 `JAVASCRIPT_KEY`, `DEPLOYMENT_ID`를 바꿔 GitHub 공개 저장소(예: `family-trip-map`) 루트에 올림
    → Settings › Pages › Branch `main`, 폴더 `/ (root)` → 1~2분 뒤 `https://깃허브ID.github.io/family-trip-map/` 열림
11. 가족 링크 `https://깃허브ID.github.io/family-trip-map/#t=VIEW_TOKEN`을 부부가 각자 Safari로 열고 공유 › 홈 화면에 추가
12. 대시보드 › 설정에서 앱 이름·아이콘을 고르고 저장, 편집 키(내 token) 등록 → 홈 화면 아이콘을 지우고 다시 추가
13. `shortcuts/단축어 만들기.md`를 보고 단축어 '여행 만들기', '여행지도 올리기'를 만듦

## 서버 API

| 요청 | 방식 | 보내는 값 | 받는 값 |
|---|---|---|---|
| `action=trips` | GET | token | trips[], places[], app{앱 설정}, members[{name, color}] (토큰 제외), excluded[{trip_id, lat, lng, radius_m, name}] |
| `action=me` | GET | token | name (가족 토큰일 때만, 편집 키 확인용) |
| `action=menu` | GET | token | menu{ "제목 (시작일)": {trip_id, title, start, end_next, start_ago, end_ago} } — *_ago는 오늘 0시 기준 며칠 전 |
| `createTrip` | POST JSON | token, title, start_date, end_date, album_url | trip_id |
| `uploadPoints` | POST JSON | token, trip_id, 그리고 times_text·lats_text·lngs_text(사진 순서대로 한 줄씩, 줄 번호 = 사진 번호) 또는 points_text(한 줄에 사진 하나: `번호\|생성일\|위도\|경도`, 예전 형식 `시각\|위도\|경도\|도시\|이름`도 받음). points_text가 있으면 그것을 씀 | added, skipped_home, invalid(시각을 못 읽은 줄 수), places, moving, ask(지명이 필요한 장소의 대표 사진 번호) |
| `excludePlace` | POST JSON | token, place_id | radius_m, places — 그 장소 반경을 '제외' 탭에 기록하고 다시 정리 |
| `restoreExcluded` | POST JSON | token, trip_id | restored, places — 그 여행의 뺀 장소를 모두 되돌림 |
| `nameTrip` | POST JSON | token, trip_id, names_text(한 줄에 하나: `위도\|경도\|도시\|이름`) | named, places — 이때 Claude로 이름·요약 정리 |
| `updateTrip` | POST JSON | token, trip_id, title, start_date, end_date, members, album_url | ok |
| `deleteTrip` | POST JSON | token, trip_id | 지운 여행·장소·사진점 수 (iPhone 사진·공유 앨범은 그대로) |
| `updatePlace` | POST JSON | token, place_id, name, kind | ok (name_source가 `사람`이 되어 다시 올려도 유지) |
| `updateSettings` | POST JSON | token, app_title, app_subtitle, app_icon(pin·plane·bag·mount·camera·compass), app_color(#RRGGBB), app_icon_img(180px 이미지, 45KB 이하) | ok, app |

읽기는 VIEW_TOKEN이나 가족 토큰, 쓰기는 가족 토큰만 받습니다.

### 터미널로 시험해 보기 (선택)

```bash
API="https://script.google.com/macros/s/DEPLOYMENT_ID/exec"
TOKEN="가족_탭의_내_token"

curl -L "$API?action=menu&token=$TOKEN"

curl -L -H "Content-Type: text/plain" \
  -d "{\"action\":\"createTrip\",\"token\":\"$TOKEN\",\"title\":\"테스트 여행\",\"start_date\":\"2026-05-01\",\"end_date\":\"2026-05-03\",\"album_url\":\"\"}" \
  "$API"
```

## 고칠 때

- Code.gs를 고친 뒤에는 배포 › 배포 관리 › 연필 › 버전 '새 버전' › 배포. URL은 그대로 유지됩니다.
- 장소 이름은 대시보드에서 장소 › '이름 고치기'로 바꿉니다(시트 '장소' 탭에서 `name`을 바꾸고 `name_source`를 `사람`으로 둬도 같음). 다시 올려도 유지됩니다.
- 여행 날짜를 바꿨다면 단축어 '여행지도 올리기'를 다시 실행해 장소를 새로 만듭니다.
- 홈 화면 아이콘·이름은 '홈 화면에 추가'할 때 정해집니다. 설정을 바꾼 뒤 기존 아이콘을 지우고 Safari에서 다시 추가합니다.
- 앱 설정은 시트 '설정' 탭의 `app_title`, `app_subtitle`, `app_icon`, `app_color`, `app_icon_img` 줄에 저장됩니다.
- AI를 끄려면 '설정' 탭 `ai`를 `off`로. iPhone 지명으로 표시됩니다.
- 규칙 값(묶는 반경 300m, 최소 사진 3장, 최소 20분)은 Code.gs 맨 위 상수에서 바꿉니다.

## 지켜야 할 것

- 카카오 로컬 API(주소 변환) 결과는 화면에만 보여 주고 시트에 저장하지 않습니다(카카오맵 API 데이터 저장 금지 정책).
- 지도 화면은 Apps Script가 아니라 GitHub Pages에서 엽니다. Apps Script 화면은 구글이 정하는 googleusercontent 하위 주소에서 실행되어 카카오 도메인 등록이 고정되지 않습니다.
- SDK는 `dapi.kakao.com` 공식 주소로만 불러옵니다.
