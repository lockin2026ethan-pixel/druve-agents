// Jeonse Safety Report (전세 안심 리포트), v0.9 (launch candidate: needs the real-data check)
//
// One job: before a jeonse contract, compare the tenant's deposit with what the same
// building actually sold and rented for (국토교통부 실거래가, data.go.kr), read the
// registry and the building ledger, and return a short Korean report a broker can read
// in two minutes, plus a 3-line summary to send the tenant on KakaoTalk.
//
// Covers apartments, officetels and villas (연립·다세대) anywhere in Korea.
//
// Foundation rules (everything is built on these):
//   1. Numbers come only from the API or from the user. The model never makes a
//      number; all maths is plain code.
//   2. Every number says where it came from (API, months, row count).
//   3. Not enough data = "근거 부족", never a guess or a wider search done silently.
//   4. The report never says a property is safe (안전), and never that a guarantee "will" be granted.
//
// Input: Korean lines (see TEMPLATE) or JSON with these fields:
//   data_go_kr_key, address | (gu or lawd_cd, dong, apt_name), jibun, area_m2, deposit_manwon,
//   senior_debt_manwon, landlord_name, property_type (아파트|오피스텔|빌라), official_price_manwon,
//   months (3 to 24), registry_text.
//
// Data-fetch host to declare when publishing: apis.data.go.kr (prices, building ledger).

import { getModelClient } from '@druve/cli/providers';
// ---- inlined from ./registry.mjs ----
// Registry parser (등기사항전부증명서 텍스트 → 살아있는 권리 목록), v0.2
//
// The broker pastes the text of a registry they already issued from IROS (copy from the
// PDF). Plain code, no model: every amount comes from a "금 N원" in the text, and every
// extracted line is shown back for the broker to confirm.
//
// How "cleared" (말소) is decided: a struck-through line loses its strike when copied from
// a PDF, so we never rely on it. Instead we read the cancellation entries themselves
// ("3번근저당권설정등기말소", "1-2번..말소"), which always exist as their own entries.
// Changes ("1-1 1번근저당권변경 채권최고액 금 ...") update the amount of the parent entry.

const SECTION_GAP = /[【\[]\s*갑\s*구\s*[】\]]/;
const SECTION_EUL = /[【\[]\s*을\s*구\s*[】\]]/;
const END = /주\s*요\s*등\s*기\s*사\s*항\s*요\s*약|-+\s*이\s*하\s*여\s*백\s*-+/;

// One entry starts on a line with a rank number (1, 2, 1-1, 12-3) followed by a purpose
// written in Hangul or "N번...".
const ENTRY_START = /^\s*(\d{1,3}(?:-\d{1,3})?)\s+(?=[가-힣]|\d{1,3}(?:-\d{1,3})?번)/;

