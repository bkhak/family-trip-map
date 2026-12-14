/**
 * 우리가족 여행지도 — PoC 서버 (Google Apps Script)
 * 시트 탭: 여행, 장소, 사진점, 가족, 설정  (setup() 한 번 실행으로 생성)
 * 스크립트 속성: VIEW_TOKEN(setup이 만듦), ANTHROPIC_API_KEY(직접 입력), KAKAO_REST_KEY(장소 이름 조회, 직접 입력)
 * 배포: 웹 앱 · 실행 사용자 '나' · 액세스 '모든 사용자'
 */
const MODEL = 'claude-haiku-5-5';   // PoC는 저가 모델 하나로 고정
const CLUSTER_M = 300;              // 같은 장소로 묶는 반경(m)
const MIN_PHOTOS = 3;               // 장소 핀이 되는 최소 사진 수
const MIN_STAY_MIN = 20;            // 또는 최소 머문 시간(분)
const ISOLATED_KM = 2;              // 다른 장소에서 이만큼(km) 떨어진 외딴 사진은 1~2장이어도 장소로(0이면 끔)
const MAX_SPEED_KMH = 150;          // 이보다 빨리 움직이며 찍힌 사진(비행기·KTX 등)은 장소 계산에서 뺌(0이면 끔)
const MOVE_WINDOW_MIN = 5;          // 이동 속도를 잴 때 앞뒤로 볼 시간(분)
// 위 다섯 값은 기본값이고, 시트 '설정' 탭의 cluster_m, min_photos, min_stay_min, isolated_km, max_speed_kmh 줄을 바꾸면 그 값을 쓴다.
const RULE_DEFAULTS = { cluster_m: '300', min_photos: '3', min_stay_min: '20', isolated_km: '2', max_speed_kmh: '150' };
const NAME_M = 120;                 // 대표 사진의 지명을 같이 붙일 반경(m)
// 장소 이름: 카카오 로컬 API로 장소 중심 주변의 실제 장소(관광명소·문화시설·숙박·음식점·카페)를 찾아 후보로 쓴다.
const POI_M = 250;                  // 주변 후보를 찾는 기본 반경(m). 사진이 넓게 퍼진 장소는 그 범위만큼(최대 POI_MAX_M) 넓힘
const POI_MAX_M = 600;
const POI_NAME_M = 150;             // AI 없이도 이름으로 바로 쓸 만큼 가까운 후보(m)
const POI_SEND = 8;                 // 장소마다 Claude에게 보낼 후보 수
const POI_CATS = ['AT4', 'CT1', 'AD5', 'FD6', 'CE7'];   // 관광명소, 문화시설, 숙박, 음식점, 카페
const CAT_KIND = { AT4: '관광지', CT1: '체험', AD5: '숙소', FD6: '식당', CE7: '카페' };
const KINDS = ['숙소', '식당', '카페', '관광지', '자연', '체험', '쇼핑', '기타'];
const ICONS = ['pin', 'plane', 'bag', 'mount', 'camera', 'compass'];   // 대시보드 아이콘 종류
const APP_DEFAULTS = {               // 대시보드 상단 제목·아이콘 (설정 탭에서 바꿈)
  app_title: '우리가족 여행지도', app_subtitle: '함께 다녀온 곳을 한 장의 지도에',
  app_icon: 'pin', app_color: '#ff4a1c', app_icon_img: ''
};
const ICLOUD = /^https:\/\/([a-z0-9-]+\.)*icloud\.com\//i;

const SCHEMA = {
  '여행':  ['trip_id', 'title', 'start_date', 'end_date', 'members', 'album_url',
            'center_lat', 'center_lng', 'summary', 'created_by', 'updated_at'],
  '장소':  ['place_id', 'trip_id', 'seq', 'name', 'kind', 'lat', 'lng',
            'arrive', 'leave', 'photos', 'name_source'],
  '사진점': ['key', 'trip_id', 'taken_at', 'lat', 'lng', 'city', 'label', 'member'],
  '가족':  ['name', 'color', 'token'],
  '설정':  ['key', 'value'],
  '제외':  ['trip_id', 'lat', 'lng', 'radius_m', 'name', 'created_by', 'created_at']   // 대시보드에서 뺀 장소(그 반경 안 사진은 동선에서 뺌)
};

const ss = () => SpreadsheetApp.getActive();
const prop = k => PropertiesService.getScriptProperties().getProperty(k);

/* ---------- 1. 처음 한 번: 시트와 토큰 만들기 ---------- */
function setup() {
  Object.entries(SCHEMA).forEach(([name, head]) => {
    const sh = ss().getSheetByName(name) || ss().insertSheet(name);
    sh.getRange('A:Z').setNumberFormat('@');              // 날짜·좌표를 글자 그대로 보관
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  const set = ss().getSheetByName('설정');
  if (set.getLastRow() < 2) {
    set.getRange(2, 1, 4, 2).setValues([
      ['home_lat', ''], ['home_lng', ''], ['home_radius_m', '1000'], ['ai', 'on']
    ]);
  }
  const have = new Set(rows_('설정').map(r => r.key));      // 대시보드 설정 기본값(없을 때만)
  Object.entries(APP_DEFAULTS).forEach(([k, v]) => { if (!have.has(k)) set.appendRow([k, v]); });
  Object.entries(RULE_DEFAULTS).forEach(([k, v]) => { if (!have.has(k)) set.appendRow([k, v]); });   // 장소 기준
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('VIEW_TOKEN')) props.setProperty('VIEW_TOKEN', Utilities.getUuid());
  Logger.log('VIEW_TOKEN = ' + props.getProperty('VIEW_TOKEN'));
}
function newToken() { Logger.log(Utilities.getUuid()); }   // 가족 탭 token 칸에 넣을 값 만들기

/* ---------- 2. 읽기 (지도 화면·단축어) ---------- */
function doGet(e) {
  const p = e.parameter || {};
  if (p.token !== prop('VIEW_TOKEN') && !memberByToken_(p.token)) {
    return json_({ error: 'unauthorized' });
  }
  if (p.action === 'trips') {                             // 대시보드용 (토큰 값은 보내지 않음)
    return json_({
      trips: rows_('여행'), places: rows_('장소'), app: appSettings_(), excluded: zones_(),
      members: rows_('가족').map(m => ({ name: m.name, color: m.color }))
    });
  }
  if (p.action === 'me') {                                // 대시보드 편집 키 확인
    const m = memberByToken_(p.token);
    return json_(m ? { name: m.name } : { error: '가족 토큰이 아닙니다' });
  }
  if (p.action === 'menu') {                              // 단축어 여행 선택용
    const menu = {};
    rows_('여행').forEach(t => {
      menu[`${t.title} (${day_(t.start_date)})`] = {
        trip_id: t.trip_id,
        title: String(t.title),                            // 공유 앨범 이름 기본값(여행 이름과 같게 만들면 그대로 씀)
        start: day_(t.start_date) + 'T00:00:00+09:00',
        end_next: nextDay_(t.end_date) + 'T00:00:00+09:00',
        start_ago: daysAgo_(day_(t.start_date)),          // 오늘 0시에서 며칠 전이 시작일 0시인지
        end_ago: daysAgo_(nextDay_(t.end_date))           // 오늘 0시에서 며칠 전이 종료일 다음 날 0시인지
      };
    });
    return json_({ menu });
  }
  return json_({ ok: true });
}

/* ---------- 3. 쓰기 (단축어·대시보드, 가족 토큰 필요) ---------- */
function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ error: 'bad json' }); }
  const member = memberByToken_(body.token);
  if (!member) return json_({ error: 'unauthorized' });
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {                             // 부부가 동시에 올려도 순서대로(30초까지 기다림)
    return json_({ error: '다른 올리기가 아직 진행 중입니다. 잠시 뒤 다시 실행하세요.' });
  }
  try {
    if (body.action === 'createTrip') return json_(createTrip_(body, member));
    if (body.action === 'uploadPoints') return json_(uploadPoints_(body, member));
    if (body.action === 'nameTrip') return json_(nameTrip_(body));
    if (body.action === 'excludePlace') return json_(excludePlace_(body, member));
    if (body.action === 'restoreExcluded') return json_(restoreExcluded_(body));
    if (body.action === 'updateTrip') return json_(updateTrip_(body));
    if (body.action === 'deleteTrip') return json_(deleteTrip_(body));
    if (body.action === 'updatePlace') return json_(updatePlace_(body));
    if (body.action === 'updateSettings') return json_(updateSettings_(body));
    return json_({ error: 'unknown action' });
  } catch (err) {                                         // 예상 못 한 오류도 JSON으로 돌려줘 단축어가 읽을 수 있게
    console.error(body.action + ' 실패: ' + (err && err.stack || err));
    return json_({ error: '서버 오류: ' + (err && err.message || err), ask: [], places: 0 });
  } finally {
    lock.releaseLock();
  }
}

function createTrip_(b, member) {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(b.start_date) || !day.test(b.end_date)) return { error: '날짜는 YYYY-MM-DD' };
  const url = String(b.album_url || '').trim();
  if (url && !ICLOUD.test(url)) return { error: 'iCloud 공유 앨범 링크가 아닙니다' };
  const id = 'T' + b.start_date.replace(/-/g, '') + '-' + Utilities.getUuid().slice(0, 4);
  ss().getSheetByName('여행').appendRow([id, b.title, b.start_date, b.end_date,
    b.members || member.name, url, '', '', '', member.name, now_()]);
  return { ok: true, trip_id: id };
}

/* ---------- 대시보드: 여행 수정·삭제, 장소 이름, 앱 설정 ---------- */
function updateTrip_(b) {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const title = String(b.title || '').trim().slice(0, 40);
  if (!title) return { error: '여행 이름을 입력하세요' };
  if (!day.test(b.start_date) || !day.test(b.end_date)) return { error: '날짜는 YYYY-MM-DD' };
  if (b.end_date < b.start_date) return { error: '종료일이 시작일보다 빠릅니다' };
  const url = String(b.album_url || '').trim();
  if (url && !ICLOUD.test(url)) return { error: 'iCloud 공유 앨범 링크가 아닙니다' };
  const sh = ss().getSheetByName('여행');
  const row = findRow_(sh, b.trip_id);
  if (!row) return { error: '여행을 찾을 수 없습니다' };
  sh.getRange(row, 2, 1, 5).setValues([[title, b.start_date, b.end_date, String(b.members || '').slice(0, 40), url]]);
  sh.getRange(row, 11).setValue(now_());
  return { ok: true };
}

function deleteTrip_(b) {                                 // 여행·장소·사진점을 함께 지움
  const id = String(b.trip_id || '');
  if (!id || !findRow_(ss().getSheetByName('여행'), id)) return { error: '여행을 찾을 수 없습니다' };
  const removed = {};
  [['여행', 0], ['장소', 1], ['사진점', 1], ['제외', 0]].forEach(([name, col]) => {
    if (ss().getSheetByName(name)) removed[name] = keepRows_(name, r => String(r[col]) !== id);
  });
  return { ok: true, removed };
}

// 뺀 장소 목록('제외' 탭). 탭이 아직 없으면(=setup 전) 빈 목록
function zones_(tripId) {
  if (!ss().getSheetByName('제외')) return [];
  return rows_('제외').filter(z => z.trip_id && (!tripId || z.trip_id === tripId))
    .map(z => ({ trip_id: z.trip_id, lat: Number(z.lat), lng: Number(z.lng), radius_m: Number(z.radius_m), name: String(z.name || '') }));
}
const inZone_ = (p, zones) => zones.some(z => dist_(Number(p.lat), Number(p.lng), z.lat, z.lng) <= z.radius_m);

// 장소 하나를 그 여행의 동선에서 뺀다: 그 장소 사진들이 들어가는 반경을 '제외' 탭에 기록하고 다시 묶는다.
// 사진점은 지우지 않으므로 '뺀 장소 되돌리기'로 되돌릴 수 있고, 단축어를 다시 실행해도 빠진 채로 있다.
function excludePlace_(b, member) {
  const pl = rows_('장소').find(p => p.place_id === b.place_id);
  if (!pl) return { error: '장소를 찾을 수 없습니다' };
  if (!ss().getSheetByName('제외')) return { error: "시트에 '제외' 탭이 없습니다. Apps Script에서 setup을 한 번 실행하세요." };
  const R = rules_();
  const zones = zones_(pl.trip_id);
  const pts = rows_('사진점').filter(p => p.trip_id === pl.trip_id && !inZone_(p, zones));
  const groups = cluster_(pts.slice(), R);
  const lat = Number(pl.lat), lng = Number(pl.lng);
  const g = groups.slice().sort((a, c) => dist_(lat, lng, a.lat, a.lng) - dist_(lat, lng, c.lat, c.lng))[0];
  const byKey = Object.fromEntries(pts.map(p => [p.key, p]));
  let radius = R.cluster_m;
  if (g && dist_(lat, lng, g.lat, g.lng) < R.cluster_m) {     // 같은 장소 반경(cluster_m)과, 그 장소에 묶인 가장 먼 사진 + 50m 중 큰 값
    radius = Math.max(R.cluster_m, ...g.keys.map(k => byKey[k] ? dist_(g.lat, g.lng, Number(byKey[k].lat), Number(byKey[k].lng)) : 0).map(d => Math.ceil(d + 50)));
  }
  const cLat = g ? g.lat : lat, cLng = g ? g.lng : lng;
  ss().getSheetByName('제외').appendRow([pl.trip_id, cLat.toFixed(6), cLng.toFixed(6), String(radius), pl.name, member.name, now_()]);
  const r = rebuildTrip_(pl.trip_id, { ai: true });
  return { ok: true, radius_m: radius, places: r.places };
}

function restoreExcluded_(b) {                            // 그 여행에서 뺀 장소를 모두 되돌림
  if (!rows_('여행').some(t => t.trip_id === b.trip_id)) return { error: '여행을 찾을 수 없습니다' };
  let restored = 0;
  if (ss().getSheetByName('제외')) {
    const before = zones_(b.trip_id).length;
    keepRows_('제외', r => String(r[0]) !== b.trip_id);
    restored = before;
  }
  const r = rebuildTrip_(b.trip_id, { ai: true });
  return { ok: true, restored, places: r.places };
}

function updatePlace_(b) {                                // 사람이 고친 이름은 다시 올려도 유지
  const sh = ss().getSheetByName('장소');
  const row = findRow_(sh, b.place_id);
  if (!row) return { error: '장소를 찾을 수 없습니다' };
  const name = String(b.name || '').trim().slice(0, 30);
  if (!name) return { error: '장소 이름을 입력하세요' };
  sh.getRange(row, 4, 1, 2).setValues([[name, KINDS.includes(b.kind) ? b.kind : '기타']]);
  sh.getRange(row, 11).setValue('사람');
  return { ok: true };
}

function appSettings_() {
  const s = settings_(), out = {};
  Object.keys(APP_DEFAULTS).forEach(k => { out[k] = k in s ? String(s[k]) : APP_DEFAULTS[k]; });
  return out;
}