const DATE = /(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/;
const MONEY = (label) => new RegExp(`${label}\\s*금?\\s*([\\d,]+)\\s*원`);

export function toManwon(won) {
  const n = Number(String(won).replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n / 10000) : null;
}

function splitSections(text) {
  const t = String(text || '').replace(/\r/g, '');
  const g = t.search(SECTION_GAP);
  const e = t.search(SECTION_EUL);
  const endIdx = (from) => {
    const m = t.slice(from).search(END);
    return m < 0 ? t.length : from + m;
  };
  const gap = g < 0 ? '' : t.slice(g, e > g ? e : endIdx(g));
  const eul = e < 0 ? '' : t.slice(e, endIdx(e));
  return { gap, eul };
}

export function splitEntries(section) {
  const entries = [];
  let cur = null;
  for (const line of section.split('\n').slice(1)) {
    const m = line.match(ENTRY_START);
    if (m) {
      cur = { rank: m[1], text: line.trim() };
      entries.push(cur);
    } else if (cur && line.trim()) {
      cur.text += ' ' + line.trim();
    }
  }
  for (const en of entries) {
    const body = en.text.slice(en.rank.length).trim();
    en.purpose = (body.match(/^([^\s]+(?:\s+등기말소)?)/) || [])[1] || '';
    const d = en.text.match(DATE);
    en.date = d ? `${d[1]}.${d[2].padStart(2, '0')}.${d[3].padStart(2, '0')}` : null;
  }
  return entries;
}

// "3번근저당권설정등기말소", "3번,4번압류등기말소", "3번압류, 4번가압류 등기말소",
// and a cancellation written late inside another entry ("... 3번신탁등기말소 원인 신탁재산의귀속").
const RANK_REF = /(\d{1,3}(?:-\d{1,3})?)번/g;
function clearedRanks(entries) {
  const out = new Set();
  for (const en of entries) {
    const body = en.text.slice(en.rank.length);
    if (/^\s*\d{1,3}(?:-\d{1,3})?번/.test(body)) {
      const cut = body.indexOf('말소');
      if (cut >= 0) for (const m of body.slice(0, cut).matchAll(RANK_REF)) out.add(m[1]);
    }
    for (const m of body.matchAll(/(\d{1,3}(?:-\d{1,3})?)번[가-힣]*등기\s*말소/g)) out.add(m[1]);
  }
  return out;
}

const KIND = [
  ['신탁', /신탁(?!재산의귀속)/],
  ['경매개시결정', /경매개시결정/],
  ['가처분', /가처분/],
  ['가압류', /가압류/],
  ['압류', /압류/],
  ['가등기', /가등기/],
  ['근저당권', /근저당권설정/],
  ['전세권', /전세권설정/],
  ['임차권', /임차권/],
  ['지상권', /지상권설정/],
];

function kindOf(en) {
  if (/말소/.test(en.purpose)) return null;
  if (/^\d{1,3}(?:-\d{1,3})?번/.test(en.purpose)) return null; // changes or cancels another entry
  for (const [k, re] of KIND) if (re.test(en.purpose)) return k;
  return null;
}

function coOwners(text) {
  return [...text.matchAll(/지분\s*\d+\s*분의\s*\d+\s+([가-힣A-Za-z()（）·]+)/g)].map((m) => m[1].replace(/[()（）]/g, ''));
}

function holder(text, labels) {
  for (const l of labels) {
    const m = text.match(new RegExp(`${l}\\s+(?:지분\\s*\\d+\\s*분의\\s*\\d+\\s+)?([가-힣A-Za-z()（）·]+(?:\\s?주식회사)?)`));
    if (m) return m[1].replace(/[()（）]/g, '');
  }
  return '';
}

// "열람일시 : 2026년12월05일 14시30분" (열람용) or "발행일 2026/12/05" (발급용).
// VERIFY both layouts against real IROS printouts.
export function issueDate(text, now = new Date()) {
  const t = String(text || '');
  const m = t.match(/열람\s*일시\s*[:：]?\s*(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/)
    || t.match(/발\s*행\s*일\s*[:：]?\s*(\d{4})[./-](\d{1,2})[./-](\d{1,2})/)
    || t.match(/발\s*급\s*일\s*[:：]?\s*(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  const today = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
  return { date: `${y}.${String(mo).padStart(2, '0')}.${String(d).padStart(2, '0')}`, days_old: Math.round((today - Date.UTC(y, mo - 1, d)) / 86400000) };
}

// The first [집합건물]/[건물] line names the property this registry is for.
export function registryAddress(text) {
  const m = String(text || '').match(/\[(?:집합건물|건물|토지)\]\s*([^\n]+)/);
  if (!m) return null;
  const line = m[1].trim();
  const dong = (line.match(/제?\s*(\d+)\s*동(?=\s|$|제)/) || [])[1] || null;
  const ho = (line.match(/제?\s*(\d+)\s*호/) || [])[1] || null;
  return { line, dong, ho };
}

export function parseRegistry(text, now = new Date()) {
  const { gap, eul } = splitSections(text);
  if (!gap && !eul) return { error: '등기부 텍스트에서 갑구·을구를 찾지 못했습니다. 등기사항전부증명서 전체를 복사해 붙여 넣어 주세요.' };

  const gapE = splitEntries(gap);
  const eulE = splitEntries(eul);
  const clearedG = clearedRanks(gapE);
  const clearedE = clearedRanks(eulE);

  // Current owner: the last ownership entry in 갑구 that was not cleared.
  const own = gapE.filter((e) => /소유권(보존|이전|일부이전)/.test(e.purpose) && !/가등기|청구권/.test(e.purpose) && !clearedG.has(e.rank));
  const last = own[own.length - 1] || null;
  let owner = null;
  if (last) {
    const cause = (last.text.match(/(매매|증여|상속|신탁재산의귀속|신탁|판결|교환|수용|협의분할에의한상속|임의경매로인한매각|강제경매로인한매각|보존)/) || [])[1]
      || (/보존/.test(last.purpose) ? '보존' : '');
    owner = { rank: last.rank, date: last.date, cause, name: holder(last.text, ['공유자', '소유자', '수탁자']) };
    const co = coOwners(last.text);
    if (co.length > 1) owner.co_owners = co;
    if (owner.date) {
      const [y, m, d] = owner.date.split('.').map(Number);
      owner.months_ago = Math.floor((now - Date.UTC(y, m - 1, d)) / (30.44 * 86400000));
    }
  }

  const live = [];
  const add = (en, section, cleared) => {
    const kind = kindOf(en);
    if (!kind || cleared.has(en.rank)) return;
    let amount = null;
    let label = '';
    if (kind === '근저당권') { amount = en.text.match(MONEY('채권최고액')); label = '채권최고액'; }
    else if (kind === '전세권') { amount = en.text.match(MONEY('전세금')); label = '전세금'; }
    else if (kind === '임차권') { amount = en.text.match(MONEY('임차보증금')) || en.text.match(MONEY('보증금')); label = '임차보증금'; }
    else if (kind === '가압류') { amount = en.text.match(MONEY('청구금액')); label = '청구금액'; }
    const item = { section, rank: en.rank, kind, date: en.date, amount_manwon: amount ? toManwon(amount[1]) : null, amount_label: label,
      holder: holder(en.text, ['근저당권자', '전세권자', '임차권자', '채권자', '권리자', '수탁자', '가등기권자']) };
    live.push(item);
  };
  gapE.forEach((e) => add(e, '갑구', clearedG));
  // A trust is usually recorded inside the ownership transfer itself (원인 신탁, 수탁자, 신탁원부).
  for (const en of gapE) {
    if (!/소유권이전/.test(en.purpose) || /신탁재산의귀속/.test(en.text) || clearedG.has(en.rank)) continue;
    if (!/수탁자|신탁원부/.test(en.text) || live.some((x) => x.section === '갑구' && x.kind === '신탁')) continue; // one trust, shown once
    live.push({ section: '갑구', rank: en.rank, kind: '신탁', date: en.date, amount_manwon: null, amount_label: '', holder: holder(en.text, ['수탁자']) });
  }
  eulE.forEach((e) => add(e, '을구', clearedE));

  // Changes: "1-1 1번근저당권변경 ... 채권최고액 금 N원" replaces the amount of entry 1.
  for (const en of eulE) {
    const ch = en.purpose.match(/^(\d{1,3})번(근저당권|전세권)변경/);
    if (!ch || clearedE.has(en.rank)) continue;
    const parent = live.find((x) => x.section === '을구' && x.rank === ch[1]);
    const m = en.text.match(MONEY(parent?.kind === '전세권' ? '전세금' : '채권최고액'));
    if (parent && m) { parent.amount_manwon = toManwon(m[1]); parent.changed_by = en.rank; }
  }

  const senior = live.filter((x) => ['근저당권', '전세권', '임차권', '가압류'].includes(x.kind));
  const missingAmount = senior.filter((x) => x.amount_manwon == null);
  const seniorTotal = senior.reduce((s, x) => s + (x.amount_manwon || 0), 0);

  const flags = [];
  const has = (k) => live.some((x) => x.kind === k);
  if (has('신탁')) flags.push('신탁등기가 살아 있습니다. 소유자는 신탁회사(수탁자)이며, 임대 권한과 동의서를 반드시 확인해야 합니다.');
  if (has('경매개시결정')) flags.push('경매개시결정이 살아 있습니다. 경매가 진행 중일 수 있습니다.');
  if (has('압류')) flags.push('압류가 살아 있습니다 (세금 체납 등일 수 있음).');
  if (has('가압류')) flags.push('가압류가 살아 있습니다.');
  if (has('가처분')) flags.push('가처분이 살아 있습니다. 소유권 분쟁 가능성을 확인해야 합니다.');
  if (has('가등기')) flags.push('가등기가 살아 있습니다. 소유권이 바뀔 수 있는 권리입니다.');
  if (owner?.months_ago != null && owner.months_ago < 6) flags.push(`소유권이 최근 ${owner.months_ago}개월 안에 바뀌었습니다 (${owner.date}, ${owner.cause || '원인 미확인'}).`);
  const issued = issueDate(text, now);
  if (!issued) flags.push('등기부의 열람·발급 일시를 찾지 못했습니다. 계약 당일 새로 발급한 등기부로 다시 확인해 주세요.');
  else if (issued.days_old > 7) flags.push(`등기부가 ${issued.days_old}일 전(${issued.date})에 열람·발급된 것입니다. 그 뒤의 변동은 반영되지 않았습니다.`);
  if (missingAmount.length) flags.push(`금액을 읽지 못한 선순위 권리가 ${missingAmount.length}건 있습니다 (${missingAmount.map((x) => `${x.section} ${x.rank}번`).join(', ')}). 직접 확인해 주세요.`);

  return {
    owner, live, flags, issued, address: registryAddress(text),
    senior_total_manwon: seniorTotal,
    senior_complete: missingAmount.length === 0,
    cleared_count: clearedG.size + clearedE.size,
    entries_read: gapE.length + eulE.length,
  };
}

// ---- end ./registry.mjs ----
// ---- inlined from ./input.mjs ----
// Input parser: turns what a broker types into the fields the agent needs.
// Accepts JSON (even with a registry pasted raw inside a string) or plain Korean lines:
//
//   인증키: (data.go.kr 키)
//   주소: 서울 마포구 아현동 마포래미안푸르지오 101동 1203호
//   전용면적: 84.9
//   보증금: 8억 5천
//   임대인: 홍길동            (선택)
//   선순위: 3억 6천           (선택, 등기부를 넣으면 등기부 합계를 씀)
//   유형: 아파트 | 오피스텔 | 빌라  (선택, 기본 아파트)
//   공시가격: 2억 5천         (선택, HUG 보증 참고 계산에 씀)
//   등기부:                   (선택, 이 줄 아래는 전부 등기부로 읽음)
//   ...
//
// Plain code, no model: the numbers a report rests on must come from here exactly.

// ---- inlined from ./districts.mjs ----
// Every 시군구 code the 실거래가 APIs accept (LAWD_CD), generated by bin/make-districts.py
// from the official 법정동코드 file (code.go.kr), 2026-12-05. Do not edit by hand.
export const DISTRICTS = [
  ['11110', '서울특별시 종로구'],
  ['11140', '서울특별시 중구'],
  ['11170', '서울특별시 용산구'],
  ['11200', '서울특별시 성동구'],
  ['11215', '서울특별시 광진구'],
  ['11230', '서울특별시 동대문구'],
  ['11260', '서울특별시 중랑구'],
  ['11290', '서울특별시 성북구'],
  ['11305', '서울특별시 강북구'],
  ['11320', '서울특별시 도봉구'],
  ['11350', '서울특별시 노원구'],
  ['11380', '서울특별시 은평구'],
  ['11410', '서울특별시 서대문구'],
  ['11440', '서울특별시 마포구'],
  ['11470', '서울특별시 양천구'],
  ['11500', '서울특별시 강서구'],
  ['11530', '서울특별시 구로구'],
  ['11545', '서울특별시 금천구'],
  ['11560', '서울특별시 영등포구'],
  ['11590', '서울특별시 동작구'],
  ['11620', '서울특별시 관악구'],
  ['11650', '서울특별시 서초구'],
  ['11680', '서울특별시 강남구'],
  ['11710', '서울특별시 송파구'],
  ['11740', '서울특별시 강동구'],
  ['12110', '전남광주통합특별시 목포시'],
  ['12130', '전남광주통합특별시 여수시'],
  ['12150', '전남광주통합특별시 순천시'],
  ['12170', '전남광주통합특별시 나주시'],
  ['12190', '전남광주통합특별시 광양시'],
  ['12210', '전남광주통합특별시 동구'],
  ['12240', '전남광주통합특별시 서구'],
  ['12270', '전남광주통합특별시 남구'],
  ['12300', '전남광주통합특별시 북구'],
  ['12330', '전남광주통합특별시 광산구'],
  ['12710', '전남광주통합특별시 담양군'],
  ['12720', '전남광주통합특별시 곡성군'],
  ['12730', '전남광주통합특별시 구례군'],
  ['12740', '전남광주통합특별시 고흥군'],
  ['12750', '전남광주통합특별시 보성군'],
  ['12760', '전남광주통합특별시 화순군'],
  ['12770', '전남광주통합특별시 장흥군'],
  ['12780', '전남광주통합특별시 강진군'],
  ['12790', '전남광주통합특별시 해남군'],
  ['12800', '전남광주통합특별시 영암군'],
  ['12810', '전남광주통합특별시 무안군'],
  ['12820', '전남광주통합특별시 함평군'],
  ['12830', '전남광주통합특별시 영광군'],
  ['12840', '전남광주통합특별시 장성군'],
  ['12850', '전남광주통합특별시 완도군'],
  ['12860', '전남광주통합특별시 진도군'],
  ['12870', '전남광주통합특별시 신안군'],
  ['26110', '부산광역시 중구'],
  ['26140', '부산광역시 서구'],
  ['26170', '부산광역시 동구'],
  ['26200', '부산광역시 영도구'],
  ['26230', '부산광역시 부산진구'],
  ['26260', '부산광역시 동래구'],
  ['26290', '부산광역시 남구'],
  ['26320', '부산광역시 북구'],
  ['26350', '부산광역시 해운대구'],
  ['26380', '부산광역시 사하구'],
  ['26410', '부산광역시 금정구'],
  ['26440', '부산광역시 강서구'],
  ['26470', '부산광역시 연제구'],
  ['26500', '부산광역시 수영구'],
  ['26530', '부산광역시 사상구'],
  ['26710', '부산광역시 기장군'],
  ['27110', '대구광역시 중구'],
  ['27140', '대구광역시 동구'],
  ['27170', '대구광역시 서구'],
  ['27200', '대구광역시 남구'],
  ['27230', '대구광역시 북구'],
  ['27260', '대구광역시 수성구'],
  ['27290', '대구광역시 달서구'],
  ['27710', '대구광역시 달성군'],
  ['27720', '대구광역시 군위군'],
  ['28125', '인천광역시 제물포구'],
  ['28155', '인천광역시 영종구'],
  ['28177', '인천광역시 미추홀구'],
  ['28185', '인천광역시 연수구'],
  ['28200', '인천광역시 남동구'],
  ['28237', '인천광역시 부평구'],
  ['28245', '인천광역시 계양구'],
  ['28275', '인천광역시 서해구'],
  ['28290', '인천광역시 검단구'],
  ['28710', '인천광역시 강화군'],
  ['28720', '인천광역시 옹진군'],
  ['30110', '대전광역시 동구'],
  ['30140', '대전광역시 중구'],
  ['30170', '대전광역시 서구'],
  ['30200', '대전광역시 유성구'],
  ['30230', '대전광역시 대덕구'],
  ['31110', '울산광역시 중구'],
  ['31140', '울산광역시 남구'],
  ['31170', '울산광역시 동구'],
  ['31200', '울산광역시 북구'],
  ['31710', '울산광역시 울주군'],
  ['36110', '세종특별자치시'],
  ['41111', '경기도 수원시 장안구'],
  ['41113', '경기도 수원시 권선구'],
  ['41115', '경기도 수원시 팔달구'],
  ['41117', '경기도 수원시 영통구'],
  ['41131', '경기도 성남시 수정구'],
  ['41133', '경기도 성남시 중원구'],
  ['41135', '경기도 성남시 분당구'],
  ['41150', '경기도 의정부시'],
  ['41171', '경기도 안양시 만안구'],
  ['41173', '경기도 안양시 동안구'],
  ['41192', '경기도 부천시 원미구'],
  ['41194', '경기도 부천시 소사구'],
  ['41196', '경기도 부천시 오정구'],
  ['41210', '경기도 광명시'],
  ['41220', '경기도 평택시'],
  ['41250', '경기도 동두천시'],
  ['41271', '경기도 안산시 상록구'],
  ['41273', '경기도 안산시 단원구'],
  ['41281', '경기도 고양시 덕양구'],
  ['41285', '경기도 고양시 일산동구'],
  ['41287', '경기도 고양시 일산서구'],
  ['41290', '경기도 과천시'],
  ['41310', '경기도 구리시'],
  ['41360', '경기도 남양주시'],
  ['41370', '경기도 오산시'],
  ['41390', '경기도 시흥시'],
  ['41410', '경기도 군포시'],
  ['41430', '경기도 의왕시'],
  ['41450', '경기도 하남시'],
  ['41461', '경기도 용인시 처인구'],
  ['41463', '경기도 용인시 기흥구'],
  ['41465', '경기도 용인시 수지구'],
  ['41480', '경기도 파주시'],
  ['41500', '경기도 이천시'],
  ['41550', '경기도 안성시'],
  ['41570', '경기도 김포시'],
  ['41591', '경기도 화성시 만세구'],
  ['41593', '경기도 화성시 효행구'],
  ['41595', '경기도 화성시 병점구'],
  ['41597', '경기도 화성시 동탄구'],
  ['41610', '경기도 광주시'],
  ['41630', '경기도 양주시'],
  ['41650', '경기도 포천시'],
  ['41670', '경기도 여주시'],
  ['41800', '경기도 연천군'],
  ['41820', '경기도 가평군'],
  ['41830', '경기도 양평군'],
  ['43111', '충청북도 청주시 상당구'],
  ['43112', '충청북도 청주시 서원구'],
  ['43113', '충청북도 청주시 흥덕구'],
  ['43114', '충청북도 청주시 청원구'],
  ['43130', '충청북도 충주시'],
  ['43150', '충청북도 제천시'],
  ['43720', '충청북도 보은군'],
  ['43730', '충청북도 옥천군'],
  ['43745', '충청북도 증평군'],
  ['43750', '충청북도 진천군'],
  ['43760', '충청북도 괴산군'],
  ['43770', '충청북도 음성군'],
  ['43800', '충청북도 단양군'],
  ['44131', '충청남도 천안시 동남구'],
  ['44133', '충청남도 천안시 서북구'],
  ['44150', '충청남도 공주시'],
  ['44180', '충청남도 보령시'],
  ['44200', '충청남도 아산시'],
  ['44210', '충청남도 서산시'],
  ['44230', '충청남도 논산시'],
  ['44250', '충청남도 계룡시'],
  ['44270', '충청남도 당진시'],
  ['44710', '충청남도 금산군'],
  ['44760', '충청남도 부여군'],
  ['44770', '충청남도 서천군'],
  ['44790', '충청남도 청양군'],
  ['44800', '충청남도 홍성군'],
  ['44810', '충청남도 예산군'],
  ['44825', '충청남도 태안군'],
  ['47111', '경상북도 포항시 남구'],
  ['47113', '경상북도 포항시 북구'],
  ['47130', '경상북도 경주시'],
  ['47150', '경상북도 김천시'],
  ['47170', '경상북도 안동시'],
  ['47190', '경상북도 구미시'],
  ['47210', '경상북도 영주시'],
  ['47230', '경상북도 영천시'],
  ['47250', '경상북도 상주시'],
  ['47280', '경상북도 문경시'],
  ['47290', '경상북도 경산시'],
  ['47730', '경상북도 의성군'],
  ['47750', '경상북도 청송군'],
  ['47760', '경상북도 영양군'],
  ['47770', '경상북도 영덕군'],
  ['47820', '경상북도 청도군'],
  ['47830', '경상북도 고령군'],
  ['47840', '경상북도 성주군'],
  ['47850', '경상북도 칠곡군'],
  ['47900', '경상북도 예천군'],
  ['47920', '경상북도 봉화군'],
  ['47930', '경상북도 울진군'],
  ['47940', '경상북도 울릉군'],
  ['48121', '경상남도 창원시 의창구'],
  ['48123', '경상남도 창원시 성산구'],
  ['48125', '경상남도 창원시 마산합포구'],
  ['48127', '경상남도 창원시 마산회원구'],
  ['48129', '경상남도 창원시 진해구'],
  ['48170', '경상남도 진주시'],
  ['48220', '경상남도 통영시'],
  ['48240', '경상남도 사천시'],
  ['48250', '경상남도 김해시'],
  ['48270', '경상남도 밀양시'],
  ['48310', '경상남도 거제시'],
  ['48330', '경상남도 양산시'],
  ['48720', '경상남도 의령군'],
  ['48730', '경상남도 함안군'],
  ['48740', '경상남도 창녕군'],
  ['48820', '경상남도 고성군'],
  ['48840', '경상남도 남해군'],
  ['48850', '경상남도 하동군'],
  ['48860', '경상남도 산청군'],
  ['48870', '경상남도 함양군'],
  ['48880', '경상남도 거창군'],
  ['48890', '경상남도 합천군'],
  ['50110', '제주특별자치도 제주시'],
  ['50130', '제주특별자치도 서귀포시'],
  ['51110', '강원특별자치도 춘천시'],
  ['51130', '강원특별자치도 원주시'],
  ['51150', '강원특별자치도 강릉시'],
  ['51170', '강원특별자치도 동해시'],
  ['51190', '강원특별자치도 태백시'],
  ['51210', '강원특별자치도 속초시'],
  ['51230', '강원특별자치도 삼척시'],
  ['51720', '강원특별자치도 홍천군'],
  ['51730', '강원특별자치도 횡성군'],
  ['51750', '강원특별자치도 영월군'],
  ['51760', '강원특별자치도 평창군'],
  ['51770', '강원특별자치도 정선군'],
  ['51780', '강원특별자치도 철원군'],
  ['51790', '강원특별자치도 화천군'],
  ['51800', '강원특별자치도 양구군'],
  ['51810', '강원특별자치도 인제군'],
  ['51820', '강원특별자치도 고성군'],
  ['51830', '강원특별자치도 양양군'],
  ['52111', '전북특별자치도 전주시 완산구'],
  ['52113', '전북특별자치도 전주시 덕진구'],
  ['52130', '전북특별자치도 군산시'],
  ['52140', '전북특별자치도 익산시'],
  ['52180', '전북특별자치도 정읍시'],
  ['52190', '전북특별자치도 남원시'],
  ['52210', '전북특별자치도 김제시'],
  ['52710', '전북특별자치도 완주군'],
  ['52720', '전북특별자치도 진안군'],
  ['52730', '전북특별자치도 무주군'],
  ['52740', '전북특별자치도 장수군'],
  ['52750', '전북특별자치도 임실군'],
  ['52770', '전북특별자치도 순창군'],
  ['52790', '전북특별자치도 고창군'],
  ['52800', '전북특별자치도 부안군'],
];

// ---- end ./districts.mjs ----

// 시·도 as people write them -> the official prefix used in DISTRICTS.
const SIDO = {
  '서울특별시': ['서울', '서울시', '서울특별시'], '부산광역시': ['부산', '부산시', '부산광역시'],
  '대구광역시': ['대구', '대구시', '대구광역시'], '인천광역시': ['인천', '인천시', '인천광역시'],
  '광주광역시': ['광주광역시'], '대전광역시': ['대전', '대전시', '대전광역시'],
  '울산광역시': ['울산', '울산시', '울산광역시'], '세종특별자치시': ['세종', '세종시', '세종특별자치시'],
  '경기도': ['경기', '경기도'], '강원특별자치도': ['강원', '강원도', '강원특별자치도'],
  '충청북도': ['충북', '충청북도'], '충청남도': ['충남', '충청남도'],
  '전북특별자치도': ['전북', '전라북도', '전북특별자치도'], '전라남도': ['전남', '전라남도'],
  '경상북도': ['경북', '경상북도'], '경상남도': ['경남', '경상남도'],
  '제주특별자치도': ['제주도', '제주특별자치도'],
};
const SIDO_OF = Object.fromEntries(Object.entries(SIDO).flatMap(([full, al]) => al.map((a) => [a, full])));
const DIST = DISTRICTS.map(([code, name]) => {
  const [sido, ...parts] = name.split(' ');
  return { code, name, sido, parts: parts.length ? parts : [sido] };
});
// New districts from a recent reorganisation: deals before it may sit under the old codes.
export const NEW_DISTRICTS = new Set(['28125', '28155', '28275', '28290']);

// Kept for older callers: Seoul's 25 구.
export const SEOUL_GU = Object.fromEntries(DIST.filter((d) => d.sido === '서울특별시').map((d) => [d.parts[0], d.code]));

// Finds the 시군구 in a list of words. Returns { code, name, used: Set(index) } or { error }.
// Never guesses: a name found in several 시·도 (중구, 동구, 강서구 ...) needs the 시·도.
export function resolveDistrict(tokens) {
  const used = new Set();
  let sido = null;
  tokens.forEach((t, i) => { if (!sido && SIDO_OF[t]) { sido = SIDO_OF[t]; used.add(i); } });
  if (sido === '세종특별자치시') return { code: '36110', name: '세종특별자치시', used };
  const pool = DIST.filter((d) => !sido || d.sido === sido);
  const hits = [];
  for (const d of pool) {
    const last = d.parts[d.parts.length - 1];
    const i = tokens.findIndex((t, k) => !used.has(k) && t === last);
    if (i < 0) continue;
    const full = d.parts.length === 1 || tokens[i - 1] === d.parts[0];
    hits.push({ d, i, full });
  }
  let best = hits.length > 1 && hits.some((h) => h.full && h.d.parts.length > 1) ? hits.filter((h) => h.full) : hits;
  if (best.length > 1 && !sido) {
    return { error: `"${best[0].d.parts.at(-1)}"는 여러 곳에 있습니다 (${best.map((h) => h.d.name).join(', ')}). 시·도를 함께 적어 주세요.` };
  }
  if (best.length === 1) {
    const { d, i } = best[0];
    used.add(i); if (d.parts.length > 1 && tokens[i - 1] === d.parts[0]) used.add(i - 1);
    return { code: d.code, name: d.name, short: d.parts.join(' '), used };
  }
  const city = pool.filter((d) => d.parts.length > 1 && tokens.includes(d.parts[0]));
  if (city.length) return { error: `${city[0].parts[0]}는 구까지 적어 주세요 (${city.map((d) => d.parts[1]).join(', ')}).` };
  return { error: null };
}

// Money as a broker writes it -> 만원. Returns null if it can't be read with certainty.
// "8억" 80000, "8억 5천" 85000, "8억5천만원" 85000, "8.5억" 85000, "3억 2,500만" 32500,
// "5천만원" 5000, "85,000만원" 85000, "850,000,000원" 85000, a bare number = 만원 (as in JSON).
export function parseMoney(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  let t = String(raw ?? '').replace(/[\s,]/g, '').replace(/원$/, '');
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) {
    const n = Number(t);
    return n >= 1e6 ? Math.round(n / 10000) : n; // 850000000 is won; 85000 is 만원
  }
  let m = t.match(/^(\d+(?:\.\d+)?)억(?:(\d+(?:\.\d+)?)(천)?(만)?)?$/);
  if (m) {
    const eok = Number(m[1]) * 10000;
    if (m[2] == null) return Math.round(eok);
    const rest = Number(m[2]) * (m[3] ? 1000 : 1);
    if (!m[3] && !m[4] && rest < 10 && !/\./.test(m[2])) return null; // "8억5" is ambiguous
    return Math.round(eok + rest);
  }
  m = t.match(/^(\d+(?:\.\d+)?)천(만)?$/);
  if (m) return Math.round(Number(m[1]) * 1000);
  m = t.match(/^(\d+(?:\.\d+)?)만$/);
  if (m) return Math.round(Number(m[1]));
  return null;
}

// Area in ㎡. 평 is refused: brokers usually mean 공급면적 in 평, and the price data uses 전용면적.
export function parseArea(raw) {
  const t = String(raw ?? '').replace(/\s/g, '');
  if (/평/.test(t)) return { error: '전용면적을 ㎡로 넣어 주세요 (평은 보통 공급면적이라 실거래가의 전용면적과 맞지 않습니다).' };
  const m = t.match(/^(\d+(?:\.\d+)?)(㎡|m2|m²|제곱미터)?$/i);
  return m ? { value: Number(m[1]) } : { error: `전용면적 "${raw}"을 읽지 못했습니다. 예: 84.9` };
}

// "서울 마포구 아현동 마포래미안푸르지오 101동 1203호" -> parts. Works for all of Korea,
// lot (지번) or road (도로명) addresses: road name + number is dropped, a lot number is kept.
export function parseAddress(raw) {
  const tokens = String(raw ?? '').replace(/[,()]/g, ' ').split(/\s+/).filter(Boolean);
  const out = { gu: '', lawd_cd: '', dong: '', apt_name: '', bldg_dong: null, ho: null, jibun: null };
  const dist = resolveDistrict(tokens);
  if (dist.error) out.error = dist.error;
  const used = dist.used || new Set();
  if (dist.code) { out.gu = dist.short || dist.name; out.lawd_cd = dist.code; }
  const after = dist.code ? Math.max(-1, ...used) : -1;
  const rest = [];
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (used.has(i) || SIDO_OF[tk]) continue;
    if (!out.dong && i > after && /^[가-힣]+\d*(동|가|읍|면)$/.test(tk)) {
      out.dong = /(읍|면)$/.test(tk) && /^[가-힣]+\d*리$/.test(tokens[i + 1] || '') ? `${tk}${tokens[++i]}` : tk;
      continue;
    }
    if (/^[가-힣A-Za-z0-9]+(로|길)$/.test(tk) && /^\d+(-\d+)?$/.test(tokens[i + 1] || '')) { i++; continue; } // road address
    let m = tk.match(/^제?(\d+)동$/); if (m) { out.bldg_dong = m[1]; continue; }
    m = tk.match(/^제?(\d+)호$/); if (m) { out.ho = m[1]; continue; }
    m = tk.match(/^(산?\d+(?:-\d+)?)(번지)?$/); if (m) { if (!out.jibun) out.jibun = m[1]; continue; }
    rest.push(tk);
  }
  out.apt_name = rest.join('');
  return out;
}

const KEYS = [
  ['data_go_kr_key', /^(인증키|서비스키|키|data_go_kr_key|key)$/i],
  ['address', /^(주소|address)$/i],
  ['gu', /^(구|gu)$/i],
  ['dong', /^(동|법정동|dong)$/i],
  ['apt_name', /^(단지|단지명|아파트|apt_name)$/i],
  ['area_m2', /^(전용면적|전용|면적|area|area_m2)$/i],
  ['deposit_manwon', /^(보증금|전세금|deposit|deposit_manwon)$/i],
  ['senior_debt_manwon', /^(선순위|선순위채권|채권최고액|senior_debt_manwon)$/i],
  ['landlord_name', /^(임대인|집주인|landlord|landlord_name)$/i],
  ['months', /^(기간|개월|months)$/i],
  ['property_type', /^(유형|종류|주택유형|type|property_type)$/i],
  ['official_price_manwon', /^(공시가격|공시가|공동주택가격|official_price_manwon)$/i],
  ['jibun', /^(지번|jibun)$/i],
];
const REGISTRY_KEY = /^(등기부|등기부등본|등기사항전부증명서|registry|registry_text)$/i;

// JSON with raw newlines or tabs inside strings (a pasted registry) -> escape them, then parse.
function lenientJson(text) {
  try { return JSON.parse(text); } catch {}
  let out = '', inStr = false, esc = false;
  for (const ch of text) {
    if (inStr) {
      if (esc) { esc = false; out += ch; continue; }
      if (ch === '\\') { esc = true; out += ch; continue; }
      if (ch === '"') inStr = false;
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') continue;
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  try { return JSON.parse(out); } catch { return null; }
}

// Returns a plain object with the JSON field names, or null if nothing was recognised.
export function parseInputText(input) {
  const text = String(input ?? '').replace(/\r/g, '').trim();
  if (!text) return null;
  if (text.startsWith('{')) {
    const j = lenientJson(text);
    return j && typeof j === 'object' ? expandAddress(j) : null;
  }
  const p = {};
  const loose = []; // lines without a label: read as free text below
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*([^:：]{1,20})\s*[:：]\s*(.*)$/);
    if (!m) { if (lines[i].trim()) loose.push(lines[i]); continue; }
    const label = m[1].replace(/\s/g, '');
    if (REGISTRY_KEY.test(label)) { p.registry_text = [m[2], ...lines.slice(i + 1)].join('\n').trim(); break; }
    const hit = KEYS.find(([, re]) => re.test(label));
    if (hit && hit[0] === 'data_go_kr_key' && /\s/.test(m[2].trim())) {
      // "인증키: KEY 서울 마포구 ..." on one line: a key has no spaces, the rest is free text
      const [k, ...rest] = m[2].trim().split(/\s+/);
      p.data_go_kr_key = k; loose.push(rest.join(' '));
    } else if (hit) p[hit[0]] = m[2].trim();
  }
  if (!Object.keys(p).length) return freeForm(text);
  if (loose.length) {
    const f = freeForm(loose.join(' '), true);
    if (f) for (const [k, v] of Object.entries(f)) if (p[k] == null || p[k] === '') p[k] = v; // labelled lines win
  }
  return expandAddress(p);
}

// No labels at all: "서울 마포구 아현동 마포래미안푸르지오 전용 84.9 전세 8억 5천".
// Picks out the key, type, area and money in code; what's left is the address.
// Returns null unless it finds a deposit and an address, so a stray "hello" still gets the template.
const FREE_MONEY = '(\\d+(?:\\.\\d+)?\\s?억(?:\\s?\\d[\\d,]*(?:\\.\\d+)?\\s?천?\\s?만?)?\\s?원?|\\d[\\d,]*\\s?천?\\s?만\\s?원?)';
function freeForm(text, partial = false) {
  let t = ` ${text.replace(/\s+/g, ' ')} `;
  const p = {};
  const take = (re, fn) => { t = t.replace(re, (...m) => { fn(m); return ' '; }); };
  take(/\s([A-Za-z0-9+/%=]{40,})(?=\s)/, (m) => { p.data_go_kr_key = m[1]; });
  take(/\s(아파트|오피스텔|빌라|연립|다세대)(?=\s)/, (m) => { p.property_type = m[1]; });
  take(/\s(?:전용(?:면적)?\s?)?(\d+(?:\.\d+)?)\s?(?:㎡|m2|m²|제곱미터)(?=\s)/i, (m) => { p.area_m2 = m[1]; });
  if (!p.area_m2) take(/\s전용(?:면적)?\s?(\d+(?:\.\d+)?)(?=\s)/, (m) => { p.area_m2 = m[1]; });
  if (!p.area_m2) take(/\s(\d+)\s?평형?(?=\s)/, (m) => { p.area_m2 = `${m[1]}평`; });
  take(new RegExp(`\\s(?:선순위|채권최고액)\\s?${FREE_MONEY}(?=\\s)`), (m) => { p.senior_debt_manwon = m[1]; });
  take(new RegExp(`\\s(?:(?:전세\\s?)?보증금|전세금|전세)?\\s?${FREE_MONEY}(?=\\s)`), (m) => { p.deposit_manwon = m[1]; });
  t = t.replace(/\s(전세|보증금|월세)(?=\s)/g, ' ').trim();
  if (t) p.address = t;
  if (!partial && (!p.deposit_manwon || !t)) return null;
  return expandAddress(p);
}

// "address" -> gu, lawd_cd, dong, apt_name, jibun, bldg_dong, ho (explicit fields win).
function expandAddress(p) {
  if (p.address) {
    const a = parseAddress(p.address);
    for (const k of ['gu', 'lawd_cd', 'dong', 'apt_name', 'jibun']) if (!p[k] && a[k]) p[k] = a[k];
    if (a.bldg_dong) p.bldg_dong = a.bldg_dong;
    if (a.ho) p.ho = a.ho;
    if (a.error && !p.lawd_cd) p.address_error = a.error;
    delete p.address;
  }
  return p;
}

// ---- end ./input.mjs ----
// ---- inlined from ./ledger.mjs ----
// Building ledger (건축물대장) from data.go.kr 건축HUB, same host as the price data.
// Field names below are from the published spec and still need checking against a real
// response (PLAN v0.3/v0.4). Plain code: we only read and compare fields, never guess.
//
// Lot codes come from the matched price row: sggCd (5), umdCd (5), bonbun, bubun.

// ---- inlined from ./net.mjs ----
// One place for network calls: a time limit and one retry on network errors.
// No AbortSignal is passed, because the Druve brokered fetch may not accept one.
const TIMEOUT_MS = 20000;

export async function getText(url, tries = 2) {
  let last;
  for (let i = 0; i < tries; i++) {
    let timer;
    try {
      const res = await Promise.race([
        fetch(url),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('공공데이터포털 응답 시간 초과')), TIMEOUT_MS); }),
      ]);
      return { ok: res.ok, status: res.status, body: await res.text() };
    } catch (e) {
      last = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}

// ---- end ./net.mjs ----

const LEDGER = 'https://apis.data.go.kr/1613000/BldRgstHubService';
const RESIDENTIAL = /공동주택|아파트|연립|다세대|단독주택|다가구|다중주택|오피스텔/;

const items = (xml) => [...String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
  const row = {};
  for (const f of m[1].matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)) row[f[1]] = f[2].trim();
  return row;
});
const errOf = (xml) => {
  const t = String(xml || '');
  const auth = (t.match(/<returnAuthMsg>([\s\S]*?)<\/returnAuthMsg>/) || [])[1];
  if (auth) return auth.trim();
  const code = (t.match(/<resultCode>([\s\S]*?)<\/resultCode>/) || [])[1];
  if (code && !['00', '000'].includes(code.trim())) return (t.match(/<resultMsg>([\s\S]*?)<\/resultMsg>/) || [])[1] || code;
  return null;
};
const pad4 = (x) => String(Number(String(x || '0').replace(/\D/g, '') || 0)).padStart(4, '0');
const digits = (x) => String(x || '').replace(/\D/g, '');

// Lot codes from a price row, or null if the row doesn't carry them. Villa and officetel rows
// may give only "jibun" (123-45) instead of bonbun/bubun; 산 lots use platGbCd 1.
export function lotOf(row) {
  const sgg = digits(row?.sggCd), umd = digits(row?.umdCd);
  if (sgg.length !== 5 || umd.length !== 5) return null;
  if (digits(row?.bonbun)) return { sigunguCd: sgg, bjdongCd: umd, platGbCd: '0', bun: pad4(row.bonbun), ji: pad4(row.bubun) };
  const m = String(row?.jibun || '').trim().match(/^(산)?\s*(\d+)(?:-(\d+))?$/);
  if (!m) return null;
  return { sigunguCd: sgg, bjdongCd: umd, platGbCd: m[1] ? '1' : '0', bun: pad4(m[2]), ji: pad4(m[3]) };
}