function updateSettings_(b) {
  const v = {};
  if ('app_title' in b) {
    v.app_title = String(b.app_title).trim().slice(0, 24);
    if (!v.app_title) return { error: '앱 이름을 입력하세요' };
  }
  if ('app_subtitle' in b) v.app_subtitle = String(b.app_subtitle).trim().slice(0, 40);
  if ('app_icon' in b) {
    if (!ICONS.includes(b.app_icon)) return { error: '아이콘 종류가 올바르지 않습니다' };
    v.app_icon = b.app_icon;
  }
  if ('app_color' in b) {
    if (!/^#[0-9a-f]{6}$/i.test(b.app_color)) return { error: '색 형식이 올바르지 않습니다' };
    v.app_color = b.app_color;
  }
  if ('app_icon_img' in b) {                              // 직접 올린 아이콘(작은 JPEG/PNG)
    const img = String(b.app_icon_img || '');
    if (img && (!/^data:image\/(png|jpeg);base64,/.test(img) || img.length > 45000)) {
      return { error: '아이콘 이미지가 너무 크거나 형식이 다릅니다' };
    }
    v.app_icon_img = img;
  }
  const sh = ss().getSheetByName('설정');
  Object.entries(v).forEach(([k, val]) => {
    const row = findRow_(sh, k);
    if (row) sh.getRange(row, 2).setValue(val); else sh.appendRow([k, val]);
  });
  return { ok: true, app: appSettings_() };
}

function uploadPoints_(b, member) {
  const trip = rows_('여행').find(t => t.trip_id === b.trip_id);
  if (!trip) return { error: '여행을 찾을 수 없습니다' };
  const set = settings_();
  const homeLat = Number(set.home_lat), homeLng = Number(set.home_lng);
  const radius = Number(set.home_radius_m || 1000);
  const seen = new Set(rows_('사진점').filter(p => p.trip_id === b.trip_id).map(p => p.key));   // 같은 여행 안에서만 중복 확인
  const add = [];
  const idxByKey = {};                                    // 이번에 보낸 사진 번호(단축어 '반복 인덱스')
  let skippedHome = 0, invalid = 0;
  const bad = [];
  const lists = [b.times_text, b.lats_text, b.lngs_text].map(lines_);
  if (!String(b.points_text || '').trim() && lists.some(l => l.length) &&
      (lists[0].length !== lists[1].length || lists[1].length !== lists[2].length)) {
    return { error: `줄 수가 다릅니다 (시각 ${lists[0].length}, 위도 ${lists[1].length}, 경도 ${lists[2].length})` };
  }
  const pts = parsePoints_(b, lists);

  pts.forEach(p => {
    const lat = Number(p.lat), lng = Number(p.lng), t = normTime_(p.t);
    if (String(p.lat ?? '').trim() === '' || String(p.lng ?? '').trim() === '') return;   // 위치 없는 사진
    if (!t) { invalid++; if (bad.length < 3) bad.push(String(p.t)); return; }              // 시각을 못 읽은 줄
    if (!isFinite(lat) || !isFinite(lng) || (lat === 0 && lng === 0)) return;
    if (homeLat && dist_(lat, lng, homeLat, homeLng) < radius) { skippedHome++; return; }
    const key = t + '|' + lat.toFixed(4) + '|' + lng.toFixed(4);   // 같은 사진은 한 번만
    if (p.idx && !idxByKey[key]) idxByKey[key] = p.idx;
    if (seen.has(key)) return;
    seen.add(key);
    add.push([key, b.trip_id, t, lat, lng, p.city || '', p.name || '', member.name]);
  });

  const sh = ss().getSheetByName('사진점');
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, add[0].length).setValues(add);

  // 예전 형식(사진마다 도시·이름을 붙여 보냄)은 여기서 바로 AI 정리까지 끝낸다.
  // 새 형식(번호|생성일|위도|경도)은 지명이 없는 장소의 대표 사진 번호(ask)만 돌려주고,
  // 단축어가 그 사진들만 지명을 조회해 nameTrip으로 보내면 그때 AI로 정리한다.
  if (invalid) console.warn(`시각을 못 읽은 줄 ${invalid}개 (예: ${bad.join(' / ')})`);
  const legacy = !pts.some(p => p.idx);
  const r = rebuildTrip_(b.trip_id, { ai: legacy, idxByKey });
  return { ok: true, added: add.length, skipped_home: skippedHome, invalid, places: r.places, moving: r.moving, ask: legacy ? [] : r.ask };
}

// 대표 사진의 지명(위도|경도|도시|이름 한 줄씩)을 받아 근처 사진점에 붙이고, AI로 이름·요약을 정리한다.
function nameTrip_(b) {
  const trip = rows_('여행').find(t => t.trip_id === b.trip_id);
  if (!trip) return { error: '여행을 찾을 수 없습니다' };
  const names = String(b.names_text || '').split(/\r?\n/).map(line => {
    const [lat, lng, city, ...name] = line.split('|');
    return { lat: Number(lat), lng: Number(lng), city: (city || '').trim(), name: name.join('|').trim() };
  }).filter(n => isFinite(n.lat) && isFinite(n.lng) && n.lat !== 0 && (n.city || n.name));

  let named = 0;
  const sh = ss().getSheetByName('사진점');
  const n = sh.getLastRow() - 1;
  if (names.length && n > 0) {
    const all = sh.getRange(2, 1, n, 7).getValues();      // key, trip_id, taken_at, lat, lng, city, label
    const cols = all.map(r => [r[5], r[6]]);
    all.forEach((r, i) => {
      if (r[1] !== b.trip_id || r[5] || r[6]) return;     // 이미 지명이 있는 사진은 그대로
      const hit = names.find(x => dist_(Number(r[3]), Number(r[4]), x.lat, x.lng) <= NAME_M);
      if (hit) { cols[i] = [hit.city, hit.name]; named++; }
    });
    if (named) sh.getRange(2, 6, n, 2).setValues(cols);
  }
  const r = rebuildTrip_(b.trip_id, { ai: true });
  return { ok: true, named, places: r.places, moving: r.moving };
}

// 단축어는 빠른 길에서 times_text·lats_text·lngs_text(사진 순서대로 한 줄씩)를, 느린 길에서 points_text
// (한 줄에 사진 하나: 번호|생성일|위도|경도)를 보낸다. 예전 형식(시각|위도|경도|도시|이름)도 받는다.
// 단축어의 JSON 본문에 목록을 중첩하면 오류가 잦아 글자 한 덩어리로 받는다. points 배열도 받는다.
function parsePoints_(b, lists) {
  if (Array.isArray(b.points)) return b.points;
  if (!String(b.points_text || '').trim() && lists && lists[0].length) {
    // 빠른 길: 생성일·위도·경도 목록을 각각 한 덩어리로 받아 같은 줄끼리 짝짓는다. 번호 = 줄 번호(사진 순서)
    return lists[0].map((t, i) => ({ idx: i + 1, t: t.trim(), lat: lists[1][i].trim(), lng: lists[2][i].trim(), city: '', name: '' }));
  }
  return String(b.points_text || '').split(/\r?\n/).map(line => {
    const f = line.split('|').map(x => x.trim());
    if (/^\d+$/.test(f[0]) && f.length >= 4) {            // 새 형식: 번호|생성일|위도|경도
      return { idx: Number(f[0]), t: f[1], lat: f[2], lng: f[3], city: f[4] || '', name: f.slice(5).join('|') };
    }
    const [t, lat, lng, city, ...name] = f;               // 예전 형식: 시각|위도|경도|도시|이름
    return { t: t || '', lat, lng, city: city || '', name: name.join('|') };
  }).filter(p => p.t);
}

/* ---------- 4. 장소 묶기 → 이름 정리 → 시트 반영 ---------- */
// 장소 기준: 시트 '설정' 탭 값(잘못된 값이면 기본값)
function rules_() {
  const s = settings_();
  const num = (k, lo, hi, d) => { const v = Number(s[k]); return String(s[k] ?? '').trim() !== '' && isFinite(v) && v >= lo && v <= hi ? v : d; };
  return {
    cluster_m: num('cluster_m', 30, 5000, CLUSTER_M),
    min_photos: Math.round(num('min_photos', 1, 100, MIN_PHOTOS)),
    min_stay_min: num('min_stay_min', 0, 1440, MIN_STAY_MIN),
    isolated_km: num('isolated_km', 0, 100, ISOLATED_KM),
    max_speed_kmh: num('max_speed_kmh', 0, 2000, MAX_SPEED_KMH)
  };
}

// 이동 중 사진 찾기: 앞뒤 MOVE_WINDOW_MIN분 안의 첫 사진과 마지막 사진이 1km 이상 떨어져 있고
// 그 사이 속도가 max_speed_kmh를 넘으면 이동 중(비행기·KTX 등)으로 본다. pts는 시각순으로 정렬돼 있어야 한다.
function movingKeys_(pts, R) {
  const out = new Set();
  if (!(R.max_speed_kmh > 0) || pts.length < 2) return out;
  const t = pts.map(p => new Date(p.taken_at).getTime());
  const W = MOVE_WINDOW_MIN * 60000;
  let lo = 0, hi = 0;
  for (let i = 0; i < pts.length; i++) {
    while (t[lo] < t[i] - W) lo++;
    while (hi + 1 < pts.length && t[hi + 1] <= t[i] + W) hi++;
    const dt = (t[hi] - t[lo]) / 3600000;                 // 시간
    if (dt * 3600 < 60) continue;                          // 1분 안의 사진만으로는 판단하지 않음
    const d = dist_(Number(pts[lo].lat), Number(pts[lo].lng), Number(pts[hi].lat), Number(pts[hi].lng));
    if (d >= 1000 && d / 1000 / dt > R.max_speed_kmh) out.add(pts[i].key);
  }
  return out;
}

// trace 배열을 넘기면 묶음마다 장소가 됐는지, 왜 빠졌는지 기록한다(checkSpot에서 사용).
function cluster_(pts, R, trace) {
  R = R || rules_();
  pts.sort((p, q) => new Date(p.taken_at) - new Date(q.taken_at));
  const moving = movingKeys_(pts, R);
  const groups = [];
  groups.moving = moving.size;
  pts.forEach(p => {
    if (moving.has(p.key)) return;                         // 이동 중 사진은 장소 계산에서 뺌
    const lat = Number(p.lat), lng = Number(p.lng), t = new Date(p.taken_at);
    const day = String(p.taken_at).slice(0, 10);
    const g = groups.find(g => g.day === day && dist_(lat, lng, g.lat, g.lng) <= R.cluster_m);
    if (g) {
      g.n++;
      g.lat += (lat - g.lat) / g.n;                       // 중심을 평균으로 이동
      g.lng += (lng - g.lng) / g.n;
      if (t > g.leave) g.leave = t;
      g.labels.push(p.label || p.city);
      g.keys.push(p.key);
    } else {
      groups.push({ day, lat, lng, n: 1, arrive: t, leave: t, labels: [p.label || p.city], city: p.city, keys: [p.key] });
    }
  });
  const ok = g => g.n >= R.min_photos || (g.leave - g.arrive) / 60000 >= R.min_stay_min;
  const kept = groups.filter(ok);

  // 외딴 사진 살리기: 기준에 못 미친 묶음이라도 남은 장소들에서 isolated_km 이상 떨어져 있으면 장소로.
  // 그 근처(isolated_km 안)의 다른 작은 묶음은 같은 장소로 합친다. 사진 많은 묶음부터 본다.
  const iso = [];
  const far = R.isolated_km * 1000;
  if (far > 0) {
    groups.filter(g => !ok(g)).sort((a, b) => b.n - a.n || a.arrive - b.arrive).forEach(g => {
      const block = kept.find(k => dist_(g.lat, g.lng, k.lat, k.lng) < far);
      if (block) { g.drop = { near: block, d: dist_(g.lat, g.lng, block.lat, block.lng) }; return; }   // 기존 장소 근처는 버림
      const near = iso.filter(k => dist_(g.lat, g.lng, k.lat, k.lng) < far)
        .sort((a, b) => dist_(g.lat, g.lng, a.lat, a.lng) - dist_(g.lat, g.lng, b.lat, b.lng))[0];
      if (!near) { g.isolated = true; iso.push(g); return; }
      const n = near.n + g.n;                                                   // 가까운 외딴 장소에 합침
      near.lat = (near.lat * near.n + g.lat * g.n) / n;
      near.lng = (near.lng * near.n + g.lng * g.n) / n;
      near.n = n;
      if (g.arrive < near.arrive) { near.arrive = g.arrive; near.day = g.day; }
      if (g.leave > near.leave) near.leave = g.leave;
      near.labels.push(...g.labels);
      near.keys.push(...g.keys);
      if (!near.city) near.city = g.city;
      g.mergedInto = near;
    });
  }
  if (trace) groups.forEach(g => trace.push({
    day: g.day, lat: g.lat, lng: g.lng, n: g.n, stay_min: Math.round((g.leave - g.arrive) / 60000),
    fate: ok(g) ? '장소(기준 충족)' : g.isolated ? '장소(외딴 사진)' : g.mergedInto ? '근처 외딴 장소에 합쳐짐'
      : g.drop ? `버림: 기존 장소에서 ${Math.round(g.drop.d)}m (${R.isolated_km}km 안)` : '버림(외딴 사진 끔)',
    near: g.drop ? g.drop.near : null
  }));
  const result = kept.concat(iso).sort((a, b) => a.arrive - b.arrive);
  result.moving = moving.size;
  return result;
}