export function ledgerUrl(op, key, lot, extra = {}) {
  const q = new URLSearchParams({ sigunguCd: lot.sigunguCd, bjdongCd: lot.bjdongCd, platGbCd: lot.platGbCd || '0', bun: lot.bun, ji: lot.ji, numOfRows: '100', pageNo: '1', ...extra });
  const k = /%[0-9A-Fa-f]{2}/.test(key) ? key : encodeURIComponent(key);
  return `${LEDGER}/${op}?serviceKey=${k}&${q}`;
}

const sameDong = (a, b) => digits(a) && digits(a) === digits(b);
const ymd = (d) => (/^\d{8}$/.test(d || '') ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : null);

// Reads the title pages (표제부) and, when 동/호 are known, the unit page (전유부).
export function readLedger(titleItems, unitItems, inp) {
  const out = { buildings: titleItems.length, facts: [], flags: [] };
  // An officetel is a 업무시설 by law; that alone is not a warning for an officetel search.
  const homeUse = (u) => RESIDENTIAL.test(u) || (inp.type === 'offi' && /업무시설|오피스텔/.test(u));
  if (!titleItems.length) { out.flags.push('건축물대장 표제부를 찾지 못했습니다. 정부24에서 건축물대장을 직접 확인해 주세요.'); return out; }
  const pick = (inp.bldgDong && titleItems.find((x) => sameDong(x.dongNm, inp.bldgDong))) || (titleItems.length === 1 ? titleItems[0] : null);
  if (pick) {
    out.facts.push(`${pick.dongNm || pick.bldNm || '해당 동'}: 주용도 ${pick.mainPurpsCdNm || '미기재'}, 사용승인일 ${ymd(pick.useAprDay) || '미기재'}, 지상 ${pick.grndFlrCnt || '?'}층/지하 ${pick.ugrndFlrCnt || '?'}층, 대장 종류 ${pick.regstrKindCdNm || '미기재'}`);
    if (pick.mainPurpsCdNm && !homeUse(pick.mainPurpsCdNm)) out.flags.push(`건축물대장상 주용도가 "${pick.mainPurpsCdNm}"입니다. 주거용이 아니면 전세보증보험·대출이 거절될 수 있어 확인이 필요합니다.`);
  } else {
    const uses = [...new Set(titleItems.map((x) => x.mainPurpsCdNm).filter(Boolean))];
    out.facts.push(`표제부 ${titleItems.length}개 동, 주용도: ${uses.join(', ') || '미기재'} (동을 입력하면 해당 동만 봅니다)`);
    const non = uses.filter((u) => !homeUse(u));
    if (non.length) out.flags.push(`단지 안에 주거용이 아닌 주용도(${non.join(', ')})의 동이 있습니다. 해당 호실의 용도를 확인해 주세요.`);
  }
  if (inp.ho) {
    const unit = unitItems.filter((x) => /전유/.test(x.exposPubuseGbCdNm || '전유'))
      .filter((x) => (!inp.bldgDong || sameDong(x.dongNm, inp.bldgDong)) && sameDong(x.hoNm, inp.ho));
    if (!unit.length) out.flags.push(`건축물대장 전유부에서 ${inp.bldgDong ? `${inp.bldgDong}동 ` : ''}${inp.ho}호를 찾지 못했습니다.`);
    else {
      const use = unit[0].mainPurpsCdNm || unit[0].etcPurps || '';
      const area = unit.reduce((s, x) => s + (Number(x.area) || 0), 0);
      out.facts.push(`${inp.ho}호 전유부분: 용도 ${use || '미기재'}, 면적 ${Math.round(area * 100) / 100}㎡`);
      if (use && !RESIDENTIAL.test(use)) out.flags.push(`${inp.ho}호의 건축물대장 용도가 "${use}"입니다. 주거용이 아니면 전세보증보험·대출이 거절될 수 있습니다.`);
      if (area > 0 && inp.area > 0 && Math.abs(area - inp.area) > 1) out.flags.push(`입력한 전용면적(${inp.area}㎡)과 건축물대장 전유면적(${Math.round(area * 100) / 100}㎡)이 1㎡ 넘게 다릅니다.`);
    }
  }
  return out;
}

// Fetches and reads. Never throws: a ledger problem becomes a line in the report.
export async function fetchLedger(key, row, inp) {
  const lot = lotOf(row);
  if (!lot) return { facts: [], flags: [], skipped: '실거래 자료에 지번 코드가 없어 건축물대장을 조회하지 않았습니다.' };
  try {
    const tXml = (await getText(ledgerUrl('getBrTitleInfo', key, lot))).body;
    const e1 = errOf(tXml);
    if (e1) return { facts: [], flags: [], skipped: `건축물대장 조회 실패: ${e1} (건축HUB 활용신청 여부를 확인해 주세요)` };
    let unitItems = [];
    if (inp.ho) {
      const extra = { hoNm: `${inp.ho}호` };
      if (inp.bldgDong) extra.dongNm = `${inp.bldgDong}동`;
      const uXml = (await getText(ledgerUrl('getBrExposPubuseAreaInfo', key, lot, extra))).body;
      if (!errOf(uXml)) unitItems = items(uXml);
    }
    return { ...readLedger(items(tXml), unitItems, inp), lot };
  } catch (err) {
    return { facts: [], flags: [], skipped: `건축물대장 조회 실패: ${err.message}` };
  }
}