function rebuildTrip_(tripId, opt) {
  opt = opt || { ai: true };
  const zones = zones_(tripId);                            // 대시보드에서 뺀 장소 반경 안 사진은 제외
  const pts = rows_('사진점').filter(p => p.trip_id === tripId && !inZone_(p, zones));
  const byKey = Object.fromEntries(pts.map(p => [p.key, p]));
  const R = rules_();
  const groups = cluster_(pts, R);
  const all = rows_('장소');
  const human = all.filter(p => p.trip_id === tripId && p.name_source === '사람');

  const places = groups.map((g, i) => {
    let spread = 0;                                        // 중심에서 가장 먼 사진까지(m) → 카카오 후보 반경
    g.keys.forEach(k => { const p = byKey[k]; if (p) spread = Math.max(spread, dist_(Number(p.lat), Number(p.lng), g.lat, g.lng)); });
    const name = top_(g.labels) || g.city || '이름 없음';
    return {
      seq: i + 1, lat: g.lat, lng: g.lng, arrive: fmt_(g.arrive), leave: fmt_(g.leave),
      photos: g.n, name, iphone: name, kind: '기타', name_source: 'iPhone', city: g.city || '',
      r: Math.min(POI_MAX_M, Math.max(POI_M, Math.round(spread / 50) * 50 + 50))
    };
  });

  // 사람이 시트에서 고친 이름(name_source = 사람)은 가까운 핀에 그대로 유지
  places.forEach(p => {
    const h = human.find(h => dist_(p.lat, p.lng, Number(h.lat), Number(h.lng)) <= R.cluster_m);
    if (h) Object.assign(p, { name: h.name, kind: h.kind, name_source: '사람' });
  });

  // 지명이 하나도 없는 장소마다, 이번에 보낸 사진 중 중심에 가장 가까운 사진 번호 하나
  const ask = [];
  groups.forEach((g, i) => {
    if (places[i].name_source === '사람' || top_(g.labels) || g.city) return;
    let best = null, bestD = Infinity;
    g.keys.forEach(k => {
      const idx = (opt.idxByKey || {})[k], p = byKey[k];
      if (!idx || !p) return;
      const d = dist_(Number(p.lat), Number(p.lng), g.lat, g.lng);
      if (d < bestD) { bestD = d; best = idx; }
    });
    if (best) ask.push(best);
  });

  const trip = rows_('여행').find(t => t.trip_id === tripId);
  let summary = trip.summary;
  let kakao = 0, rejected = 0;
  if (opt.ai) {
    // 1) 카카오 로컬 API로 장소 주변의 실제 장소·행정구역을 가져온다(KAKAO_REST_KEY가 있을 때만).
    const near = kakaoNear_(places);
    places.forEach((p, i) => {
      p.near = near[i];
      if (!p.near || p.name_source === '사람') return;
      kakao++;
      const best = pickPoi_(p);
      // iPhone 지명이 '제주시'·'한경면'·'저지리 2068'처럼 지역·주소뿐이면 가까운 실제 장소 이름으로 바꾼다.
      if (!vague_(p.name, p)) return;                      // '협재해수욕장'처럼 구체적인 iPhone 지명은 그대로(Claude가 후보와 비교)
      if (best) Object.assign(p, { name: best.name, kind: best.kind, name_source: '카카오' });
      else if (p.near.region) {                            // 가까운 장소가 없으면 더 자세한 행정구역(예: 한경면 저지리)
        const t = p.near.region.split(' ');
        Object.assign(p, { name: (t.length > 1 ? t.slice(1) : t).join(' '), name_source: '카카오' });
      }
    });
  }
  if (opt.ai && settings_().ai === 'on' && places.length) {
    // 2) Claude가 후보 중에서 고르고 종류·요약을 정한다(여행 1건에 1회 호출).
    const ai = nameWithClaude_(trip, places);
    if (ai) {
      (ai.places || []).forEach(a => {
        const p = places.find(x => 'P' + x.seq === String(a.id || '').trim());   // 번호 대신 P1, P2… 이름표로 짝지음
        if (!p || p.name_source === '사람') return;
        if (!grounded_(a.name, sources_(p))) {            // 입력에 없는 지명(좌표로 추측한 이름)은 버림
          console.warn('AI 이름 버림', 'P' + p.seq, p.name, '→', a.name);
          rejected++;
          return;
        }
        Object.assign(p, { name: String(a.name).trim().slice(0, 15), kind: KINDS.includes(a.kind) ? a.kind : p.kind, name_source: 'AI' });
      });
      summary = ai.summary || summary;
    }
  }

  // 장소 탭: 이 여행의 줄만 새로 씀
  const head = SCHEMA['장소'];
  const keep = all.filter(p => p.trip_id !== tripId).map(p => head.map(h => p[h]));
  const fresh = places.map(p => [tripId + '-' + p.seq, tripId, p.seq, p.name, p.kind,
    p.lat, p.lng, p.arrive, p.leave, p.photos, p.name_source]);
  const data = keep.concat(fresh);
  const sh = ss().getSheetByName('장소');
  sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), head.length).clearContent();
  if (data.length) sh.getRange(2, 1, data.length, head.length).setValues(data);

  // 여행 탭: 중심 좌표·요약·수정 시각
  const tsh = ss().getSheetByName('여행');
  const ids = tsh.getRange(2, 1, tsh.getLastRow() - 1, 1).getValues().flat();
  const row = ids.indexOf(tripId) + 2;
  const avg = k => places.reduce((s, p) => s + p[k], 0) / places.length;
  tsh.getRange(row, 7, 1, 3).setValues([[
    places.length ? avg('lat') : '', places.length ? avg('lng') : '', summary || ''
  ]]);
  tsh.getRange(row, 11).setValue(now_());
  if (opt.ai) console.log(`이름 정리: 장소 ${places.length}곳 · 카카오 후보 ${kakao}곳 · AI 이름 버림 ${rejected}곳`);
  return { places: places.length, ask: ask.sort((a, b) => a - b), moving: groups.moving || 0 };
}

/* ---------- 5. Claude Haiku 5.5 호출 ---------- */
const NAME_TOOL = {
  name: 'save_trip_places',
  description: '장소별 이름·종류와 여행 요약을 저장한다',
  input_schema: {
    type: 'object',
    properties: {
      places: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '입력의 장소 이름표 그대로 (예: P3)' },
            name: { type: 'string', description: '15자 이내 장소 이름. 그 장소에 적힌 iPhone 지명·행정구역·주변 후보에서 고른다' },
            kind: { type: 'string', enum: KINDS }
          },
          required: ['id', 'name', 'kind']
        }
      },
      summary: { type: 'string', description: '여행 요약 3문장 이내. 위에서 정한 장소 이름만 쓴다' }
    },
    required: ['places', 'summary']
  }
};

// Claude에게는 좌표를 주지 않는다. 좌표만 보고 장소를 맞히는 것은 어떤 모델도 정확하지 않아(제주 서쪽 숲을
// '제주공항 인근'으로 쓰는 식) 지어내기 쉽다. 대신 iPhone 지명과 카카오가 찾은 실제 주변 장소를 후보로 준다.
function nameWithClaude_(trip, places) {
  const key = prop('ANTHROPIC_API_KEY');
  if (!key) return null;
  const ms = s => Date.parse(String(s).replace(' ', 'T') + ':00+09:00');
  const list = places.map(p => {
    const stay = Math.max(0, Math.round((ms(p.leave) - ms(p.arrive)) / 60000));
    const to = String(p.leave).slice(0, 10) === String(p.arrive).slice(0, 10) ? String(p.leave).slice(11) : p.leave;
    const lines = [`[P${p.seq}] ${p.arrive}~${to} (${stay}분) · 사진 ${p.photos}장`];
    if (p.name_source === '사람') {
      lines.push(`  이름: ${p.name} (가족이 직접 고침, 그대로 둠)`);
    } else {
      lines.push(`  iPhone 지명: ${p.iphone && p.iphone !== '이름 없음' ? p.iphone : '없음'}`);
      if (p.name !== p.iphone) lines.push(`  지금 이름: ${p.name}`);
      if (p.near && p.near.region) lines.push(`  행정구역: ${p.near.region}`);
      if (p.near && p.near.pois.length) {
        lines.push('  주변 후보(가까운 순): ' + p.near.pois.slice(0, POI_SEND).map(x => `${x.name}(${x.cat}, ${x.d}m)`).join(', '));
      }
    }
    return lines.join('\n');
  }).join('\n');
  const body = {
    model: MODEL,
    max_tokens: 3000,
    system: '너는 가족 여행 기록을 정리한다. 장소마다 가족이 알아보기 쉬운 이름(15자 이내)과 종류를 정한다.\n' +
            '규칙:\n' +
            '- 이름은 반드시 그 장소에 적힌 "iPhone 지명", "지금 이름", "행정구역", "주변 후보"의 글자에서 고르거나 줄여서 만든다.\n' +
            '- 주변 후보는 가까운 순서다. 사진이 많거나 오래 머문 곳은 관광명소·문화시설 후보를, 식사 시간(11~14시, 17~20시)에 ' +
            '30~90분 머문 곳은 음식점·카페 후보를, 밤이나 이른 아침에 찍은 곳은 숙박 후보를 우선한다.\n' +
            '- 후보가 모두 200m 넘게 떨어져 있으면 행정구역(예: 한경면 저지리)이 더 정확할 수 있다.\n' +
            '- 입력에 없는 지명(공항, 유명 관광지 등)을 떠올려 쓰지 않는다. 마땅한 후보가 없으면 지금 이름(없으면 iPhone 지명)을 그대로 쓴다.\n' +
            '- 이름표(P1, P2…)는 입력 그대로 돌려주고, 모든 장소를 빠짐없이 돌려준다. 가족이 고친 이름은 그대로 돌려준다.\n' +
            '- 요약은 3문장 이내로, 위에서 정한 장소 이름만 쓴다.',
    tools: [NAME_TOOL],
    tool_choice: { type: 'tool', name: NAME_TOOL.name },   // 항상 정해진 JSON으로 받기
    messages: [{
      role: 'user',
      content: `여행: ${trip.title} (${trip.start_date}~${trip.end_date})\n장소 ${places.length}곳:\n${list}`
    }]
  };
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    console.warn('Claude 오류', res.getResponseCode(), res.getContentText());
    return null;                                          // 실패하면 iPhone·카카오 지명 그대로 사용
  }
  const out = JSON.parse(res.getContentText());
  console.log('토큰 사용량', JSON.stringify(out.usage));
  const use = (out.content || []).find(c => c.type === 'tool_use');
  return use ? use.input : null;
}

// 지역·주소뿐인 지명인지: '이름 없음', 도시 이름, 행정구역 조각(한경면·저지리), 번지가 붙은 주소(저지리 2068, 한림로 300)
const ADMIN_RE = /^[가-힣]{1,7}(특별자치도|특별자치시|광역시|특별시|시|군|구|읍|면|동|리)$/;
function vague_(name, p) {
  const n = String(name || '').trim();
  if (!n || n === '이름 없음' || n === p.city) return true;
  if (p.near && p.near.region && p.near.region.split(' ').includes(n)) return true;
  if (/\d/.test(n)) return true;
  return n.split(/\s+/).every(t => ADMIN_RE.test(t));
}

// AI 없이 바로 쓸 후보: POI_NAME_M 안에서 가까운 순. 관광명소·문화시설, 밤·이른 아침이면 숙소를 40m 가깝게 친다.
function pickPoi_(p) {
  const h1 = Number(String(p.arrive).slice(11, 13)), h2 = Number(String(p.leave).slice(11, 13));
  const night = h1 >= 20 || h2 <= 8;
  const score = x => x.d - (x.code === 'AT4' || x.code === 'CT1' || (x.code === 'AD5' && night) ? 40 : 0);
  return (p.near ? p.near.pois : []).filter(x => x.d <= POI_NAME_M).sort((a, b) => score(a) - score(b))[0] || null;
}

// AI 이름이 입력 근거에서 나온 것인지 본다. 근거는 두 종류다.
//  - 구체 지명(카카오 주변 후보, iPhone이 붙인 장소 이름): 통째로·글자 순서대로 줄여서·3글자 이상 겹치면 인정
//  - 지역 이름(행정구역, 도시·주소뿐인 iPhone 지명): 글자 순서대로 들어 있을 때만 인정('한경면'은 되고 '제주시 공항'은 안 됨)
// 그래서 환상숲 자리에 '제주공항 인근'처럼 입력에 없는 지명을 붙이면 버리고 카카오·iPhone 이름을 둔다.
function sources_(p) {
  const region = [p.near ? p.near.region : '', p.city || ''];
  const spec = p.near ? p.near.pois.map(x => x.name) : [];
  [p.iphone, p.name].forEach(n => {
    if (!n || n === '이름 없음') return;
    (vague_(n, p) ? region : spec).push(n);
  });
  return { spec: spec.filter(Boolean), region: region.filter(Boolean) };
}
function grounded_(name, src) {
  const n = String(name || '').replace(/\s/g, '');
  if (!n) return false;
  const clean = a => a.map(x => String(x).replace(/\s/g, ''));
  const subseq = x => { let k = 0; for (const ch of x) if (ch === n[k]) k++; return k === n.length; };
  if (clean(src.region).some(x => x.includes(n) || subseq(x))) return true;
  const need = Math.min(3, n.length);
  return clean(src.spec).some(x => {
    if (x.includes(n) || subseq(x)) return true;          // 통째로, 또는 줄임말(제주국제공항 → 제주공항)
    for (let i = 0; i + need <= n.length; i++) if (x.includes(n.slice(i, i + need))) return true;
    return false;
  });
}

/* ---------- 5-1. 카카오 로컬 API: 좌표 → 행정구역·주변 장소 ---------- */
// 스크립트 속성 KAKAO_REST_KEY(카카오 앱의 REST API 키)가 없으면 빈 결과를 돌려주고, iPhone 지명만 쓴다.
// 장소마다 요청 6개(행정구역 1 + 분류 5). 같은 좌표는 6시간 캐시해 다시 묶을 때 재조회하지 않는다.
function kakaoNear_(places) {
  const key = prop('KAKAO_REST_KEY');
  if (!key || !places.length) return places.map(() => null);
  const cache = CacheService.getScriptCache();
  const ck = p => ['kn2', p.lat.toFixed(4), p.lng.toFixed(4), p.r || POI_M].join('|');
  const out = places.map(p => {
    if (p.name_source === '사람') return null;            // 가족이 고친 이름은 조회하지 않음
    const c = cache.get(ck(p));
    return c ? JSON.parse(c) : undefined;
  });
  const todo = places.map((p, i) => i).filter(i => out[i] === undefined);
  const H = { headers: { Authorization: 'KakaoAK ' + key }, muteHttpExceptions: true };
  const base = 'https://dapi.kakao.com/v2/local/';
  const per = POI_CATS.length + 1;
  let warned = false;
  for (let s = 0; s < todo.length; s += 10) {             // 장소 10곳씩(요청 60개씩) 한꺼번에
    const part = todo.slice(s, s + 10);
    const reqs = [];
    part.forEach(i => {
      const p = places[i], q = `x=${p.lng}&y=${p.lat}`;
      reqs.push(Object.assign({ url: `${base}geo/coord2regioncode.json?${q}` }, H));
      POI_CATS.forEach(c => reqs.push(Object.assign(
        { url: `${base}search/category.json?category_group_code=${c}&${q}&radius=${p.r || POI_M}&sort=distance&size=5` }, H)));
    });
    let res;
    try {
      res = UrlFetchApp.fetchAll(reqs);
      const retry = res.map((r, k) => k).filter(k => res[k].getResponseCode() === 429 || res[k].getResponseCode() >= 500);
      if (retry.length) {                                  // 일시 오류는 1.5초 뒤 한 번 더
        Utilities.sleep(1500);
        UrlFetchApp.fetchAll(retry.map(k => reqs[k])).forEach((r, j) => { res[retry[j]] = r; });
      }
    } catch (e) { console.warn('카카오 조회 실패', e); return out.map(x => x || null); }
    const body = x => { try { return x.getResponseCode() === 200 ? JSON.parse(x.getContentText()) : null; } catch (e) { return null; } };
    part.forEach((i, j) => {
      const r = res.slice(j * per, (j + 1) * per);
      const reg = body(r[0]);
      if (!reg) {
        if (!warned) {
          warned = true;
          const code = r[0].getResponseCode();
          console.warn('카카오 응답 오류', code, r[0].getContentText().slice(0, 200),
            code === 401 || code === 403 ? '→ REST API 키와 앱의 카카오맵(로컬) 사용 설정을 확인하세요' : '');
        }
        out[i] = null;
        return;
      }
      const docs = reg.documents || [];
      const b = docs.find(d => d.region_type === 'B') || docs[0];   // 법정동(…면 …리)이 사람이 아는 이름에 가깝다
      const pois = [];
      POI_CATS.forEach((c, k) => ((body(r[k + 1]) || {}).documents || []).forEach(d => pois.push({
        name: d.place_name, code: c, kind: CAT_KIND[c],
        cat: (d.category_name || '').split(' > ').slice(-1)[0] || CAT_KIND[c],
        d: Number(d.distance) || 0
      })));
      pois.sort((a, c) => a.d - c.d);
      const seen = new Set();
      const v = {
        region: b ? [b.region_2depth_name, b.region_3depth_name, b.region_4depth_name].filter(Boolean).join(' ') : '',
        pois: pois.filter(x => !seen.has(x.name) && seen.add(x.name)).slice(0, POI_SEND + 2)
      };
      out[i] = v;
      cache.put(ck(places[i]), JSON.stringify(v), 21600);
    });
  }
  return out.map(x => x || null);
}