// ---- end ./ledger.mjs ----
// ---- inlined from ./match.mjs ----
// Picking the right building out of a district's transactions. Plain code, no model.
//
// The price APIs return every deal in a 시군구, and names are written loosely ("e편한세상" vs
// "이편한세상", "한신(1차)" vs "한신1차"). Rules:
//   1. An exact match (after normalising) wins.
//   2. A partial match is used only if it points to exactly one building.
//   3. Several candidates -> ask the broker to pick (never average two complexes together).
//   4. Nothing -> show the closest names that actually traded there.
// A building is identified by its name AND its 법정동, so "현대" in two dongs stays two buildings.

const BRANDS = [
  [/e-?편한세상/gi, '이편한세상'], [/i-?park/gi, '아이파크'], [/hill\s*state/gi, '힐스테이트'],
  [/the\s*(#|샵)|더#/gi, '더샵'], [/prugio/gi, '푸르지오'], [/raemian/gi, '래미안'], [/castle/gi, '캐슬'],
  [/xi/gi, '자이'], [/view/gi, '뷰'], [/sk/gi, '에스케이'], [/lg/gi, '엘지'], [/gs/gi, '지에스'],
  [/kcc/gi, '케이씨씨'], [/lh/gi, '엘에이치'],
];

export function normName(s) {
  let t = String(s || '').toLowerCase();
  for (const [re, to] of BRANDS) t = t.replace(re, to);
  return t.replace(/[()[\]{}·.,'"_\-\s]/g, '').replace(/^제(?=\d)/, '').replace(/(아파트|오피스텔)$/, '');
}

export const rowName = (r) => r.aptNm || r.offiNm || r.mhouseNm || '';
export const lotKey = (j) => String(j || '').replace(/\s|번지/g, '').replace(/-0+$/, '');
export const keyOf = (r) => `${String(r.umdNm || '').trim()}|${rowName(r)}`;

export function sameDongName(rowDong, dong) {
  const a = normName(rowDong), b = normName(dong);
  if (a === b) return true;
  return /[읍면]/.test(b) && (a.startsWith(b) || b.startsWith(a)); // 배방읍 vs 배방읍공수리
}

// Similarity of two names by shared 2-letter pieces (Dice coefficient), 0..1.
function dice(a, b) {
  if (!a || !b) return 0;
  const grams = (s) => { const g = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; };
  const A = grams(a), B = grams(b);
  let hit = 0;
  for (const [k, n] of A) hit += Math.min(n, B.get(k) || 0);
  const total = Math.max(1, a.length - 1 + b.length - 1);
  return (2 * hit) / total;
}

const label = (k) => { const [dong, name] = k.split('|'); return dong ? `${name} (${dong})` : name; };

// rows: trade + rent rows together (rent rows carry `deposit`).
// Returns { keys:Set, names:[...] } | { ambiguous:[{label, sales, rents}] } | { none:[...] }.
export function pickComplex(rows, inp) {
  const pool = rows.filter((r) => rowName(r) && (!inp.dong || !r.umdNm || sameDongName(r.umdNm, inp.dong)));
  const stats = new Map();
  for (const r of pool) {
    const k = keyOf(r);
    const s = stats.get(k) || { sales: 0, rents: 0, lots: new Set() };
    if (r.deposit != null) s.rents++; else s.sales++;
    if (r.jibun) s.lots.add(lotKey(r.jibun));
    stats.set(k, s);
  }
  const keys = [...stats.keys()];
  const info = (k) => ({ label: label(k), sales: stats.get(k).sales, rents: stats.get(k).rents });
  const lot = inp.jibun ? lotKey(inp.jibun) : null;
  const byLot = lot ? keys.filter((k) => stats.get(k).lots.has(lot)) : [];
  const want = normName(inp.aptName);
  const done = (list) => ({ keys: new Set(list), names: [...new Set(list.map((k) => k.split('|')[1]))] });

  if (want) {
    const exact = keys.filter((k) => normName(k.split('|')[1]) === want);
    if (exact.length === 1 || (exact.length > 1 && inp.dong)) return done([...exact, ...byLot]);
    if (exact.length > 1) return { ambiguous: exact.map(info) }; // same name in two dongs
    const part = keys.filter((k) => { const a = normName(k.split('|')[1]); return a.length >= 2 && (a.includes(want) || want.includes(a)); });
    if (part.length === 1) return done([...part, ...byLot]);
    if (part.length > 1 && byLot.length) { const both = part.filter((k) => byLot.includes(k)); if (both.length) return done(both); }
    if (part.length > 1) return { ambiguous: part.map(info).sort((x, y) => y.sales + y.rents - x.sales - x.rents) };
  }
  if (byLot.length) return done(byLot);
  const none = keys.map((k) => ({ ...info(k), score: dice(normName(k.split('|')[1]), want) }))
    .filter((x) => !want || x.score >= 0.25)
    .sort((x, y) => y.score - x.score || y.sales + y.rents - x.sales - x.rents)
    .slice(0, 5);
  return { none };
}

// The 전용면적 sizes that traded in the chosen building, most common first.
export function sizesOf(rows, keys) {
  const m = new Map();
  for (const r of rows) {
    if (!keys.has(keyOf(r))) continue;
    const a = Number(String(r.excluUseAr || '').replace(/,/g, ''));
    if (!(a > 0)) continue;
    const k = (Math.round(a * 100) / 100).toFixed(2);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((x, y) => y[1] - x[1]).map(([area, n]) => ({ area: Number(area), n }));
}

// ---- end ./match.mjs ----

const HOST = 'https://apis.data.go.kr/1613000';
// Endpoint paths checked live on 5 Dec 2026 (each answers with a key error, not a 404).
export const TYPES = {
  apt: { label: '아파트', trade: `${HOST}/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev`, rent: `${HOST}/RTMSDataSvcAptRent/getRTMSDataSvcAptRent`,
    apis: ['국토교통부_아파트 매매 실거래가 상세 자료', '국토교통부_아파트 전월세 실거래가 자료'] },
  offi: { label: '오피스텔', trade: `${HOST}/RTMSDataSvcOffiTrade/getRTMSDataSvcOffiTrade`, rent: `${HOST}/RTMSDataSvcOffiRent/getRTMSDataSvcOffiRent`,
    apis: ['국토교통부_오피스텔 매매 실거래가 자료', '국토교통부_오피스텔 전월세 실거래가 자료'] },
  villa: { label: '연립·다세대(빌라)', trade: `${HOST}/RTMSDataSvcRHTrade2/getRTMSDataSvcRHTrade2`, rent: `${HOST}/RTMSDataSvcRHRent/getRTMSDataSvcRHRent`,
    apis: ['국토교통부_연립다세대 매매 실거래가 자료', '국토교통부_연립다세대 전월세 실거래가 자료'] },
};
const TRADE_URL = TYPES.apt.trade;
const RENT_URL = TYPES.apt.rent;

// "아파트" | "오피스텔" | "빌라" ... -> type key. Unknown text -> null (we say so, never guess).
export function typeOf(raw, name = '') {
  const t = String(raw || '').replace(/\s/g, '');
  if (/오피스텔/.test(t)) return 'offi';
  if (/빌라|연립|다세대/.test(t)) return 'villa';
  if (/아파트/.test(t)) return 'apt';
  if (t) return null;
  return /오피스텔/.test(name) ? 'offi' : 'apt';
}
const ROWS = 1000;
const MAX_PAGES = 10;
const MIN_SALES = 3; // fewer comparable sales than this = weak evidence


const TEMPLATE = `인증키: (공공데이터포털 Decoding 키)
주소: 서울 마포구 아현동 마포래미안푸르지오 101동 1203호
전용면적: 84.9
보증금: 8억
유형: 아파트      (선택: 아파트, 오피스텔, 빌라. 기본은 아파트)
임대인: 홍길동    (선택)
공시가격: 6억     (선택, HUG 보증 참고 계산에 씀)
등기부:           (선택, 이 줄 아래에 등기사항전부증명서 내용을 그대로 붙여 넣기)`;

const SETUP = `아래처럼 한 줄에 하나씩 입력해 주세요. JSON도 됩니다.\n\n${TEMPLATE}\n\n`
  + `인증키는 무료입니다: data.go.kr 로그인 → 아래 API 활용신청(자동 승인) → 마이페이지의 Decoding 키를 붙여 넣으세요.\n`
  + `- 아파트: ${TYPES.apt.apis.join(', ')}\n- 오피스텔: ${TYPES.offi.apis.join(', ')}\n- 빌라: ${TYPES.villa.apis.join(', ')}\n`
  + `- 건축물대장(모든 유형, 선택): 국토교통부_건축HUB_건축물대장정보 서비스`;

// ---------- input ----------

const DISTRICT_NAME = Object.fromEntries(DISTRICTS);

export function readInput(input, providerConfig = {}) {
  const p = parseInputText(input);
  if (!p || typeof p !== 'object') return { error: SETUP };

  const key = String(p.data_go_kr_key || providerConfig.dataGoKrKey || '').trim();
  const gu = String(p.gu || '').trim();
  let lawd = String(p.lawd_cd || '').trim();
  let district = null;
  if (!lawd && gu) {
    const r = resolveDistrict(gu.split(/\s+/));
    if (r.code) { lawd = r.code; district = r.name; } else if (r.error) p.address_error = r.error;
  }
  const aptName = String(p.apt_name || '').trim();
  const jibun = p.jibun ? String(p.jibun).replace(/번지$/, '').trim() : null;
  const type = typeOf(p.property_type, aptName);
  const official = p.official_price_manwon == null || p.official_price_manwon === '' ? null : parseMoney(p.official_price_manwon);
  const areaR = p.area_m2 == null || p.area_m2 === '' ? { error: null } : parseArea(p.area_m2);
  const area = areaR.value;
  const deposit = parseMoney(p.deposit_manwon);
  const debtRaw = p.senior_debt_manwon;
  const debt = debtRaw == null || debtRaw === '' ? null : parseMoney(debtRaw);
  let months = Number(p.months || 12);
  if (!Number.isFinite(months)) months = 12;
  months = Math.min(24, Math.max(3, Math.floor(months)));

  const missing = [];
  if (!key) missing.push('인증키 (공공데이터포털 data_go_kr_key)');
  if (type === null) missing.push(`유형 "${p.property_type}"은 아직 지원하지 않습니다. 아파트, 오피스텔, 빌라(연립·다세대) 중에서 골라 주세요. 단독·다가구는 호실별 등기와 시세가 없어 이 리포트로 판단하기 어렵습니다`);
  if (!/^\d{5}$/.test(lawd)) missing.push(p.address_error || (gu ? `지역 "${gu}"를 찾지 못했습니다. 시·도와 시·군·구를 함께 적거나 lawd_cd(5자리)를 넣어 주세요` : '주소의 시·군·구 (예: 서울 마포구)'));
  if (!aptName && !jibun) missing.push(type === 'villa' ? '건물명이나 지번 (예: 화곡동 123-45)' : '단지명 (주소에 포함)');
  // No area, or 평: not an error. After the data comes back we list the sizes that really traded.
  const pyeong = /평/.test(String(p.area_m2 || '')) ? String(p.area_m2).trim() : null;
  if (areaR.error && !pyeong) missing.push(areaR.error);
  if (!(deposit > 0)) missing.push(p.deposit_manwon ? `보증금 "${p.deposit_manwon}"을 읽지 못했습니다. 예: 8억, 8억 5천, 85000(만원)` : '보증금');
  if (debtRaw != null && debtRaw !== '' && !(debt >= 0)) missing.push(`선순위 "${debtRaw}"을 읽지 못했습니다. 예: 3억 6천`);
  if (p.official_price_manwon != null && p.official_price_manwon !== '' && !(official > 0)) missing.push(`공시가격 "${p.official_price_manwon}"을 읽지 못했습니다. 예: 2억 5천`);
  if (missing.length) return { error: `입력이 부족합니다:\n- ${missing.join('\n- ')}\n\n${SETUP}` };

  const registryText = String(p.registry_text || '').trim();
  const landlord = String(p.landlord_name || '').trim();
  if (!district) district = (DISTRICT_NAME[lawd] || gu || lawd);
  return { key, gu, lawd, district, dong: String(p.dong || '').trim(), aptName, jibun, type, official, area: area > 0 ? area : null, pyeong, deposit, debt, months, registryText, landlord,
    bldgDong: p.bldg_dong || null, ho: p.ho || null };
}

// ---------- data.go.kr ----------

// Last N contract months, newest first, as YYYYMM in Korea time.
export function monthList(n, now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  let y = kst.getUTCFullYear();
  let m = kst.getUTCMonth() + 1;
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(`${y}${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? m[1].trim() : '';
};

// Parses one data.go.kr XML page. Throws with a readable message on API errors.
export function parsePage(xml) {
  const text = String(xml || '');
  const auth = tag(text, 'returnAuthMsg') || tag(text, 'errMsg');
  if (auth) throw new Error(`공공데이터포털 오류: ${auth}`);
  const code = tag(text, 'resultCode');
  if (code && !['00', '000'].includes(code)) throw new Error(`공공데이터포털 오류 ${code}: ${tag(text, 'resultMsg')}`);
  if (!code && !/<item>/.test(text) && !/<totalCount>/.test(text)) {
    throw new Error('공공데이터포털 응답을 읽지 못했습니다 (인증키나 활용신청을 확인해 주세요).');
  }
  const items = [...text.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const row = {};
    for (const f of m[1].matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)) row[f[1]] = f[2].trim();
    return row;
  });
  return { items, total: Number(tag(text, 'totalCount') || items.length) };
}

function keyParam(key) {
  return /%[0-9A-Fa-f]{2}/.test(key) ? key : encodeURIComponent(key); // accept Encoding or Decoding key
}

async function fetchMonth(url, key, lawd, ymd) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const q = `${url}?serviceKey=${keyParam(key)}&LAWD_CD=${lawd}&DEAL_YMD=${ymd}&pageNo=${page}&numOfRows=${ROWS}`;
    const { ok, status, body } = await getText(q);
    if (!ok && !body) throw new Error(`공공데이터포털 HTTP ${status}`);
    const { items, total } = parsePage(body);
    rows.push(...items);
    if (rows.length >= total || items.length < ROWS) break;
  }
  return rows;
}

async function fetchAll(url, key, lawd, months) {
  const out = [];
  const queue = [...months];
  const worker = async () => {
    while (queue.length) out.push(...await fetchMonth(url, key, lawd, queue.shift()));
  };
  await Promise.all([worker(), worker(), worker()]);
  return out;
}

// ---------- matching and maths (no model here) ----------

const norm = normName;
const num = (s) => Number(String(s || '').replace(/,/g, '').trim());

// Same building: same name, or (when the broker gave one) the same lot number.
// Villas rarely have a standard name, so the lot number is the stronger key for them.
export function sameComplex(row, aptName, dong, jibun = null) {
  if (dong && row.umdNm && !sameDongName(row.umdNm, dong)) return false;
  if (jibun && row.jibun && lotKey(row.jibun) === lotKey(jibun)) return true;
  const a = norm(rowName(row));
  const b = norm(aptName);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

// Same 평형: within 5% or 3㎡ of the unit's exclusive area, whichever is wider.
export function sameSize(row, area) {
  const a = num(row.excluUseAr);
  return a > 0 && Math.abs(a - area) <= Math.max(3, area * 0.05);
}

export function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
}

export function band(ratio) {
  if (ratio == null) return { label: '판단 불가', mark: '⚪' };
  if (ratio < 0.7) return { label: '낮음', mark: '🟢' };
  if (ratio < 0.8) return { label: '주의', mark: '🟡' };
  if (ratio < 1.0) return { label: '높음', mark: '🟠' };
  return { label: '매우 높음', mark: '🔴' };
}

const dateOf = (r) => `${r.dealYear}.${String(r.dealMonth).padStart(2, '0')}.${String(r.dealDay || '').padStart(2, '0')}`;

export function analyse(inp, trades, rents, months = []) {
  const inBuilding = inp.match
    ? (r) => inp.match.has(keyOf(r))
    : (r) => sameComplex(r, inp.aptName, inp.dong, inp.jibun);
  const same = (r) => inBuilding(r) && sameSize(r, inp.area);
  const sales = trades
    .filter(same)
    .filter((r) => !String(r.cdealType || '').trim()) // 해제(취소)된 거래 제외
    .map((r) => ({ date: dateOf(r), price: num(r.dealAmount), area: num(r.excluUseAr), floor: r.floor, name: rowName(r) }))
    .filter((r) => r.price > 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  const jeonse = rents
    .filter(same)
    .filter((r) => num(r.monthlyRent) === 0)
    .map((r) => ({ date: dateOf(r), deposit: num(r.deposit), area: num(r.excluUseAr), floor: r.floor }))
    .filter((r) => r.deposit > 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  const medSale = median(sales.map((s) => s.price));
  const medJeonse = median(jeonse.map((s) => s.deposit));
  const weak = sales.length < MIN_SALES;
  const jeonseRatio = medSale && !weak ? inp.deposit / medSale : null;
  const burdenRatio = medSale && !weak && inp.debt != null ? (inp.debt + inp.deposit) / medSale : null;

  // Price direction: newest 3 contract months against the rest, only when both sides have 3+ sales.
  let trend = null;
  if (months.length >= 6) {
    const cut = months[2];
    const ymOf = (d) => d.slice(0, 4) + d.slice(5, 7);
    const recent = sales.filter((s) => ymOf(s.date) >= cut).map((s) => s.price);
    const older = sales.filter((s) => ymOf(s.date) < cut).map((s) => s.price);
    if (recent.length >= 3 && older.length >= 3) {
      const r = median(recent), o = median(older);
      trend = { recent: r, older: o, nRecent: recent.length, nOlder: older.length, change: (r - o) / o };
    }
  }
  const minSale = sales.length ? Math.min(...sales.map((s) => s.price)) : null;

  const flags = [];
  if (NEW_DISTRICTS.has(inp.lawd)) flags.push('최근 행정구역 개편으로 새로 생긴 구라, 개편 이전 거래는 이 지역코드로 조회되지 않아 건수가 적게 나올 수 있습니다.');
  if (weak) flags.push(`최근 ${inp.months}개월 같은 ${inp.type === 'apt' ? '단지' : '건물'}·같은 평형 매매가 ${sales.length}건뿐이라 시세 근거가 부족합니다.${inp.months < 24 ? ' "기간: 24"를 넣으면 최근 24개월로 다시 조회합니다.' : ''}`);
  if (!weak && minSale != null && inp.deposit >= minSale) flags.push(`보증금이 최근 ${inp.months}개월 같은 평형 매매 최저가(${won(minSale)}) 이상입니다.`);
  if (trend && trend.change <= -0.1) flags.push(`최근 3개월 매매 중위값(${won(trend.recent)}, ${trend.nRecent}건)이 그 이전(${won(trend.older)}, ${trend.nOlder}건)보다 ${pct(-trend.change)} 낮습니다. 집값이 내리면 보증금 회수가 어려워질 수 있습니다.`);
  if (jeonseRatio != null && jeonseRatio >= 0.8) flags.push('보증금이 최근 매매가 중위값의 80% 이상입니다.');
  if (burdenRatio != null && burdenRatio >= 0.8) flags.push('선순위 채권과 보증금 합계가 최근 매매가 중위값의 80% 이상입니다.');
  if (medJeonse && inp.deposit > medJeonse * 1.1) flags.push('보증금이 같은 평형 최근 전세 중위값보다 10% 넘게 높습니다.');
  if (inp.registry) flags.push(...inp.registry.flags);
  if (inp.debtMismatch) flags.push(inp.debtMismatch);
  if (inp.debt == null) flags.push('선순위 채권(등기부 을구 채권최고액 등)이 입력되지 않아 부채 포함 비율은 계산하지 않았습니다.');

  // When prices fell 10%+ lately, also measure against the recent median, and let the headline use
  // whichever ratio is higher: the cautious reading is the one a tenant needs.
  const recentRatio = trend && trend.change <= -0.1 && !weak ? (inp.deposit + (inp.debt || 0)) / trend.recent : null;
  const a = { sales, jeonse, medSale, medJeonse, weak, jeonseRatio, burdenRatio, recentRatio, trend, minSale, flags, names: [...new Set(sales.map((s) => s.name))] };
  a.hug = hugCheck(inp, a);
  flags.push(...a.hug.flags);
  return a;
}

// ---------- HUG guarantee: a reference calculation, never a yes/no ----------
// Rules as published in public guides (KB국민은행 전세보증보험 안내, read 5 Dec 2026): HUG
// 전세보증금반환보증 covers deposits up to 7억 in the capital area (서울·인천·경기) and 5억
// elsewhere; deposit + senior debt must fit within 90% of the house price; for a house valued by
// 공시가격 the price is 공시가격 x 140%, so the cap is 공시가격 x 126%. HUG decides; change the
// numbers here, in one place, if HUG changes them.
export const HUG = { limitCapital: 70000, limitOther: 50000, ltv: 0.9, officialMult: 1.4, checked: '2026년 12월' };
const CAPITAL = /^(11|28|41)/;

export function hugCheck(inp, a) {
  const capital = CAPITAL.test(inp.lawd);
  const limit = capital ? HUG.limitCapital : HUG.limitOther;
  const owed = inp.deposit + (inp.debt || 0);
  const lines = [], flags = [];
  const overLimit = inp.deposit > limit;
  lines.push(`보증금 한도 (${capital ? '수도권' : '수도권 외'} ${won(limit)} 이하): 보증금 ${won(inp.deposit)}, ${overLimit ? '**한도 초과**' : '한도 이내'}`);
  if (overLimit) flags.push(`보증금이 HUG 전세보증 대상 한도(${capital ? '수도권' : '수도권 외'} ${won(limit)})를 넘습니다. HUG 보증은 어렵고, 다른 보증기관 조건을 확인해야 합니다.`);
  const debtNote = inp.debt == null ? ' (선순위 채권 미확인: 보증금만 계산)' : '';
  let officialCap = null;
  if (inp.official) {
    officialCap = Math.floor(inp.official * HUG.officialMult * HUG.ltv);
    const over = owed > officialCap;
    lines.push(`공시가격 기준: (선순위 + 보증금) ${won(owed)}${debtNote} vs 공시가격 ${won(inp.official)} x 126% = ${won(officialCap)}, ${over ? `**기준 초과 (${won(owed - officialCap)} 넘음)**` : '기준 이내'}`);
    if (over) flags.push(`선순위 채권과 보증금 합계가 공시가격 기준 HUG 보증 계산 한도(${won(officialCap)})를 ${won(owed - officialCap)} 넘습니다. 보증 가입이 거절될 수 있습니다.`);
  } else {
    lines.push(`공시가격 기준: 공시가격을 넣으면 계산합니다 (부동산공시가격알리미에서 확인).${inp.type === 'villa' ? ' 빌라는 HUG가 공시가격으로 집값을 보는 경우가 많아 꼭 넣어 보세요.' : ''}`);
  }
  if (a.medSale && !a.weak) {
    const r = owed / a.medSale;
    lines.push(`실거래 기준 참고: (선순위 + 보증금) ÷ 매매 중위값 = ${pct(r)}${debtNote}, HUG 기준 90%와 비교하면 ${r > HUG.ltv ? '**초과**' : '이내'}. HUG가 쓰는 주택가격(KB·부동산원 시세 또는 공시가격)과 다를 수 있습니다.`);
  }
  lines.push(`보증 신청은 계약기간의 절반이 지나기 전에 해야 합니다. 기준은 ${HUG.checked} 공개 안내 자료 기준이며, 가입 여부와 한도는 HUG 심사로 정해집니다.`);
  return { lines, flags, officialCap, overLimit };
}

// ---------- report ----------

const won = (manwon) => {
  if (manwon == null) return '-';
  const eok = Math.floor(manwon / 10000);
  const rest = manwon % 10000;
  return `${eok ? `${eok}억` : ''}${rest ? ` ${rest.toLocaleString('ko-KR')}만` : ''}원`.trim();
};
const pct = (r) => (r == null ? '-' : `${(r * 100).toFixed(1)}%`);

export function buildReport(inp, a, months, note = '') {
  const ym = (x) => `${x.slice(0, 4)}.${x.slice(4)}`;
  const range = `${ym(months[months.length - 1])}~${ym(months[0])}`;
  const hardKinds = [...new Set((inp.registry?.live || []).filter((x) => HARD.includes(x.kind)).map((x) => x.kind))];
  const hard = hardKinds.length > 0;
  const headline = hard ? { label: '등기부 위험 신호', mark: '🔴' } : a.weak ? band(null) : band(Math.max(a.burdenRatio ?? a.jeonseRatio, a.recentRatio ?? 0));
  if (!hard && !a.weak && inp.debt == null) headline.label += ' (선순위 채권 미확인)';
  const lines = [];
  lines.push(`# 전세 안심 리포트 (참고용)`);
  lines.push('');
  const official = (inp.matchedNames || []).filter((n) => normName(n) !== normName(inp.aptName));
  const where = [inp.district, inp.dong, inp.jibun, inp.aptName].filter(Boolean).join(' ') + (official.length ? ` (실거래 표기: ${official.join(', ')})` : '');
  lines.push(`**대상:** ${where} (${TYPES[inp.type].label}), 전용 ${inp.area}㎡  `);
  const debtSrc = inp.registry ? '등기부에서 읽음' : '입력값';
  lines.push(`**보증금:** ${won(inp.deposit)}${inp.debt != null ? `  \n**선순위 채권(${debtSrc}):** ${won(inp.debt)}` : ''}`);
  lines.push('');
  lines.push(`## 한눈에 보기`);
  lines.push(`${headline.mark} **${headline.label}**`);
  lines.push('');
  lines.push(summary(inp, a, hardKinds));
  lines.push('');
  lines.push(`## 숫자`);
  lines.push(`| 항목 | 값 | 근거 |`);
  lines.push(`|---|---|---|`);
  const unit = inp.type === 'apt' ? '단지' : '건물';
  lines.push(`| 매매가 중위값 | ${won(a.medSale)} | 같은 ${unit}·같은 평형 매매 ${a.sales.length}건 (${range}) |`);
  lines.push(`| 전세가 중위값 | ${won(a.medJeonse)} | 같은 ${unit}·같은 평형 전세 ${a.jeonse.length}건 (${range}) |`);
  lines.push(`| 전세가율 (보증금 ÷ 매매 중위값) | ${pct(a.jeonseRatio)} | 위 매매 중위값 기준 |`);
  lines.push(`| 부채 포함 비율 ((선순위 채권 + 보증금) ÷ 매매 중위값) | ${pct(a.burdenRatio)} | ${inp.debt != null ? (inp.registry ? '등기부에서 읽은 선순위 채권 기준' : '입력한 선순위 채권 기준') : '선순위 채권 미입력'} |`);
  if (a.recentRatio != null) lines.push(`| ${inp.debt != null ? '부채 포함 비율' : '전세가율'} (최근 3개월 매매 중위값 기준) | ${pct(a.recentRatio)} | 최근 3개월 매매가가 10% 넘게 내려 함께 표시 |`);
  if (a.trend) lines.push(`| 최근 3개월 매매 중위값 | ${won(a.trend.recent)} | ${a.trend.nRecent}건, 그 이전 ${a.trend.nOlder}건 중위값 ${won(a.trend.older)} (${a.trend.change >= 0 ? '+' : '-'}${pct(Math.abs(a.trend.change))}) |`);
  lines.push('');
  lines.push(`기준: 70% 미만 🟢 낮음, 70~80% 🟡 주의, 80~100% 🟠 높음, 100% 이상 🔴 매우 높음. 흔히 쓰는 경험칙이며 법적 기준이 아닙니다.`);
  lines.push('');
  if (a.flags.length) {
    lines.push(`## 확인된 사항`);
    for (const f of a.flags) lines.push(`- ${f}`);
    lines.push('');
  }
  if (inp.registry) {
    const r = inp.registry;
    lines.push(`## 등기부에서 읽은 항목 (중개사 확인 필요)`);
    if (r.address) lines.push(`- 등기부 표시: ${r.address.line}`);
    if (inp.landlord && r.landlordMatches) lines.push('- 입력한 임대인 이름이 등기부상 현재 소유자와 일치합니다.');
    if (r.owner) lines.push(`- 현재 소유자: ${r.owner.co_owners ? `공유 ${r.owner.co_owners.join(', ')}` : r.owner.name || '이름 미확인'} (갑구 ${r.owner.rank}번, ${r.owner.date || '날짜 미확인'}, ${r.owner.cause || '원인 미확인'})`);
    if (!r.live.length) lines.push('- 말소되지 않은 근저당·압류·신탁 등 권리를 찾지 못했습니다.');
    for (const x of r.live) {
      lines.push(`- ${x.section} ${x.rank}번 ${x.kind}${x.date ? ` (${x.date})` : ''}${x.amount_manwon != null ? `: ${x.amount_label} ${won(x.amount_manwon)}` : ''}${x.changed_by ? ` (${x.changed_by}번 변경 반영)` : ''}${x.holder ? `, ${x.holder}` : ''}`);
    }
    lines.push(`- 등기부 열람·발급일: ${r.issued ? `${r.issued.date} (${r.issued.days_old === 0 ? '오늘' : `${r.issued.days_old}일 전`})` : '찾지 못함'}`);
    lines.push(`- 읽은 등기 ${r.entries_read}건, 말소 처리된 등기 ${r.cleared_count}건. 선순위 합계 = 근저당 채권최고액 + 전세금 + 임차보증금 + 가압류 청구금액.`);
    lines.push('');
  }
  if (inp.ledger) {
    lines.push(`## 건축물대장에서 확인된 사항`);
    if (inp.ledger.skipped) lines.push(`- ${inp.ledger.skipped}`);
    for (const f of inp.ledger.facts) lines.push(`- ${f}`);
    lines.push('- 위반건축물 표시는 공개 API로 확인되지 않습니다. 정부24에서 건축물대장을 발급해 확인하세요.');
    lines.push('');
  }
  if (a.hug) {
    lines.push(`## HUG 전세보증 참고 계산 (가입 여부는 HUG 심사로 결정)`);
    for (const l of a.hug.lines) lines.push(`- ${l}`);
    lines.push('');
  }
  if (a.sales.length) {
    lines.push(`## 최근 매매 (최대 5건)`);
    for (const s of a.sales.slice(0, 5)) lines.push(`- ${s.date} ${s.floor}층 ${s.area}㎡ ${won(s.price)}`);
    lines.push('');
  }
  if (note) { lines.push(`## 해설`); lines.push(note); lines.push(''); }
  lines.push(`## 계약 전 꼭 확인할 것`);
  for (const c of checklist(inp)) lines.push(`- ${c}`);
  lines.push('');
  lines.push(`## 자주 쓰는 특약 예시 (문구와 사용 여부는 중개사가 판단)`);
  lines.push(`- 임대인은 잔금일 다음날까지 근저당 등 담보권을 설정하지 않는다.`);
  lines.push(`- 잔금 전까지 등기부에 새로운 권리 변동이 생기면 임차인은 계약을 해제할 수 있고, 임대인은 받은 돈을 돌려준다.`);
  lines.push(`- 전세보증보험 가입이 거절되면 임차인은 계약을 해제할 수 있고, 임대인은 계약금을 돌려준다.`);
  lines.push('');
  lines.push(`## 임차인에게 보낼 요약 (카카오톡 복사용)`);
  lines.push('```');
  lines.push(kakao(inp, a, headline, hardKinds));
  lines.push('```');
  lines.push('');
  lines.push(`## 출처`);
  lines.push(`국토교통부 ${TYPES[inp.type].label} 매매·전월세 실거래가와 건축HUB 건축물대장 (공공데이터포털), 계약월 ${range}, 지역코드 ${inp.lawd}. 해제된 거래와 월세는 제외했습니다. 실거래 신고 기한이 계약 후 30일이라 최근 1~2개월 거래는 덜 반영됐을 수 있습니다.${a.names.length ? ` 매칭된 이름: ${a.names.join(', ')}.` : ''}`);
  lines.push('');
  lines.push(`> 이 리포트는 공공데이터와 입력값을 정리한 참고 자료이며, 법률 자문이 아닙니다. 최종 판단과 설명 의무는 담당 공인중개사에게 있습니다.`);
  return lines.join('\n');
}

const HARD = ['신탁', '경매개시결정', '압류', '가처분', '가등기'];

// Three sentences at the top, built in code: where the numbers land, the most
// important other finding, and the one thing to check next. Always present,
// unlike the model note.
const PRIORITY = [/신탁/, /경매/, /압류/, /가처분/, /가등기/, /HUG 전세보증 대상 한도/, /공시가격 기준 HUG/, /매매 최저가/, /최근 3개월 매매 중위값/, /다른 건물이나 호실/, /임대인 이름이/, /소유자 이름을 읽지/, /표시\(주소\) 줄/, /소유권이 최근/, /일 전\(/, /열람·발급 일시/, /금액을 읽지 못한/, /전세 중위값보다/, /다릅니다\. 리포트는/];
export function summary(inp, a, hardKinds) {
  return summaryParts(inp, a, hardKinds).join(' ');
}

export function summaryParts(inp, a, hardKinds) {
  const out = [];
  if (hardKinds.length) out.push(`등기부에 ${hardKinds.join('·')} 등기가 살아 있어 비율과 관계없이 먼저 확인해야 합니다.`);
  else if (a.weak) out.push(`최근 ${inp.months}개월 같은 ${inp.type === 'apt' ? '단지' : '건물'}·같은 평형 매매가 ${a.sales.length}건뿐이라 시세 대비 비율은 판단하지 않았습니다.`);
  else {
    const r = a.burdenRatio ?? a.jeonseRatio;
    out.push(a.burdenRatio != null
      ? `선순위 채권과 보증금 합계가 최근 매매가 중위값의 ${pct(r)}로 ${band(r).label} 구간입니다.`
      : `선순위 채권을 모르는 상태에서 보증금만 보면 최근 매매가 중위값의 ${pct(r)}로 ${band(r).label} 구간입니다.`);
    if (a.recentRatio != null) out[out.length - 1] += ` 다만 최근 3개월 매매가가 ${pct(-a.trend.change)} 내려, 그 기준으로는 ${pct(a.recentRatio)}(${band(a.recentRatio).label})입니다.`;
  }
  const rest = a.flags.filter((f) => !hardKinds.some((k) => f.startsWith(`${k}`) || f.includes(`${k}등기가`) || f.includes(`${k}이 살아`) || f.includes(`${k}가 살아`)) && !f.startsWith(`최근 ${inp.months}개월`) && !(hardKinds.length === 0 && !a.weak && /중위값의 80% 이상/.test(f)));
  const top = PRIORITY.map((re) => rest.find((f) => re.test(f))).find(Boolean) || rest.find((f) => !/입력되지 않아/.test(f));
  if (top) out.push(top);
  else if (inp.debt == null && !hardKinds.length) out.push('근저당 등 선순위 채권이 있으면 실제 비율은 이보다 높아집니다.');
  else if (inp.registry) {
    const counts = {};
    for (const x of inp.registry.live) counts[x.kind] = (counts[x.kind] || 0) + 1;
    const parts = Object.entries(counts).map(([k, n]) => `${k} ${n}건`);
    out.push(parts.length
      ? `등기부에 말소되지 않은 ${parts.join(', ')}이 있고, 선순위 합계는 ${won(inp.registry.senior_total_manwon)}입니다.`
      : '등기부에서 말소되지 않은 근저당·압류·신탁 등을 찾지 못했습니다.');
  }
  else out.push('등기부를 넣지 않아 권리관계는 확인하지 않았습니다.');
  if (hardKinds.includes('신탁')) out.push('신탁원부를 발급해 수탁자(신탁회사)의 임대 동의 여부를 확인하세요.');
  else if (hardKinds.length) out.push('해당 권리의 내용과 말소 계획을 임대인에게 서면으로 확인하세요.');
  else if (!inp.registry) out.push('등기부 텍스트를 함께 넣으면 선순위 채권과 권리관계까지 확인합니다.');
  else out.push('계약 당일 등기부를 다시 발급해 변동이 없는지 확인하세요.');
  return out;
}

// Plain text for KakaoTalk: no markdown, no names, same facts as the report.
export function kakao(inp, a, headline, hardKinds) {
  const [first, second, third] = summaryParts(inp, a, hardKinds);
  return [
    `[전세 참고 요약] ${inp.aptName || inp.jibun || ''} 전용 ${inp.area}㎡, 보증금 ${won(inp.deposit)}`.replace(/\s+/g, ' '),
    `${headline.mark} ${headline.label}`,
    `· ${first}`,
    second ? `· ${second}` : null,
    third ? `· 다음 확인: ${third.replace('등기부 텍스트를 함께 넣으면 선순위 채권과 권리관계까지 확인합니다.', '계약 전 등기부등본으로 선순위 채권과 권리관계를 확인합니다.')}` : null,
    '※ 공공데이터와 입력값으로 만든 참고 자료이며 법률 자문이 아닙니다.',
  ].filter(Boolean).join('\n');
}

export function checklist(inp) {
  const out = [
    '계약 당일과 잔금 당일에 등기부를 다시 발급해 소유자·근저당·압류·신탁 변동 확인',
    '임대인 신분증과 등기부상 소유자 일치 (대리인이면 위임장과 인감증명서)',
    '임대인 국세·지방세 완납증명 (또는 세무서에서 미납국세 열람)',
    `전입세대 열람 내역과 확정일자 부여 현황으로 먼저 들어온 임차인 확인${inp.type === 'apt' ? '' : ' (빌라·오피스텔은 특히 중요)'}`,
    '전세보증보험(HUG·HF·SGI) 가입 가능 여부, 계약기간 절반이 지나기 전에 신청',
    '잔금일에 전입신고와 확정일자 받기',
  ];
  if (inp.type === 'offi') out.push('오피스텔: 전입신고가 가능한지, 주거용으로 쓰는 데 임대인이 동의하는지 확인');
  if (inp.type === 'villa') out.push('빌라: 같은 건물 거래가 적어 시세가 부풀려지기 쉽습니다. 공시가격과 주변 시세를 함께 확인');
  return out;
}

const NOTE_MARK = '###DATA###';
const NOTE_PROMPT = `당신은 공인중개사를 돕는 신중한 보조자입니다. 아래 데이터만 사용해 한국어로 2~3문장 해설을 쓰세요.
규칙:
1. 숫자는 데이터에 있는 값만, 데이터에 적힌 그대로 쓰세요. 새로운 숫자를 만들거나 계산하지 마세요.
2. "안전", "문제없음", "괜찮다", "적정", "추천", "계약해도 된다" 같은 판단 표현을 쓰지 마세요.
3. 법률 판단을 하지 마세요.
4. flags가 있으면 가장 중요한 하나를 먼저 설명하세요.
5. 마지막 문장은 중개사가 다음에 확인할 일 한 가지로 끝내세요.
${NOTE_MARK}
`;

// The model note is optional, so this check is strict: a wrong rejection only
// drops the note, a wrong pass puts a claim in front of a tenant.
const FORBIDDEN = /안전|문제\s*[가는도]?\s*없|괜찮|위험하지\s*않|적정|적절|권장|추천|계약(해도|하셔도|하세요|하십시오|을\s*진행)|법적으로|법률적으로|보장|확실/;

// Every number in the note must be one of the numbers we gave the model, in
// one of the ways a person would write it, or a band threshold (70/80/100%).
export function allowedNumbers(data) {
  const ok = new Set(['70', '80', '100']);
  const add = (x) => { if (Number.isFinite(x)) ok.add(String(Number(x.toFixed(2))).replace(/\.0+$/, '')); };
  for (const [k, v] of Object.entries(data)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (/ratio/.test(k)) { add(v * 100); add(Math.round(v * 1000) / 10); add(Math.round(v * 100)); continue; }
    add(v);
    if (/manwon/.test(k)) {
      const eok = Math.floor(v / 10000), rest = v % 10000;
      add(eok); add(rest); add(v / 10000); add(Math.round(v / 1000) / 10); add(v * 10000);
      if (rest % 1000 === 0) add(rest / 1000);
    }
  }
  return ok;
}

export function noteIsAcceptable(text, data) {
  const t = String(text || '').trim();
  if (!t || t.includes(NOTE_MARK) || t.length > 400) return false;
  if (FORBIDDEN.test(t)) return false;
  const ok = allowedNumbers(data);
  for (const m of t.matchAll(/\d[\d,]*(\.\d+)?/g)) {
    const n = String(Number(m[0].replace(/,/g, ''))).replace(/\.0+$/, '');
    if (!ok.has(n)) return false;
  }
  return true;
}

export function noteData(a, inp) {
  return {
    deposit_manwon: inp.deposit, senior_debt_manwon: inp.debt, median_sale_manwon: a.medSale,
    median_jeonse_manwon: a.medJeonse, sales_count: a.sales.length, jeonse_count: a.jeonse.length,
    months: inp.months, jeonse_ratio: a.jeonseRatio, burden_ratio: a.burdenRatio, flags: a.flags,
  };
}

async function explain(providerConfig, a, inp) {
  try {
    const model = getModelClient(providerConfig);
    const data = noteData(a, inp);
    const out = String(await model.complete(NOTE_PROMPT + JSON.stringify(data))).trim();
    return noteIsAcceptable(out, data) ? out : '';
  } catch {
    return ''; // the report stands without the note
  }
}

// ---------- entry ----------

export async function handleMessage(input, providerConfig = {}, deps = {}) {
  const inp = readInput(input, providerConfig);
  if (inp.error) return inp.error;
  if (inp.registryText) {
    const reg = parseRegistry(inp.registryText, deps.now || new Date());
    if (reg.error) return reg.error;
    inp.registry = reg;
    if (inp.debt != null && inp.debt !== reg.senior_total_manwon) {
      inp.debtMismatch = `입력한 선순위 채권(${won(inp.debt)})과 등기부에서 읽은 합계(${won(reg.senior_total_manwon)})가 다릅니다. 리포트는 등기부 합계를 썼습니다.`;
    }
    inp.debt = reg.senior_total_manwon;
    const regLine = reg.address?.line || '';
    const squash = (x) => String(x || '').replace(/\s|아파트/g, '');
    if (inp.landlord) {
      const a = squash(inp.landlord), o = squash(reg.owner?.name);
      const names = (reg.owner?.co_owners || [reg.owner?.name]).map(squash).filter(Boolean);
      if (!o) reg.flags.push('등기부에서 현재 소유자 이름을 읽지 못해 임대인 일치 여부를 확인하지 못했습니다.');
      else if (!names.some((n) => n.includes(a) || a.includes(n))) reg.flags.push('입력한 임대인 이름이 등기부상 현재 소유자와 다릅니다. 대리 계약이라면 위임장과 인감증명서를, 아니라면 계약 상대방을 다시 확인하세요.');
      else reg.landlordMatches = true;
    }
    if (!regLine) reg.flags.push('등기부에서 부동산 표시(주소) 줄을 찾지 못했습니다. 이 등기부가 해당 호실의 것인지 직접 확인해 주세요.');
    else if (!squash(regLine).includes(squash(inp.aptName))) {
      reg.flags.push(`등기부의 표시(${regLine})에 입력한 단지명 "${inp.aptName}"이 없습니다. 다른 건물이나 호실의 등기부인지 확인해 주세요.`);
    }
  }
  const months = monthList(inp.months, deps.now);
  let trades, rents;
  try {
    [trades, rents] = await Promise.all([
      fetchAll(TYPES[inp.type].trade, inp.key, inp.lawd, months),
      fetchAll(TYPES[inp.type].rent, inp.key, inp.lawd, months),
    ]);
  } catch (e) {
    return `실거래가 데이터를 가져오지 못했습니다: ${e.message}\n\n인증키와 지역코드(${inp.lawd})를 확인하고, 이 API 두 개가 활용신청돼 있는지 확인해 주세요: ${TYPES[inp.type].apis.join(', ')}`;
  }
  const pick = pickComplex([...trades, ...rents], inp);
  const what = [inp.aptName && `"${inp.aptName}"`, inp.jibun && `지번 ${inp.jibun}`].filter(Boolean).join(', ') || '입력한 건물';
  if (pick.ambiguous) {
    return `${what}과 맞는 ${TYPES[inp.type].label}이 여러 개입니다 (최근 ${inp.months}개월 ${inp.district} 거래 기준). 하나를 골라 주소에 그 이름(필요하면 동 이름도)을 넣어 다시 보내 주세요:\n`
      + pick.ambiguous.slice(0, 8).map((x) => `- ${x.label}: 매매 ${x.sales}건, 전월세 ${x.rents}건`).join('\n');
  }
  if (pick.none) {
    return `${what} (${inp.dong || inp.district}, ${TYPES[inp.type].label})과 일치하는 거래를 최근 ${inp.months}개월에서 찾지 못했습니다.\n`
      + (pick.none.length ? `같은 지역에서 거래가 있는 비슷한 이름:\n${pick.none.map((x) => `- ${x.label}: 매매 ${x.sales}건, 전월세 ${x.rents}건`).join('\n')}\n이 중 하나라면 그 이름으로 다시 보내 주세요.\n` : '')
      + `이름은 실거래가 표기와 같아야 합니다 (rt.molit.go.kr에서 확인). ${inp.type === 'villa' ? '빌라는 주소에 지번(예: 123-45)을 넣으면 더 잘 찾습니다. ' : ''}`
      + `동 이름과 유형(아파트·오피스텔·빌라)도 확인해 주세요. 거래가 드문 곳이면 "기간: 24"로 다시 조회해 보세요.`;
  }
  inp.match = pick.keys;
  inp.matchedNames = pick.names;
  const sizes = sizesOf([...trades, ...rents], pick.keys);
  const sizeList = sizes.slice(0, 8).map((x) => `- ${x.area}㎡: ${x.n}건`).join('\n');
  if (!inp.area) {
    return `${pick.names.join(', ')}의 최근 ${inp.months}개월 거래에 나온 전용면적입니다. 해당 호실의 전용면적(㎡)을 골라 "전용면적: 84.97"처럼 넣어 다시 보내 주세요.`
      + `${inp.pyeong ? ` (입력한 ${inp.pyeong}은 보통 공급면적 기준이라 실거래가의 전용면적과 다릅니다.)` : ''}\n${sizeList}`;
  }
  const a = analyse(inp, trades, rents, months);
  if (!a.sales.length && !a.jeonse.length) {
    return `${pick.names.join(', ')}에서 전용 ${inp.area}㎡와 비슷한 크기의 거래가 최근 ${inp.months}개월에 없습니다. 이 건물에서 거래된 전용면적:\n${sizeList}\n맞는 면적으로 다시 보내 주세요. 거래가 드문 곳이면 "기간: 24"도 함께 넣어 보세요.`;
  }
  const lotRow = trades.find((r) => inp.match.has(keyOf(r)) && r.sggCd);
  inp.ledger = await fetchLedger(inp.key, lotRow, inp);
  if (inp.ledger.flags.length) a.flags.push(...inp.ledger.flags);
  const note = deps.skipNote ? '' : await explain(providerConfig, a, inp);
  return buildReport(inp, a, months, note);
}