/* ---------- 5-2. 점검·다시 정리 (편집기에서 실행) ---------- */
// 아래 좌표에 확인하고 싶은 곳(아이폰 사진 정보의 위도·경도)을 넣고 checkSpot 또는 testKakao를 실행한다.
const CHECK_LAT = 33.32236, CHECK_LNG = 126.26882;
const REBUILD_ONLY = '';                                   // 여행 이름 일부를 넣으면 rebuildAll이 그 여행만 다시 정리(비우면 전체)

function testKakao() {                                    // KAKAO_REST_KEY 등록 후 한 번 실행해 로그 확인
  const key = prop('KAKAO_REST_KEY');
  if (!key) { Logger.log('스크립트 속성에 KAKAO_REST_KEY가 없습니다 (카카오 디벨로퍼스 › 내 애플리케이션 › 앱 키 › REST API 키).'); return; }
  const r = UrlFetchApp.fetch(`https://dapi.kakao.com/v2/local/geo/coord2regioncode.json?x=${CHECK_LNG}&y=${CHECK_LAT}`,
    { headers: { Authorization: 'KakaoAK ' + key }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) {
    Logger.log(`카카오 응답 ${r.getResponseCode()}: ${r.getContentText().slice(0, 300)}`);
    Logger.log('401·403이면 REST API 키가 맞는지, 카카오 디벨로퍼스 앱 설정에서 카카오맵(로컬) 사용이 켜져 있는지 확인하세요.');
    return;
  }
  const v = kakaoNear_([{ lat: CHECK_LAT, lng: CHECK_LNG, r: POI_M, name_source: 'iPhone' }])[0];
  Logger.log('카카오 연결 정상');
  Logger.log('행정구역: ' + (v ? v.region : '-'));
  Logger.log('주변 후보: ' + (v && v.pois.length ? v.pois.map(x => `${x.name}(${x.cat}, ${x.d}m)`).join(', ') : '없음'));
  const best = v && pickPoi_({ arrive: '2026-01-01 12:00', leave: '2026-01-01 13:00', near: v });
  Logger.log('iPhone 지명이 지역·주소뿐일 때 붙일 이름: ' + (best ? best.name : (v && v.region) || '-'));
}

// 그 좌표 500m 안 사진이 사진점 탭에 있는지, 있다면 왜 장소가 되었거나 빠졌는지, 지금 이름과 카카오 후보를 로그로 알려 준다.
function checkSpot() {
  const R = rules_(), M = 500;
  const here = (lat, lng) => dist_(Number(lat), Number(lng), CHECK_LAT, CHECK_LNG) <= M;
  Logger.log(`기준: 묶음 ${R.cluster_m}m · 최소 ${R.min_photos}장 또는 ${R.min_stay_min}분 · 외딴 사진 ${R.isolated_km}km · 이동 중 ${R.max_speed_kmh}km/h`);
  const all = rows_('사진점');
  const near = all.filter(p => here(p.lat, p.lng));
  if (!near.length) {
    Logger.log('사진점 탭에 이 좌표 500m 안의 사진이 없습니다 → 단축어 단계에서 빠졌습니다(묶기 규칙과 무관). ' +
               '공유 앨범 이름, 날짜 범위, 집 반경(home_radius_m)을 확인하세요.');
  }
  const trips = Object.fromEntries(rows_('여행').map(t => [t.trip_id, t.title]));
  [...new Set(near.map(p => p.trip_id))].forEach(id => {
    const mine = near.filter(p => p.trip_id === id);
    Logger.log(`\n[${trips[id] || id}] 이 근처 사진 ${mine.length}장 (올린 사람: ${[...new Set(mine.map(p => p.member))].join(', ')})`);
    const zones = zones_(id);
    const inZ = mine.filter(p => inZone_(p, zones)).length;
    if (inZ) Logger.log(`  '지도에서 빼기'로 뺀 범위 안 사진 ${inZ}장 (대시보드 여행 화면에서 되돌리기)`);
    const pts = all.filter(p => p.trip_id === id && !inZone_(p, zones));
    const trace = [];
    cluster_(pts, R, trace);                               // pts가 시각순으로 정렬됨
    const mv = movingKeys_(pts, R);
    const mvN = mine.filter(p => mv.has(p.key)).length;
    if (mvN) Logger.log(`  이동 중 사진으로 빠진 사진 ${mvN}장 (설정 max_speed_kmh ${R.max_speed_kmh}, 0이면 끔)`);
    const placesNow = rows_('장소').filter(p => p.trip_id === id);
    trace.filter(g => here(g.lat, g.lng)).forEach(g => {
      let why = g.fate;
      if (g.near) {
        const pl = placesNow.find(p => dist_(Number(p.lat), Number(p.lng), g.near.lat, g.near.lng) <= R.cluster_m);
        why += ` → 막은 장소: ${pl ? pl.name : '(이름 없음)'} (${g.near.day})`;
      }
      Logger.log(`  ${g.day} · ${g.n}장 · ${g.stay_min}분 · ${why}`);
    });
    const pin = placesNow.find(p => here(p.lat, p.lng));
    const shouldPin = trace.some(g => here(g.lat, g.lng) && g.fate.startsWith('장소'));
    if (pin) Logger.log(`  지금 지도 이름: ${pin.name} (출처 ${pin.name_source})`);
    else if (shouldPin) Logger.log('  규칙상 장소가 되는데 지도에 없습니다 → 새 버전 배포 후 rebuildAll을 실행하세요.');
    else Logger.log('  규칙상 버려지는 사진입니다. 설정 탭 isolated_km을 줄이거나 min_photos를 1로 바꾼 뒤 rebuildAll을 실행하면 살아납니다.');
  });
  if (prop('KAKAO_REST_KEY')) {
    const v = kakaoNear_([{ lat: CHECK_LAT, lng: CHECK_LNG, r: POI_M, name_source: 'iPhone' }])[0];
    if (v) Logger.log(`\n이 좌표의 카카오 후보 · ${v.region}: ` + (v.pois.map(x => `${x.name}(${x.cat}, ${x.d}m)`).join(', ') || '없음'));
  } else {
    Logger.log('\nKAKAO_REST_KEY가 없어 주변 장소 후보 없이 iPhone 지명만 씁니다.');
  }
}

// 단축어 없이 여행을 지금 규칙으로 다시 묶고 이름을 다시 정한다(여행마다 카카오 조회 + Claude 1회).
function rebuildAll() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('다른 올리기가 진행 중입니다. 잠시 뒤 다시 실행하세요.'); return; }
  try {
    const t0 = Date.now();
    const list = rows_('여행').filter(t => !REBUILD_ONLY || String(t.title).includes(REBUILD_ONLY));
    for (const t of list) {
      if (Date.now() - t0 > 270000) {                      // Apps Script 6분 제한 전에 멈춤
        Logger.log(`시간이 길어져 '${t.title}'부터는 못 했습니다 → REBUILD_ONLY에 그 여행 이름을 넣고 다시 실행하세요.`);
        break;
      }
      const r = rebuildTrip_(t.trip_id, { ai: true });
      Logger.log(`${t.title}: 장소 ${r.places}곳`);
    }
  } finally {
    lock.releaseLock();
  }
}

function testAi() {                                       // 키 등록 후 한 번 실행해 로그 확인
  const out = nameWithClaude_(
    { title: '테스트 제주', start_date: '2026-05-01', end_date: '2026-05-03' },
    [{ seq: 1, arrive: '2026-05-01 11:00', leave: '2026-05-01 12:10', name: '한림읍', iphone: '한림읍', photos: 12,
       name_source: 'iPhone', near: { region: '제주시 한림읍 협재리', pois: [{ name: '협재해수욕장', cat: '해수욕장', d: 80 }] } },
     { seq: 2, arrive: '2026-05-01 15:30', leave: '2026-05-01 16:40', name: '환상숲곶자왈공원', iphone: '이름 없음', photos: 8,
       name_source: '카카오', near: { region: '제주시 한경면 저지리', pois: [{ name: '환상숲곶자왈공원', cat: '숲', d: 60 }] } }]);
  Logger.log(JSON.stringify(out, null, 2));
}

function seedSample() {                                   // 단축어 없이 지도 화면부터 확인할 때 한 번 실행
  const me = rows_('가족')[0];
  if (!me) throw new Error('가족 탭에 한 명 이상 입력한 뒤 실행하세요');
  const trip = createTrip_({ title: '샘플 제주 여행', start_date: '2026-05-01', end_date: '2026-05-03', album_url: '' }, me);
  const spots = [                                         // [날짜, 시, 분, 위도, 경도, 지명, 도시]
    ['2026-05-01', 11, 0, 33.3940, 126.2390, '협재해수욕장', '제주시'],
    ['2026-05-01', 14, 10, 33.4105, 126.2660, '한림읍', '제주시'],
    ['2026-05-02', 9, 30, 33.3660, 126.3570, '새별오름', '제주시'],
    ['2026-05-02', 15, 20, 33.2360, 126.3220, '안덕면', '서귀포시'],
    ['2026-05-03', 10, 0, 33.2465, 126.5640, '서귀포항', '서귀포시']
  ];
  const pad = n => String(n).padStart(2, '0');
  const points = [];
  spots.forEach(([day, h, m, lat, lng, name, city]) => {
    for (let i = 0; i < 4; i++) {                         // 장소마다 6분 간격 사진 4장
      points.push({ t: `${day}T${pad(h)}:${pad(m + i * 6)}:00+09:00`, lat: lat + i * 0.0001, lng, city, name });
    }
  });
  Logger.log(JSON.stringify(uploadPoints_({ trip_id: trip.trip_id, points }, me)));
}

/* ---------- 6. 도우미 ---------- */
function rows_(name) {
  const v = ss().getSheetByName(name).getDataRange().getValues();
  const head = v.shift();
  return v.filter(r => r[0] !== '').map(r => Object.fromEntries(head.map((h, i) => [h, cell_(r[i])])));
}
function cell_(v) {                                       // 시트가 날짜로 바꿔 둔 칸을 글자로 되돌림
  if (!(v instanceof Date)) return v;
  const hm = Utilities.formatDate(v, 'Asia/Seoul', 'HH:mm');
  return Utilities.formatDate(v, 'Asia/Seoul', hm === '00:00' ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm');
}
function day_(v) { return String(cell_(v)).trim().slice(0, 10); }
// 사진 시각을 ISO(yyyy-MM-ddTHH:mm:ss+09:00)로 맞춘다. 단축어 '텍스트'의 기본 날짜 형식
// (2023. 7. 31. 오후 1:57:23 / 2023년 7월 31일 오후 1:57)도 읽는다. 못 읽으면 ''.
function normTime_(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) return isNaN(new Date(s)) ? '' : s;
  const m = s.match(/(\d{4})\s*[.년\/-]\s*(\d{1,2})\s*[.월\/-]\s*(\d{1,2})\s*[.일]?\s*(?:\(?[가-힣]{1,3}요일\)?\s*)?(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(오전|오후|AM|PM)?/i);
  const two = n => String(n).padStart(2, '0');
  if (m) {
    let h = Number(m[5]);
    const ap = (m[4] || m[8] || '').toUpperCase();
    if ((ap === '오후' || ap === 'PM') && h < 12) h += 12;
    if ((ap === '오전' || ap === 'AM') && h === 12) h = 0;
    const out = `${m[1]}-${two(m[2])}-${two(m[3])}T${two(h)}:${m[6]}:${m[7] || '00'}+09:00`;
    return isNaN(new Date(out)) ? '' : out;
  }
  const d = new Date(s.replace(/\s+at\s+/i, ' '));
  if (isNaN(d)) return '';
  return new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 19) + '+09:00';   // 서울 시각으로
}

function lines_(s) {                                     // 텍스트 결합 결과를 줄 목록으로(끝 빈 줄 제외)
  const a = String(s || '').replace(/\r/g, '').split('\n');
  if (a.length && a[a.length - 1].trim() === '') a.pop();
  return a.length === 1 && a[0].trim() === '' ? [] : a;
}
function settings_() { return Object.fromEntries(rows_('설정').map(r => [r.key, r.value])); }
function memberByToken_(t) { return t ? rows_('가족').find(m => m.token && m.token === t) : null; }
function findRow_(sh, id) {                               // 첫 열 값이 id인 행 번호(없으면 0)
  const n = sh.getLastRow() - 1;
  if (n < 1 || id === undefined || id === '') return 0;
  const i = sh.getRange(2, 1, n, 1).getValues().flat().map(String).indexOf(String(id));
  return i < 0 ? 0 : i + 2;
}
function keepRows_(name, keep) {                          // 조건에 맞는 행만 남기고 지운 행 수를 돌려줌
  const sh = ss().getSheetByName(name);
  const n = sh.getLastRow() - 1;
  if (n < 1) return 0;
  const w = SCHEMA[name].length;
  const all = sh.getRange(2, 1, n, w).getValues();
  const rest = all.filter(keep);
  if (rest.length === all.length) return 0;
  sh.getRange(2, 1, n, w).clearContent();
  if (rest.length) sh.getRange(2, 1, rest.length, w).setValues(rest);
  return all.length - rest.length;
}
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function dist_(a, b, c, d) {                              // 두 좌표 사이 거리(m)
  const R = 6371000, r = Math.PI / 180;
  const x = Math.sin((c - a) * r / 2) ** 2 +
            Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function top_(arr) {                                      // 가장 많이 나온 지명
  const c = {};
  arr.filter(Boolean).forEach(x => { c[x] = (c[x] || 0) + 1; });
  return Object.keys(c).sort((a, b) => c[b] - c[a])[0] || '';
}
function fmt_(d) { return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd HH:mm'); }
function now_() { return fmt_(new Date()); }
function daysAgo_(ymd) {                                   // 단축어가 '오늘 0시 - n일'로 날짜를 만들 때 쓰는 n
  const today = Date.parse(Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd') + 'T00:00:00+09:00');
  return Math.round((today - Date.parse(ymd + 'T00:00:00+09:00')) / 864e5);
}
function nextDay_(s) {
  const d = new Date(day_(s) + 'T00:00:00+09:00');
  return Utilities.formatDate(new Date(d.getTime() + 864e5), 'Asia/Seoul', 'yyyy-MM-dd');
}
