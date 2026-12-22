/**
 * korean-law-mcp — 법제처 국가법령정보 Open API(DRF) MCP 서버
 *
 * 개선 목표 (기존 타사 Korean-law-mcp 대비):
 *  - 가용성: 자체 OC(환경변수 LAW_OC) 사용 → 공유 쿼터 소진 리스크 제거
 *  - 속도: 의존성 0개 단일 파일(콜드스타트 최소), 서울 리전(icn1), 게이트웨이 없이 DRF 직행
 *  - 정확성: 현행/시행예정/연혁 자동 라벨링, 행정규칙 ID 함정 차단, 0건 시 검색어 자동 완화
 *  - 범위: 별표서식(licbyl)·자치법규·조약·영문법령·헌재결정례·법령용어까지 1차 포함
 *
 * 프로토콜: MCP Streamable HTTP (JSON 응답 모드) — initialize / tools/list / tools/call
 */

const BASE = "https://www.law.go.kr/DRF";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) korean-law-mcp";
// 법제처는 OC 신청정보에 도메인이 등록되면 Referer 검증을 활성화함 — 등록 도메인을 Referer로 전송
const REFERER = process.env.LAW_REFERER || "https://korean-law-mcp-five.vercel.app";
const MAX_OUT = 60000; // 응답 텍스트 상한(문자)

// ---------------------------------------------------------------- utilities

function todayKST() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

/** 시행일자(YYYYMMDD) → 현행/시행예정 라벨 */
function statusLabel(efYd, histCode) {
  if (histCode && histCode !== "현행" && histCode !== "시행예정") return `[${histCode}]`;
  if (efYd && String(efYd).replace(/[^0-9]/g, "") > todayKST()) return `[시행예정 ${fmtDate(efYd)}]`;
  return "[현행]";
}

function fmtDate(s) {
  const t = String(s || "").replace(/[^0-9]/g, "");
  if (t.length === 8) return `${t.slice(0, 4)}.${t.slice(4, 6)}.${t.slice(6)}`;
  return t && t !== "0" ? String(s) : "-";
}

async function drf(path, params, { timeoutMs = 20000 } = {}) {
  const oc = process.env.LAW_OC;
  if (!oc) throw new Error("환경변수 LAW_OC가 설정되어 있지 않습니다. Vercel Settings > Environment Variables에 LAW_OC(법제처 open.law.go.kr OC)를 등록하고 Redeploy 하세요.");
  const qs = new URLSearchParams({ OC: oc, type: "JSON", ...params });
  const url = `${BASE}/${path}?${qs.toString()}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, "Referer": REFERER }, signal: ctrl.signal });
      const text = await r.text();
      clearTimeout(timer);
      if (!r.ok) throw new Error(`법제처 API HTTP ${r.status}`);
      const trimmed = text.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        // HTML이 오면 대상/파라미터 오류이거나 OC 미등록
        throw new Error(`법제처 API가 JSON이 아닌 응답을 반환했습니다(파라미터 또는 OC 확인 필요). 앞부분: ${trimmed.replace(/\s+/g, " ").slice(0, 160)}`);
      }
      const parsed = JSON.parse(trimmed);
      // 법제처 오류 응답({result, msg})을 0건으로 오인하지 않도록 명시적 오류로 변환
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.msg && parsed.result && Object.keys(parsed).length <= 3) {
        throw new Error(`법제처 API 오류: ${parsed.result} ${parsed.msg} — OC가 유효하지 않거나(신청정보 수정 직후 재승인 대기 등) 파라미터 오류일 수 있습니다.`);
      }
      return parsed;
    } catch (e) {
      clearTimeout(timer);
      if (attempt === 1) throw e;
    }
  }
}

/** 검색 응답에서 단건/배열 정규화 */
function arr(x) {
  if (x === undefined || x === null) return [];
  return Array.isArray(x) ? x : [x];
}

function clip(s) {
  s = withImgNote(String(s));
  return s.length > MAX_OUT ? s.slice(0, MAX_OUT) + `\n\n…(출력 상한 ${MAX_OUT}자 초과로 생략됨. display/page 또는 jo 파라미터로 범위를 좁혀 다시 조회하세요)` : s;
}

/**
 * 본문 속 그림(산식·표가 그림으로만 실린 자리)의 주소를 남긴다.
 * 전에는 태그를 지우면서 그림도 말없이 사라져, 공정위 의결서의 관련매출액 표처럼 '다음 <표 71> 기재와 같다' 뒤가 비었다(2026-12-22 실측).
 * 법제처 본문은 <img src="…flDownload.do?flSeq=N"> 또는 <img id="N"></img> 꼴이다.
 */
function imgMark(tag) {
  const at = (k) => { const m = tag.match(new RegExp(`\\b${k}\\s*=\\s*["']?([^"'\\s>]+)`, "i")); return m ? m[1].replace(/&amp;/g, "&") : ""; };
  let u = at("src");
  if (!u && /^\d+$/.test(at("id"))) u = `/LSW/flDownload.do?flSeq=${at("id")}`;
  if (!u || /^data:/i.test(u)) return " [그림] ";
  // 경로 없는 파일 이름(table_image_79(1).png)은 법제처 내부 이름이라 열리지 않는다 — 자리만 남기고 웹 화면에서 찾게 한다
  if (!/^https?:|\//i.test(u)) return " [그림: 주소 없음] ";
  try { u = new URL(u, "https://www.law.go.kr/LSW/").href.replace(/^http:\/\/(www\.)?law\.go\.kr/, "https://www.law.go.kr"); } catch (e) { return " [그림] "; }
  return ` [그림: ${u}] `;
}
const IMG_NOTE = "\n\n★ [그림: 주소]는 원문이 그림으로 실은 표·산식입니다. 그 내용은 이 글에 없으니, 답의 근거면 그 주소를 fetch_page로 읽거나(글자 인식) 주소 끝에 #page=1을 붙여 그림으로 확인하세요. '주소 없음'인 그림은 법제처 자료에 파일이 연결돼 있지 않은 것이니 원 기관의 문서(공정위 의결서는 case.ftc.go.kr 의결서 PDF)로 확인하세요.";
const withImgNote = (t) => (/\[그림(?:: [^\]]+)?\]/.test(t) ? t + IMG_NOTE : t);

/** HTML 태그/엔티티 간단 제거 */
function strip(s) {
  return String(s || "")
    .replace(/<img\b[^>]*>/gi, imgMark)
    .replace(/<(?=\s*[가-힣])([^<>]{1,200})>/g, "\u0001$1\u0002") // 본문 글자인 꺾쇠(<표 71>, <개정 2026. 1. 1.>)는 태그가 아니다
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\u0001/g, "<").replace(/\u0002/g, ">");
}

/** 조문 번호 없는 지침: 붙어 온 항목 머리(Ⅰ. / 1. / 3-1. / 가. / (1)) 앞에서 줄을 나눈다. 날짜(2008. 12. 5.)·인용(제2018-21호)은 나누지 않는다 */
function breakItems(t) {
  return String(t)
    .replace(/\u3000+/g, "\n")
    .replace(/(?<=\S)\s*(?=[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]\s*\.\s*[가-힣])/g, "\n")
    .replace(/(?<=[^\s\d(·,~\-제])(?=\d{1,2}(?:-\d{1,2})?\.\s*[가-힣"「‘“])/g, "\n")
    .replace(/(?<=[.)\]」’”:다함음임])(?=[가나다라마바사아자차카타파하]\.\s*\S)/g, "\n")
    .replace(/(?<=[가-힣])(?=가\.\s+\S)/g, "\n")
    .replace(/(?<=[.)다함음임:])(?=\(\d{1,2}\)\s*[가-힣])/g, "\n")
    .replace(/\n\s*\n+/g, "\n");
}
/** 줄 목록을 'Ⅲ. 큰 항목 > 21. 항목'별 묶음으로 — 목차·항목 조회(jo)·낱말 찾기(find)의 제목에 쓴다 */
function itemSections(lines) {
  const out = []; let big = "", cur = null;
  const title = (l) => l.replace(/\s+/g, " ").trim().slice(0, 60);
  for (const l of lines) {
    const t = l.trim();
    if (/^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]\s*\./.test(t)) { big = title(t); cur = { no: t[0], path: big, lines: [l] }; out.push(cur); continue; }
    const m = t.match(/^(\d{1,2}(?:-\d{1,2})?)\.\s*[^\d\s]/);
    if (m) { cur = { no: m[1], path: (big ? big.slice(0, 24) + " > " : "") + title(t), lines: [l] }; out.push(cur); continue; }
    if (!cur) { cur = { no: "", path: "(머리말)", lines: [] }; out.push(cur); }
    cur.lines.push(l);
  }
  return out;
}

/** 조번호 입력("제10조의2", "10의2", "10", "001002") → JO 6자리 */
function normalizeJo(jo) {
  if (jo === undefined || jo === null || jo === "") return undefined;
  const s = String(jo).trim();
  if (/^\d{6}$/.test(s)) return s;
  const m = s.match(/(\d+)\s*조?\s*(?:의\s*(\d+))?/);
  if (!m) throw new Error(`조번호 형식을 해석할 수 없습니다: "${jo}" (예: "제38조", "38", "10의2", "001002")`);
  const main = m[1].padStart(4, "0");
  const sub = (m[2] || "0").padStart(2, "0");
  return main + sub;
}

/**
 * jo='별표 2' — 그 시행일 버전에 실린 별표를 준다.
 * 전에는 normalizeJo가 숫자만 읽어 '별표 2'에 제2조 본문을 오류 없이 돌려줬다(2026-12-22 실측). 옛 판 별표는 search_annex(현행 기준)로는 못 찾는다.
 */
function renderAnnex(law, q, efYd) {
  const units = arr((law["별표"] || {})["별표단위"]);
  const nm = (b) => { const n = Number(b["별표번호"]) || 0, g = Number(b["별표가지번호"]) || 0; return `${b["별표구분"] || "별표"}${n ? " " + n : ""}${g ? "의" + g : ""}`; };
  const title = (b) => `${nm(b)} ${strip(b["별표제목"] || "").trim()}`;
  if (!units.length) return "(이 시행일 버전의 응답에 별표가 없습니다. search_annex로 별표를 찾으세요)";
  const kind = q[1] === "별표" ? (b) => /별표/.test(b["별표구분"] || "별표") : (b) => !/별표/.test(b["별표구분"] || "별표");
  let hit = units.filter((b) => kind(b) && (q[2] === undefined || (Number(b["별표번호"]) === Number(q[2]) && (Number(b["별표가지번호"]) || 0) === Number(q[3] || 0))));
  // 별표가 하나뿐이면 번호 없이 '별표'로만 실린다(번호 0) — '별표 1'로 불러도 그 별표를 준다
  if (!hit.length && Number(q[2]) === 1 && !q[3]) { const only = units.filter(kind); if (only.length === 1 && !Number(only[0]["별표번호"])) hit = only; }
  if (!hit.length || (q[2] === undefined && hit.length > 1))
    return `${hit.length ? "번호를 붙여 다시 부르세요(예: jo='별표 2')." : `${q[0].trim()}이(가) 이 시행일 버전에 없습니다.`} 실린 별표·서식 ${units.length}건:\n` + units.map((b) => "- " + title(b)).join("\n");
  const flat = (x) => (x === undefined || x === null ? [] : Array.isArray(x) ? x.flatMap(flat) : typeof x === "object" ? Object.values(x).flatMap(flat) : [String(x)]);
  return hit.map((b) => {
    const body = strip(flat(b["별표내용"]).join("\n")).trim();
    const link = b["별표서식파일링크"] || b["별표서식PDF파일링크"];
    const holes = (body.match(/^\s*[?□]\s*$/gm) || []).length;
    return `[${title(b)}]${holes ? ` ★ 산식이 빠진 자리 ${holes}곳('?'만 있는 줄) — 산식은 아래 파일로 확인하세요` : ""}${b["별표시행일자"] ? ` (별표 시행 ${fmtDate(b["별표시행일자"])})` : ""}\n` + (body || "(본문 글이 응답에 없음 — 아래 파일을 여세요)") +
      (link ? `\n\n파일(표·그림이 있으면 이 파일을 fetch_page로 읽어 확인): ${/^http/.test(link) ? link : "https://www.law.go.kr" + link}` : "");
  }).join("\n\n");
}

/** 0건이면 앞 2개 토큰으로 완화 재검색하는 공용 로직 */
async function searchWithRelax(target, query, extra, listPath) {
  let data = await drf("lawSearch.do", { target, query, ...extra });
  let root = data[Object.keys(data)[0]] || {};
  let items = arr(listPath(root));
  let note = "";
  const tokens = String(query).trim().split(/\s+/);
  if (items.length === 0 && tokens.length > 2) {
    const relaxed = tokens.slice(0, 2).join(" ");
    data = await drf("lawSearch.do", { target, query: relaxed, ...extra });
    root = data[Object.keys(data)[0]] || {};
    items = arr(listPath(root));
    if (items.length > 0) note = `※ 원 검색어 "${query}" 0건 → 검색어를 "${relaxed}"로 완화해 재검색한 결과입니다.\n\n`;
  }
  return { root, items, note };
}

/**
 * 법령명 검색(search=1) 결과 재정렬용.
 *
 * 법제처 lawSearch는 법령명 검색을 "부분일치 + 법령명 가나다순"으로 처리한다.
 * 그래서 "상법"처럼 짧은 검색어는 "보상법·배상법·기상법·형사보상법" 등에 밀려
 * 뒤로 가고(실측: 56건 중 34번째), display 기본값 10건 안에 들어오지 못해
 * 에러 없이 조용히 누락된다. 완전일치 > 접두일치 > 부분일치 순으로 끌어올린다.
 */
// 영문법령(elaw) 등 일부 target은 검색어에 <strong> 하이라이트 태그를 끼워 반환하므로 먼저 제거한다.
const normName = (s) => strip(s).replace(/\s+/g, "").toLowerCase();

/** fields는 우선순위 순(앞쪽 필드에서 일치할수록 상위). 0~9=완전일치, 10~19=접두일치, 20~29=부분일치 */
function nameMatchRank(item, q, fields) {
  const nq = normName(q);
  if (!nq) return 99;
  let best = 99;
  fields.forEach((f, i) => {
    const n = normName(item[f]);
    if (!n) return;
    if (n === nq) best = Math.min(best, i);
    else if (n.startsWith(nq)) best = Math.min(best, 10 + i);
    else if (n.includes(nq)) best = Math.min(best, 20 + i);
  });
  return best;
}

/** 원래 순서를 보존하는 안정 정렬(같은 등급 안에서는 법제처 반환 순서 유지) */
function rerankByName(items, q, fields) {
  return items
    .map((x, i) => ({ x, i, r: nameMatchRank(x, q, fields) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((e) => e.x);
}

/**
 * 이름 기반 검색 도구 공통 처리.
 * 넉넉히(100건) 받아 완전일치 우선으로 재정렬한 뒤 요청한 display 건수로 잘라 준다.
 */
async function nameSearch({ target, query, extra = {}, listPath, fields, display, label = "항목" }) {
  const want = Math.min(display || 10, 100);
  const wide = want < 100;
  const { items: rawItems, root, note } = await searchWithRelax(
    target, query, { ...extra, display: wide ? 100 : want }, listPath
  );
  if (!rawItems.length) return { items: [], root, note, rerankNote: "" };
  const sorted = rerankByName(rawItems, query, fields);
  const items = wide ? sorted.slice(0, want) : sorted;
  let rerankNote = "";
  const promoted = items.filter((x) => rawItems.indexOf(x) >= items.length);
  if (promoted.length) {
    rerankNote =
      `※ 법제처 검색은 부분일치 + 이름 가나다순이라 검색어와 정확히 일치하는 항목(${label})이 뒤로 밀립니다. ` +
      `"${query}"에 더 가깝게 일치하는 ${promoted.length}건을 앞으로 재정렬했습니다.\n\n`;
  }
  const total = Number(root.totalCnt) || 0;
  // 접두일치조차 없으면(>19) 완전일치가 100건 밖에 있을 수 있으므로 경고
  if (wide && total > 100 && nameMatchRank(items[0], query, fields) > 19) {
    rerankNote +=
      `※ 총 ${total}건 중 앞 100건만 확인했고 그 안에 이름이 "${query}"로 시작하는 항목(${label})이 없습니다. ` +
      `검색어를 더 구체적으로 바꾸거나 display를 100으로 지정해 확인하세요.\n\n`;
  }
  return { items, root, note, rerankNote };
}

// ---------------------------------------------------------------- 판례·결정례 랭킹

/** "2016.7.18." / "20240712" → 20160718 형태의 비교용 정수 */
function dateKey(s) {
  const m = String(s || "").match(/(\d{4})\D*(\d{1,2})\D*(\d{1,2})/);
  return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : 0;
}

/**
 * 판례의 법원명 판정.
 * 법제처 판례 DB에는 출처가 다른 두 계열이 섞여 있고, 국세법령정보시스템 계열은
 * 법원명 필드가 비어 있는 대신 사건번호가 "대법원-2024-다-233854" 형태다.
 * 그래서 curt(법원명) 파라미터를 API에 그대로 넘기면 이 계열이 통째로 탈락한다
 * (실측: "중간배당" 전체 10건 → curt=대법원 0건, 그중 2건이 실제 대법원 사건).
 */
function courtOf(x) {
  const n = String(x["법원명"] || "").trim();
  if (n) return n;
  const m = String(x["사건번호"] || "").match(/^([가-힣]+법원)/);
  return m ? m[1] : "";
}

/** 사건번호 정규화 — "대법원-2024-다-233854"와 "2024다233854"를 같은 건으로 본다 */
function caseKey(x) {
  return String(x["사건번호"] || "").replace(/^[가-힣]+법원-/, "").replace(/[\s\-·]/g, "");
}

/** 법원 위계(대법원>고법·특허>그 밖의 법원>불명) + 전원합의체 가산 */
function precRank(x) {
  const c = courtOf(x);
  let tier = 3;
  if (/대법원/.test(c)) tier = 0;
  else if (/고등법원|특허법원/.test(c)) tier = 1;
  else if (/법원/.test(c)) tier = 2;
  const plenary = /전원합의체/.test(`${x["사건명"] || ""}${x["판결유형"] || ""}${x["선고"] || ""}`);
  return tier * 2 + (plenary ? 0 : 1);
}

/** 검색어 토큰 중 제목에 포함된 개수(많을수록 상위) */
function tokenCoverage(title, q) {
  const t = normName(title);
  return String(q).trim().split(/\s+/).filter((tk) => tk && t.includes(normName(tk))).length;
}

// ---------------------------------------------------------------- tools

const COMMITTEE = {
  admin_appeal: "decc", ftc: "ftc", privacy: "ppc", labor: "nlrc", acrc: "acr",
  env: "ecc", kcc: "kcc", employment_insurance: "eiac", industrial_accident: "iaciac", land: "oclt",
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const TOOLS = [
  {
    name: "search_law",
    description: "현행 법령(법률·대통령령·부령 등) 검색. 법령명 또는 본문 키워드로 검색해 MST(법령일련번호)·법령ID·시행일·공포일을 반환. 조문 본문이 필요하면 결과의 MST로 get_law_text를 호출. 법제처 법령명 검색은 부분일치(예: '상법'이 '보상법·배상법'에도 걸림) + 가나다순이므로, 이 서버가 1페이지 요청에 한해 완전일치·접두일치를 앞으로 자동 재정렬해 반환한다.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어 (예: 법인세법)" },
        search: { type: "integer", description: "1=법령명 검색(기본), 2=본문 검색" },
        display: { type: "integer", description: "결과 수 (기본 10, 최대 100)" },
        page: { type: "integer", description: "페이지 (기본 1)" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      const mode = a.search || 1;
      const want = Math.min(a.display || 10, 100);
      const page = a.page || 1;
      // 법령명 검색 1페이지는 넉넉히(100건) 받아 완전일치 우선으로 재정렬한 뒤 잘라 준다.
      const wide = mode === 1 && page === 1 && want < 100;
      const { items: raw, root, note } = await searchWithRelax(
        "law", a.query,
        { search: mode, display: wide ? 100 : want, page },
        (r) => r.law
      );
      if (!raw.length) return `"${a.query}" 검색 결과가 없습니다. (총 ${root.totalCnt || 0}건)`;

      const LAW_FIELDS = ["법령명한글", "법령약칭명"];
      let items = raw;
      let rerankNote = "";
      if (mode === 1) {
        const sorted = rerankByName(raw, a.query, LAW_FIELDS);
        items = wide ? sorted.slice(0, want) : sorted;
        const promoted = items.filter((x) => raw.indexOf(x) >= items.length);
        if (promoted.length) {
          rerankNote =
            `※ 법제처 법령명 검색은 부분일치·가나다순이라 "${a.query}"에 정확히 대응하는 법령이 뒤로 밀립니다. ` +
            `완전일치·접두일치 ${promoted.length}건을 앞으로 재정렬했습니다.\n\n`;
        }
        const total = Number(root.totalCnt) || 0;
        if (wide && total > 100 && nameMatchRank(items[0], a.query, LAW_FIELDS) > 9) {
          rerankNote +=
            `※ 총 ${total}건 중 앞 100건만 확인했고 그 안에 완전일치 법령이 없습니다. ` +
            `검색어를 더 구체적으로 바꾸거나 page를 넘겨 확인하세요.\n\n`;
        }
      }

      const lines = items.map((x) =>
        `${statusLabel(x["시행일자"], x["현행연혁코드"])} ${x["법령명한글"]}${x["법령약칭명"] ? ` (약칭: ${x["법령약칭명"]})` : ""}\n` +
        `  MST(법령일련번호): ${x["법령일련번호"]} | 법령ID: ${x["법령ID"]} | ${x["법령구분명"]} | 소관: ${x["소관부처명"]}\n` +
        `  공포 ${fmtDate(x["공포일자"])} (${x["제개정구분명"]}, 공포번호 ${x["공포번호"]}) / 시행 ${fmtDate(x["시행일자"])}`
      );
      return note + rerankNote + `총 ${root.totalCnt}건 중 ${items.length}건 (조회기준일 ${fmtDate(todayKST())})\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "get_law_text",
    description: "법령 조문 원문 조회. mst(권장, search_law의 MST) 또는 law_id로 조회. jo에 조번호를 주면 해당 조문만, 생략하면 조문 목차를 반환. jo='별표 2'면 그 시행일 버전의 별표 본문과 파일 주소(옛 판 별표도 이렇게 본다). jo='부칙'(또는 '부칙 <공포번호|공포일>')이면 부칙(시행일·경과조치)을 반환. 본문은 시행일법령 기준이라 먼저 공포됐지만 시행이 늦은 판이 현행일 때도 그 사이 신설·개정 조문이 반영된다. 현행/연혁/시행예정을 연혁 목록으로 판정해 표기하고, 연혁 버전이면 현행 MST를 함께 안내.",
    inputSchema: {
      type: "object",
      properties: {
        mst: { type: "string", description: "법령일련번호(MST) — search_law 결과의 MST. 특정 시점 버전을 가리킴(권장)" },
        law_id: { type: "string", description: "법령ID — MST가 없을 때 사용(항상 현행 기준)" },
        jo: { type: "string", description: "조번호 (예: '제38조', '38', '10의2'). 생략 시 조문 목차 반환. '부칙'이면 최근 부칙 3건 본문과 전체 부칙 목록, '부칙 21448'(공포번호)·'부칙 2026.3.6'(공포일)이면 그 부칙만(경과조치·시행일 단서 확인용)" },
        full: { type: "boolean", description: "true면 jo 없이도 전체 조문 본문 반환(응답이 매우 클 수 있음)" },
      },
    },
    handler: async (a) => {
      if (!a.mst && !a.law_id) throw new Error("mst 또는 law_id 중 하나는 필수입니다. search_law로 먼저 MST를 확인하세요.");
      const addenda = parseAddendaQuery(a.jo);
      const annexQ = addenda ? null : String(a.jo ?? "").trim().match(/^\[?\s*(별표|별지|서식)\s*(?:제\s*)?(\d+)?\s*호?\s*(?:의\s*(\d+))?/);
      const jo = addenda || annexQ ? undefined : normalizeJo(a.jo);
      const { law, source, label, note } = await resolveLawText({ mst: a.mst, lawId: a.law_id, jo });
      const basic = law["기본정보"] || {};
      const efYd = String(basic["시행일자"] || basic["조문별시행일자"] || "").replace(/[^0-9]/g, "");
      const lawName = basic["법령명_한글"] || "";
      let head =
        `${lawName} ${label || statusLabel(efYd)}\n` +
        `공포 ${fmtDate(basic["공포일자"])} (${basic["제개정구분"] || ""}, 공포번호 ${basic["공포번호"] || ""}) / 시행 ${fmtDate(efYd)} / 소관 ${(basic["소관부처"] || {})["content"] || basic["소관부처명"] || ""}\n` +
        `조회기준일 ${fmtDate(todayKST())} — 위 시행일 버전의 본문입니다.` +
        (efYd > todayKST() ? " ⚠ 이 버전은 아직 시행되지 않았습니다. 현행 조문이 필요하면 search_law에서 [현행] MST를 확인하세요." : "") +
        (note ? `\n${note}` : "") +
        (source === "law" ? "\n※ 시행일법령 본문 조회에 실패해 현행법령 API 본문으로 대신 응답했습니다. 나중에 공포된 개정 조문이 빠져 있을 수 있으니 get_law_history로 개정 이력을 함께 확인하세요." : "") +
        "\n\n";
      if (addenda) return clip(head + renderAddenda(law, addenda));
      if (annexQ) return clip(head + renderAnnex(law, annexQ, efYd));
      const units = arr((law["조문"] || {})["조문단위"]);
      if (!units.length) {
        return head + (jo
          ? `(이 시행일 버전에 해당 조문이 없습니다. 신설·삭제 여부는 get_law_history로 다른 시행일 버전과 대조하세요)`
          : "(조문 데이터가 없습니다)");
      }
      if (jo) {
        const body = units.map((u) => renderJo(u)).join("\n\n");
        return clip(head + body);
      }
      if (a.full) return clip(head + units.map((u) => renderJo(u)).join("\n\n"));
      // 목차 모드
      const toc = units
        .filter((u) => u["조문여부"] === "조문")
        .map((u) => `제${u["조문번호"]}조${u["조문가지번호"] && u["조문가지번호"] !== "0" ? `의${u["조문가지번호"]}` : ""} ${strip(u["조문제목"] || "")}`);
      return clip(head + `[조문 목차 — 본문은 jo 파라미터로 조회]\n` + toc.join("\n"));
    },
  },
  {
    name: "get_law_history",
    description: "법령의 연혁·시행예정 타임라인 조회(시행일자별 버전 목록). 개정 추적과 '현행 vs 시행예정' 구분에 사용.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "법령명 (예: 법인세법) — 법령명을 모르면 law_id 또는 mst" },
        law_id: { type: "string", description: "법령ID(예: 000820) — query 대신. 법령명을 찾아 연혁을 조회" },
        mst: { type: "string", description: "법령일련번호(MST) — query 대신. 법령명을 찾아 연혁을 조회" },
        display: { type: "integer", description: "버전 수 (기본 20)" },
      },
    },
    handler: async (a) => {
      // 법령명 대신 법령ID·MST만 준 호출도 받는다 — 2026-11-20 업무 에이전트가 get_law_text에서 쓰던 law_id(000820)를
      // 그대로 넘겨 '필수 인자 누락: query'로 두 번 실패. 그 법령의 기본정보에서 법령명을 찾아 같은 조회를 한다.
      if (!a.query || !String(a.query).trim()) {
        const id = String(a.law_id || "").trim(), mst = String(a.mst || "").trim();
        if (!id && !mst) throw new Error("query(법령명), law_id(법령ID), mst(법령일련번호) 중 하나는 필수입니다.");
        const d = await drf("lawService.do", Object.assign({ target: "law", JO: "000100" }, mst ? { MST: mst } : { ID: id }));
        const name = (((d && d["법령"]) || {})["기본정보"] || {})["법령명_한글"];
        if (!name) return `${mst ? `MST ${mst}` : `법령ID ${id}`}에 해당하는 법령을 찾지 못했습니다. search_law로 법령명을 확인해 query로 주세요.`;
        a = Object.assign({}, a, { query: String(name).trim() });
      }
      // nw(1 연혁·2 시행예정·3 현행)를 주지 않으면 현행(·시행예정)판만 와서 '연혁' 조회가 되지 않았다 — 2026-12-02 답변 비교 31절:
      // 하도급법 연혁이 '총 2건'(법률+시행령)에 현행 1줄만 나와 최근 2년 개정을 이 도구로 볼 수 없었음. 판 목록을 모두 받도록 nw를 명시한다.
      const disp = Math.min(a.display || 20, 100);
      let data = await drf("lawSearch.do", { target: "eflaw", query: a.query, nw: "1,2,3", display: disp, sort: "efdes" });
      let root = data.LawSearch || {};
      let all = arr(root.law);
      let fallbackNote = "";
      if (!all.length) {
        data = await drf("lawSearch.do", { target: "eflaw", query: a.query, display: disp, sort: "efdes" });
        root = data.LawSearch || {};
        all = arr(root.law);
        if (all.length) fallbackNote = "※ 연혁판 포함 조회가 0건이라 현행·시행예정판만 표시합니다(과거 개정판은 빠져 있을 수 있음).\n";
      }
      let exact = all.filter((x) => x["법령명한글"] === a.query.trim());
      // 이름 검색은 시행령·시행규칙 등 같은 이름이 들어간 다른 법령의 판까지 섞여 display 안에서 이 법령 판이 밀려난다
      // (하도급법: 검색 전체 144건 중 앞 15건에 이 법률 9개 판). 법령ID를 알면 그 ID로 다시 받아 이 법령 판만 센다.
      const lid = exact.length ? exact[0]["법령ID"] : "";
      if (lid && !fallbackNote) {
        const byId = await drf("lawSearch.do", { target: "eflaw", LID: String(lid), nw: "1,2,3", display: disp, sort: "efdes" });
        const r2 = byId.LawSearch || {};
        const l2 = arr(r2.law).filter((x) => String(x["법령ID"]) === String(lid));
        if (l2.length) { exact = l2; root = r2; all = arr(r2.law); }
      }
      const list = exact.length ? exact : all;
      if (!list.length) return `"${a.query}"의 연혁을 찾지 못했습니다.`;
      const lines = list.map((x) =>
        `${statusLabel(x["시행일자"], x["현행연혁코드"])} 시행 ${fmtDate(x["시행일자"])} | 공포 ${fmtDate(x["공포일자"])} (${x["제개정구분명"]}, 공포번호 ${x["공포번호"]}) | MST ${x["법령일련번호"]} | ${x["법령명한글"]}`
      );
      const more = Number(root.totalCnt) > all.length ? ` — 검색 전체 ${root.totalCnt}건 중 앞 ${all.length}건만 받음(display를 늘려 다시 조회)` : "";
      return fallbackNote + `${exact.length ? `"${a.query.trim()}" ` : ""}${list.length}개 판 (조회기준일 ${fmtDate(todayKST())}, 시행일 내림차순${more})\n\n` + lines.join("\n");
    },
  },
  {
    name: "search_admin_rule",
    description: "행정규칙(고시·훈령·예규·지침) 검색. 법률이 아닌 규범(예: 중소기업회계기준 고시)은 search_law가 아니라 이 도구를 사용. 본문은 결과의 '행정규칙일련번호'로 get_admin_rule 호출. 기본은 현행 판만 나온다 — 지난 시점에 적용되던 옛 판은 history=true로 찾는다.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
        history: { type: "boolean", description: "true면 현행이 아닌 옛 판(연혁)의 일련번호를 발령일 최신순으로 준다. 옛 위반·거래에 그 당시 고시를 적용해야 할 때(부칙의 경과조치 등) 쓴다" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      const { items, root, note, rerankNote } = await nameSearch({
        target: "admrul", query: a.query, display: a.history ? 100 : a.display,
        extra: a.history ? { nw: "2" } : {},
        fields: ["행정규칙명"], label: "행정규칙", listPath: (r) => r.admrul,
      });
      if (!items.length) return `"${a.query}" 행정규칙 ${a.history ? "연혁(옛 판) " : ""}검색 결과가 없습니다.`;
      if (a.history) {
        // 이름이 검색어와 같은 등급끼리 묶어 발령일 최신순으로(어느 판이 그 시점에 시행 중이었는지 바로 보이게)
        const ranked = items.map((x) => ({ x, r: Math.floor(nameMatchRank(x, a.query, ["행정규칙명"]) / 10) }))
          .sort((p, q) => p.r - q.r || String(p.x["행정규칙명"]).localeCompare(String(q.x["행정규칙명"])) || dateKey(q.x["발령일자"]) - dateKey(p.x["발령일자"])).map((e) => e.x);
        const cut = ranked.slice(0, Math.min(a.display || 30, 100));
        return note + `전체 판(현행·옛 판) 총 ${root.totalCnt}건 중 ${cut.length}건, 발령일 최신순\n\n` + cut.map((x) =>
          `${x["행정규칙명"]} (${x["행정규칙종류"] || ""}) | 행정규칙일련번호(본문조회용): ${x["행정규칙일련번호"]} | 발령 ${fmtDate(x["발령일자"])}${x["발령번호"] ? " 제" + x["발령번호"] + "호" : ""} | 시행 ${fmtDate(x["시행일자"])} | ${x["현행연혁구분"] || ""}`).join("\n");
      }
      const lines = items.map((x) =>
        `${x["행정규칙명"]} (${x["행정규칙종류"] || ""})\n` +
        `  행정규칙일련번호(본문조회용): ${x["행정규칙일련번호"]} | 행정규칙ID(본문조회에 사용 금지): ${x["행정규칙ID"] || "-"}\n` +
        `  소관: ${x["소관부처명"]} | 발령 ${fmtDate(x["발령일자"])} | 시행 ${fmtDate(x["시행일자"])} | ${x["현행연혁구분"] || ""}`
      );
      return note + rerankNote + `총 ${root.totalCnt}건 중 ${items.length}건\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "get_admin_rule",
    description: "행정규칙 본문 조회. id에는 반드시 search_admin_rule 결과의 '행정규칙일련번호'(13자리)를 입력 (행정규칙ID를 넣으면 조회 실패). 질문의 핵심어가 있는 대목은 find(예: '지급기한,면제')로 바로 찾는다 — 긴 지침·고시를 받았으면 질문마다 find로 다시 확인한다. 긴 고시는 응답 상한을 넘으므로 jo(조문 번호, 예: '제5-18조')로 그 조문만 받거나 start로 이어 읽는다. 조문 번호(제N조)가 없는 지침은 맨 앞에 목차가 붙고, jo에 항목 번호(예: '21')를 넣으면 그 항목을 준다. 배점·점수 산식·부과기준 같은 숫자는 별표에 있는 경우가 많다 — jo='별표'(목록) 또는 '별표 2'로 별표 본문·파일을 받는다. 상한을 넘으면 응답 끝에 잘린 뒤쪽 조문 목록과 다음 start 값이 붙는다.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "행정규칙일련번호 (13자리, 예: 2000000022226)" },
        jo: { type: "string", description: "조문 번호 — 그 조문만 반환. 고시식 번호도 됨(예: '제5-18조', '5-18', '제10조의2'). 쉼표로 여러 개('5-18,5-19'). '부칙'이면 최근 부칙 3건과 전체 부칙 목록, '부칙 2026.11.3'(공포일)·'부칙 2026-48'(발령번호)이면 그 부칙만. '별표 2'·'별지 1'이면 그 별표·서식의 본문과 파일 주소" },
        find: { type: "string", description: "본문·부칙·별표에서 찾을 낱말. 쉼표로 여러 개('지급기한,면제,예외') — 낱말마다 그 말이 든 조문·항목을 제목과 함께 준다. 띄어쓰기는 무시한다" },
        start: { type: "integer", description: "본문을 이 글자 위치부터 반환(긴 고시 이어 읽기 — 앞 응답 끝의 '다음 start' 값)" },
      },
      required: ["id"],
    },
    handler: async (a) => {
      const id = String(a.id).trim();
      if (id.length < 10) {
        throw new Error(`"${id}"는 행정규칙ID로 보입니다. 본문 조회에는 13자리 '행정규칙일련번호'가 필요합니다. search_admin_rule 결과의 '행정규칙일련번호(본문조회용)' 값을 사용하세요.`);
      }
      const data = await drf("lawService.do", { target: "admrul", ID: id });
      const svc = data.AdmRulService || {};
      const basic = svc["행정규칙기본정보"] || {};
      let out =
        `${basic["행정규칙명"] || ""} (${basic["행정규칙종류"] || ""})\n` +
        `소관 ${basic["소관부처명"] || ""} | 발령 ${fmtDate(basic["발령일자"])} (발령번호 ${basic["발령번호"] || ""}) | 시행 ${fmtDate(basic["시행일자"])}\n\n`;
      const artRoot = svc["조문"] || {};
      const arts = arr(artRoot["조문단위"] || artRoot["조"] || svc["조문내용"]);
      const rawTexts = arts.map((u) => (typeof u === "string" ? strip(u) : strip(u["조문내용"] || JSON.stringify(u))));
      // 법제처 응답은 고시 본문 전체가 한 덩어리(조문이 이어 붙음)로 오기도 한다 → 조문 머리 "제5-18조(" 위치로 나눈다.
      // 본문 속 인용("제3조(…)에 따른")을 머리로 오인하지 않게, 번호가 앞 머리보다 커지는 것만 머리로 본다.
      const numOf = (k) => k.split(/[-의]/).map(Number);
      const geq = (x, y) => { for (let i = 0; i < Math.max(x.length, y.length); i++) { const a1 = x[i] || 0, b1 = y[i] || 0; if (a1 !== b1) return a1 > b1; } return false; };
      const splitArts = (t) => {
        const re = /제(\d+(?:-\d+)*)조(?:의(\d+))?\(/g;
        const cuts = []; let prev = null, m;
        while ((m = re.exec(t))) { const k = m[1] + (m[2] ? "의" + m[2] : ""); if (!prev || geq(numOf(k), numOf(prev))) { cuts.push(m.index); prev = k; } }
        if (cuts.length < 2) return [t];
        const out2 = [];
        if (cuts[0] > 0) out2.push(t.slice(0, cuts[0]));
        cuts.forEach((c, i) => out2.push(t.slice(c, cuts[i + 1] ?? t.length)));
        return out2;
      };
      // 조문 번호(제1조…)가 없는 지침·예규: 법제처가 줄바꿈 없이 한 덩어리로 준다 → 항목 머리(Ⅰ. / 1. / 가. / (1)) 앞에 줄을 나누고 목차를 만든다
      // (2026-12-22 — 하도급거래공정화지침 2만 7천 자에서 Ⅲ.21.마 '조사 전 자진시정' 조항을 못 봄. jo='21'에는 인용문 속 '제9조·제64조'를 조문 목록이라고 안내했다)
      const noJo = rawTexts.length > 0 && !rawTexts.some((t) => /제\s*1\s*조(?:의\d+)?\s*\(/.test(t)) && rawTexts.join("").length > 1500;
      if (noJo) for (let i = 0; i < rawTexts.length; i++) rawTexts[i] = breakItems(rawTexts[i]);
      const texts = noJo ? rawTexts.flatMap((t) => t.split("\n")).filter((t) => t.trim()) : rawTexts.flatMap(splitArts);
      const sections = noJo ? itemSections(texts) : [];
      // 조문 머리 번호: "제5-18조(…)", "제10조의2(…)" → "5-18", "10의2"
      const joKey = (t) => { const m = String(t).replace(/\s+/g, "").match(/^제(\d+(?:-\d+)*)조(?:의(\d+))?/); return m ? m[1] + (m[2] ? "의" + m[2] : "") : null; };
      const normJo = (j) => String(j).replace(/\s+/g, "").replace(/^제/, "").replace(/조(?=의|$)/, "").replace(/조$/, "");
      // 부칙: 응답의 '부칙'이 붙은 항목을 모은다(문자열 또는 {부칙공포일자, 부칙공포번호, 부칙내용}).
      const addenda = [];
      let adNote = "";
      const walkAd = (x, meta) => {
        if (x === undefined || x === null) return;
        if (typeof x === "string") {
          const dm = x.match(/<\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/);
          const t = strip(x.replace(/<([^<>]*\d{4}\.[^<>]*)>/g, "〈$1〉")).trim();
          if (t) addenda.push({ ...meta, date: meta.date || (dm ? dm[1] + dm[2].padStart(2, "0") + dm[3].padStart(2, "0") : undefined), text: t });
          return;
        }
        if (Array.isArray(x)) { x.forEach((y) => walkAd(y, meta)); return; }
        if (typeof x === "object") {
          if ("부칙내용" in x) {
            const body = Array.isArray(x["부칙내용"]) ? x["부칙내용"].map((y) => (typeof y === "string" ? y : JSON.stringify(y))).join("\n") : String(x["부칙내용"] ?? "");
            const t = strip(body.replace(/<([^<>]*\d{4}\.[^<>]*)>/g, "〈$1〉")).trim();
            if (t) addenda.push({ date: x["부칙공포일자"] || meta.date, no: x["부칙공포번호"] || meta.no, text: t });
            return;
          }
          Object.entries(x).forEach(([k, v]) => { if (!/공포일자|공포번호/.test(k)) walkAd(v, meta); });
        }
      };
      Object.keys(svc).filter((k) => k.includes("부칙")).forEach((k) => walkAd(svc[k], {}));
      // 실제 응답: 부칙공포일자·부칙공포번호가 쉼표로 이어지고 부칙내용에 모든 부칙이 이어 붙어 온다 → '부칙 〈제N호, YYYY. M. D.〉' 머리로 나눈다.
      {
        const mk = /부칙\s*(?:\([^()]{0,120}\)\s*)?〈\s*(?:(제?\s*[\d-]+\s*호)\s*,?\s*)?(\d{4})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})\s*\.?\s*〉/g;
        const split = [];
        const listed = new Set();
        for (const d of addenda) String(d.no || "").split(",").map((x) => x.replace(/[제호\s]/g, "")).filter((x) => /\d/.test(x)).forEach((x) => listed.add(x));
        for (const d of addenda) {
          const t = d.text; const heads = [...t.matchAll(mk)];
          if (heads.length < 2 && !String(d.date || "").includes(",")) { split.push(d); continue; }
          if (!heads.length) { split.push({ ...d, date: undefined, no: undefined }); continue; }
          heads.forEach((h, i) => {
            const end = i + 1 < heads.length ? heads[i + 1].index : t.length;
            split.push({ date: h[2] + h[3].padStart(2, "0") + h[4].padStart(2, "0"), no: h[1] ? h[1].replace(/[제호\s]/g, "") : undefined, text: t.slice(h.index, end).trim() });
          });
        }
        // 같은 부칙이 원문에 두 번 실린 경우(같은 번호·같은 본문) 한 번만
        const seen = new Set();
        const uniq = split.filter((d) => { const k = (d.no || "") + "|" + (d.date || "") + "|" + d.text.replace(/\s+/g, ""); if (seen.has(k)) return false; seen.add(k); return true; });
        uniq.sort((x, y) => String(x.date || "").localeCompare(String(y.date || "")));
        addenda.splice(0, addenda.length, ...uniq);
        const parsedNos = new Set(uniq.map((d) => d.no).filter(Boolean));
        const onlyListed = [...listed].filter((x) => !parsedNos.has(x));
        if (listed.size > 1 && onlyListed.length) adNote = `\n[주의] 응답의 부칙 발령번호 목록은 ${listed.size}건인데 본문에서 나눈 부칙에는 ${onlyListed.map((x) => "제" + x + "호").join(", ")}가 없습니다(원문 본문에 빠졌거나 다른 번호로 적힘). 그 부칙은 국가법령정보센터 행정규칙 화면에서 확인하세요.`;
      }
      // 별표: 본문(글로 온 것)과 파일 주소. 전에는 전문을 받을 때 맨 끝 목록에만 있어 조문·낱말로 찾으면 별표가 있는 줄 몰랐다
      // (2026-12-22 실측: 협상에 의한 계약체결기준의 기술능력·입찰가격 평가 산식은 별표에만 있음).
      const annexes = arr((svc["별표"] || {})["별표단위"]);
      const annexLine = (b) => `- ${b["별표구분"] || "별표"}${Number(b["별표번호"]) ? ` ${Number(b["별표번호"])}${Number(b["별표가지번호"]) ? "의" + Number(b["별표가지번호"]) : ""}` : ""} ${strip(b["별표제목"] || "").trim()}` +
        (b["별표서식파일링크"] || b["별표서식PDF파일링크"] ? ` | 파일: https://www.law.go.kr${b["별표서식파일링크"] || b["별표서식PDF파일링크"]}` : "");
      const annexTail = annexes.length ? `\n\n[이 규정의 별표·서식 ${annexes.length}건 — 본문은 jo='별표 N', 배점·산식·부과기준 등은 여기에 있을 수 있음]\n` + annexes.slice(0, 15).map(annexLine).join("\n") + (annexes.length > 15 ? `\n- … 외 ${annexes.length - 15}건(전체 목록은 jo='별표')` : "") : "";
      const anQ = a.jo !== undefined && a.jo !== null ? String(a.jo).trim().match(/^\[?\s*(별표|별지|서식)\s*(?:제\s*)?(\d+)?\s*호?\s*(?:의\s*(\d+))?/) : null;
      if (anQ) {
        if (!annexes.length) return out + `(이 행정규칙 응답에 별표·서식이 없습니다. search_annex에 규정 이름을 넣어 한 번 더 확인하세요)`;
        return clip(out + renderAnnex(svc, anQ, ""));
      }
      const adQ = a.jo !== undefined && a.jo !== null ? String(a.jo).trim().match(/^부칙\s*(.*)$/) : null;
      if (adQ) {
        if (!addenda.length) throw new Error(`이 행정규칙 응답에 부칙 항목이 없습니다(응답 항목: ${Object.keys(svc).join(", ")}). 부칙은 국가법령정보센터 행정규칙 화면(admRulInfoR.do?admRulSeq=${id})에서 확인하세요.`);
        const qd = adQ[1].match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})\D*$/);
        const key = qd ? qd[1] + qd[2].padStart(2, "0") + qd[3].padStart(2, "0") : adQ[1].replace(/[^0-9A-Za-z가-힣]/g, "");
        const norm = (v) => String(v || "").replace(/[^0-9A-Za-z가-힣]/g, "");
        const label = (d) => `부칙${d.date ? " <" + fmtDate(d.date) + (d.no ? ", 제" + d.no + "호" : "") + ">" : ""}`;
        let pick = addenda;
        if (key) pick = addenda.filter((d) => (d.date && norm(d.date).startsWith(key)) || (d.no && norm(d.no) === key));
        if (!pick.length) throw new Error(`'${adQ[1]}'에 맞는 부칙이 없습니다. 있는 부칙: ${addenda.map(label).join(" / ").slice(0, 1500)}${adNote}`);
        const shown = key ? pick : pick.slice(-3);
        return clip(out + (key ? "" : `[부칙 ${addenda.length}건 중 최근 ${shown.length}건 — 특정 부칙은 jo='부칙 2026.11.3'처럼 공포일 또는 발령번호]\n\n`) + shown.map((d) => label(d) + "\n" + d.text).join("\n\n") + (key ? "" : `\n\n[전체 부칙 목록]\n` + addenda.map(label).join("\n")) + adNote);
      }
      if (a.find !== undefined && a.find !== null && String(a.find).trim() !== "") {
        const words = String(a.find).split(/[,，]/).map((w) => w.trim()).filter(Boolean).slice(0, 10);
        const units = (noJo ? sections.flatMap((x) => x.lines.map((l) => ({ head: x.path, text: l }))) : texts.map((t) => ({ head: "", text: t })))
          .concat(addenda.map((d) => ({ head: `부칙 ${d.date ? fmtDate(d.date) : ""}${d.no ? " 제" + d.no + "호" : ""}`.trim(), text: d.text })))
          .concat(annexes.map((b) => ({ head: `${b["별표구분"] || "별표"}${Number(b["별표번호"]) ? " " + Number(b["별표번호"]) : ""} ${strip(b["별표제목"] || "").trim()}`, text: strip([b["별표내용"]].flat(5).map((x) => (typeof x === "string" ? x : "")).join("\n")) })).filter((x) => x.text.trim()));
        const noBody = annexes.filter((b) => ![b["별표내용"]].flat(5).some((x) => typeof x === "string" && strip(x).trim()));
        const blocks = []; const none = [];
        for (const w of words) {
          const re = new RegExp([...w.replace(/\s+/g, "")].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*"), "i");
          const hit = units.filter((u) => re.test(u.text));
          if (!hit.length) { none.push(w); continue; }
          blocks.push(`■ '${w}' — ${hit.length}곳${hit.length > 12 ? "(앞 12곳만)" : ""}\n` + hit.slice(0, 12).map((u) => {
            const at = u.text.search(re), from = Math.max(0, at - 500), to = Math.min(u.text.length, at + 900);
            return `- ${u.head ? "[" + u.head + "] " : ""}${from > 0 ? "…" + (joKey(u.text) ? `(제${joKey(u.text).replace("의", "조의")}${joKey(u.text).includes("의") ? "" : "조"} 안) ` : "") : ""}${u.text.slice(from, to).trim()}${to < u.text.length ? "…" : ""}`;
          }).join("\n"));
        }
        if (none.length) blocks.push(`※ 이 본문에서 못 찾은 말: ${none.join(", ")} — 규정이 쓰는 다른 표현(예: 이의신청 → 이의를 제기, 폐업 → 사업의 폐지)으로 바꿔 다시 찾으세요.`);
        if (noBody.length) blocks.push(`※ 본문 글이 응답에 없어 찾지 못한 별표·서식 ${noBody.length}건은 파일을 열어 확인하세요.`);
        return clip(out + blocks.join("\n\n") + annexTail);
      }
      if (noJo && a.jo !== undefined && a.jo !== null && String(a.jo).trim() !== "") {
        const want = String(a.jo).split(/[,，]/).map((j) => j.replace(/\s+/g, "").replace(/^제/, "").replace(/[조항.]+$/, "")).filter(Boolean);
        const hit = sections.filter((x) => want.includes(x.no));
        if (!hit.length) throw new Error(`이 행정규칙은 조문 번호(제N조)가 없는 지침 형식입니다. 항목 번호 ${want.join(", ")}을(를) 찾지 못했습니다. 있는 항목: ${sections.map((x) => x.path).join(" / ").slice(0, 1800)}. 낱말로 찾으려면 find를 쓰세요.`);
        return clip(out + hit.map((x) => `[${x.path}]\n` + x.lines.join("\n")).join("\n\n"));
      }
      if (a.jo !== undefined && a.jo !== null && String(a.jo).trim() !== "") {
        const want = String(a.jo).split(/[,，]/).map(normJo).filter(Boolean);
        const hit = texts.filter((t) => want.includes(joKey(t)));
        if (!hit.length) {
          const keys = texts.map(joKey).filter(Boolean);
          throw new Error(`조문 ${want.map((w) => "제" + w + "조").join(", ")}을(를) 이 행정규칙에서 찾지 못했습니다. 있는 조문 번호 예: ${keys.slice(0, 8).join(", ")} … ${keys.slice(-5).join(", ")} (총 ${keys.length}개). jo 없이 start로 이어 읽을 수도 있습니다.`);
        }
        return clip(out + hit.join("\n\n") + (/별표|별지|서식/.test(hit.join(" ")) ? annexTail : ""));
      }
      if (noJo && sections.length > 3) out += `[목차 — 조문 번호가 없는 지침. 항목만 보려면 jo='항목 번호', 낱말로 찾으려면 find]\n` + sections.map((x) => x.path).join("\n").slice(0, 4000) + "\n\n";
      if (rawTexts.length) out += rawTexts.join("\n\n");
      if (addenda.length) out += `\n\n[부칙 ${addenda.length}건 — 본문은 jo='부칙'(최근 3건) 또는 jo='부칙 공포일'로 조회]`;
      if (annexes.length) out += `\n\n[별표·서식 ${annexes.length}건 — 본문은 jo='별표 N'. 배점·산식·부과기준 등은 여기에 있을 수 있음]\n` + annexes.map(annexLine).join("\n");
      out = withImgNote(out);
      // 긴 고시: 상한에서 그냥 자르지 말고 위치(start)·잘린 뒤쪽 조문 목록을 알린다(2026-12-04 — 증권의 발행 및 공시 등에 관한 규정 제5-18조가 잘려 할인율 적용배제 조항을 못 봄).
      const start = Math.max(0, Number.isFinite(+a.start) ? Math.floor(+a.start) : 0);
      const total = out.length;
      if (start === 0 && total <= MAX_OUT) return out;
      const room = MAX_OUT - 3000;
      const end = Math.min(total, start + room);
      let body = (start ? `[${start}자부터]\n` : "") + out.slice(start, end);
      if (end < total) {
        let pos = 0;
        const later = [];
        for (const t of texts) { const i = out.indexOf(t, pos); if (i >= 0) { pos = i; if (i >= end) { const k = joKey(t); const h = String(t).slice(0, 40).split("(")[1]; if (k) later.push(`제${k.includes("의") ? k.replace("의", "조의") : k + "조"}${h ? "(" + h.split(")")[0] + ")" : ""} @${i}`); } } }
        body += `\n\n…(출력 상한으로 ${end}자에서 끊음, 전체 ${total}자. 다음 start=${end}. 특정 조문만 보려면 jo='제5-18조'처럼 조문 번호를 넣으세요)`;
        if (later.length) body += `\n[끊긴 뒤쪽 조문 ${later.length}개 — 번호 @시작 위치]\n` + later.join("\n").slice(0, 2900);
      }
      return body;
    },
  },
  {
    name: "search_precedent",
    description: "법원 판례 검색(대법원·하급심). 사건번호를 알면 case_number로 정확 조회. 키워드는 AND 조건이므로 2~3단어 권장(0건이면 자동으로 완화 재검색, 사건명 검색이 0건이면 판결문 본문 검색까지 자동으로 함). 본문은 결과의 판례일련번호로 get_precedent 호출. court(법원명) 필터는 법제처 API에 넘기지 않고 서버가 사건번호·법원명 양쪽으로 판정해 거르므로, 법원명 필드가 비어 있는 국세법령정보시스템 계열 판례도 누락되지 않는다. 결과는 법원 위계(대법원>고법>그 밖) → 전원합의체 → 선고일 최신 순으로 정렬되고 같은 사건번호는 1건으로 합친다.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "키워드 (2~3단어 권장, 예: '해고 무효')" },
        case_number: { type: "string", description: "사건번호 정확 조회 (예: 2025다213906)" },
        court: { type: "string", description: "법원명 필터 (예: 대법원)" },
        search: { type: "integer", description: "1=사건명 검색(기본), 2=본문 검색" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
    },
    handler: async (a) => {
      if (!a.query && !a.case_number) throw new Error("query 또는 case_number 중 하나는 필수입니다.");
      const want = Math.min(a.display || 10, 100);
      // court는 curt로 넘기지 않는다 — 법원명이 빈 계열이 통째로 탈락하므로 아래에서 로컬 판정한다.
      const extra = { display: 100 };
      if (a.search) extra.search = a.search;
      let root, items, note = "";
      if (a.case_number) {
        const data = await drf("lawSearch.do", { target: "prec", nb: a.case_number, ...extra });
        root = data.PrecSearch || {};
        items = arr(root.prec);
      } else {
        ({ root, items, note } = await searchWithRelax("prec", a.query, extra, (r) => r.prec));
        // 2026-12-19: 사건명 검색이 0건이면 본문 검색(search=2)으로 한 번 더 — '민법 제673조'·'지체상금 감액'처럼 조문·법리
        // 낱말은 사건명에 거의 안 나와 0건이 되고, 부르는 쪽이 search=2를 모르고 '판례 없음'으로 끝냈다(답변 비교 시험 41).
        if (items.length === 0 && (!a.search || Number(a.search) === 1)) {
          const r2 = await searchWithRelax("prec", a.query, { ...extra, search: 2 }, (r) => r.prec);
          if (r2.items.length) {
            root = r2.root; items = r2.items;
            note = `※ 사건명 검색 0건 → 판결문 본문 검색(search=2)으로 다시 찾은 결과입니다. 본문에 낱말이 들어 있을 뿐인 판례가 섞이므로 get_precedent로 판시사항을 확인하고 고르세요.\n\n` + (r2.note || "");
          }
        }
      }
      const fetched = items.length;

      // ① 법원 필터를 로컬 판정으로 적용
      let filterNote = "";
      if (a.court) {
        const key = String(a.court).trim();
        const kept = items.filter((x) => courtOf(x).includes(key));
        const rescued = kept.filter((x) => !String(x["법원명"] || "").trim()).length;
        items = kept;
        if (rescued) {
          filterNote = `※ 법원명 필드가 비어 있어 법제처 API 필터로는 탈락했을 판례 ${rescued}건을 사건번호로 판정해 포함했습니다.\n\n`;
        }
      }
      // ② 사건번호 기준 중복 제거
      const seen = new Set();
      const deduped = [];
      let dupCount = 0;
      for (const x of items) {
        const k = caseKey(x) || `#${x["판례일련번호"]}`;
        if (seen.has(k)) { dupCount++; continue; }
        seen.add(k);
        deduped.push(x);
      }
      // ③ 법원 위계 → 전원합의체 → 선고일 최신 순
      const ranked = deduped
        .map((x, i) => ({ x, i, r: precRank(x), d: dateKey(x["선고일자"]) }))
        .sort((p, q) => p.r - q.r || q.d - p.d || p.i - q.i)
        .map((e) => e.x);
      const shown = ranked.slice(0, want);

      if (!shown.length) {
        return a.court
          ? `"${a.court}" 판례를 찾지 못했습니다. (검색 자체는 ${fetched}건이 나왔으나 법원 필터에서 모두 제외됨 — court 없이 다시 조회해 보세요.)`
          : `판례 검색 결과가 없습니다${a.case_number ? "" : "(사건명·판결문 본문 검색 모두 0건)"}. (다른 낱말로 바꾸거나 case_number로 조회해 보세요. 그래도 없으면 '관련 판례를 찾지 못함'으로 처리하고 판례를 지어내지 마세요.)`;
      }
      const dupNote = dupCount ? `※ 사건번호가 같은 중복 ${dupCount}건을 합쳤습니다.\n\n` : "";
      const lines = shown.map((x) =>
        `${courtOf(x) || "(법원명 미표기)"} ${fmtDate(x["선고일자"])} ${x["선고"] || ""} ${x["사건번호"]} (${x["사건종류명"] || ""}${x["판결유형"] ? `, ${x["판결유형"]}` : ""})\n` +
        `  사건명: ${x["사건명"]}\n` +
        `  판례일련번호(본문조회용): ${x["판례일련번호"]} | 출처: ${x["데이터출처명"] || "-"}`
      );
      return note + filterNote + dupNote +
        `총 ${root.totalCnt || fetched}건 중 ${shown.length}건 (법원 위계 → 선고일 최신 순)\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "get_precedent",
    description: "판례 본문 조회(판시사항·판결요지·전문). id는 search_precedent 결과의 판례일련번호.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "판례일련번호" } },
      required: ["id"],
    },
    handler: async (a) => {
      const data = await drf("lawService.do", { target: "prec", ID: String(a.id).trim() });
      const s = data.PrecService || {};
      let out =
        `${s["법원명"] || ""} ${fmtDate(s["선고일자"])} 선고 ${s["사건번호"] || ""} ${s["사건명"] || ""}\n\n` +
        `■ 판시사항\n${strip(s["판시사항"]) || "(없음)"}\n\n` +
        `■ 판결요지\n${strip(s["판결요지"]) || "(없음)"}\n\n` +
        `■ 참조조문\n${strip(s["참조조문"]) || "(없음)"}\n\n` +
        `■ 참조판례\n${strip(s["참조판례"]) || "(없음)"}\n\n` +
        `■ 전문\n${strip(s["판례내용"]) || "(없음)"}`;
      return clip(out);
    },
  },
  {
    name: "search_interpretation",
    description: "법제처 법령해석례 검색. 본문은 결과의 법령해석례일련번호로 get_interpretation 호출.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      const want = Math.min(a.display || 10, 100);
      const { items: raw, root, note } = await searchWithRelax("expc", a.query, { display: 100 }, (r) => r.expc);
      if (!raw.length) return `"${a.query}" 법령해석례 검색 결과가 없습니다.`;
      // 안건명은 "OO시 - 「법률」 제N조(질의요지) 관련" 형식이라 완전일치가 무의미 —
      // 검색어 토큰 커버리지 → 회신일 최신 순으로 정렬한다.
      const items = raw
        .map((x, i) => ({ x, i, c: tokenCoverage(x["안건명"], a.query), d: dateKey(x["회신일자"]) }))
        .sort((p, q) => q.c - p.c || q.d - p.d || p.i - q.i)
        .map((e) => e.x)
        .slice(0, want);
      const lines = items.map((x) =>
        `${x["안건명"]}\n  안건번호 ${x["안건번호"] || "-"} | 해석기관 ${x["해석기관명"] || x["회신기관명"] || "-"} | 회신 ${fmtDate(x["회신일자"])}\n  법령해석례일련번호(본문조회용): ${x["법령해석례일련번호"]}`
      );
      return note + `총 ${root.totalCnt}건 중 ${items.length}건 (검색어 적합도 → 회신일 최신 순)\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "get_interpretation",
    description: "법령해석례 본문 조회(질의요지·회답·이유). id는 search_interpretation 결과의 법령해석례일련번호.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "법령해석례일련번호" } },
      required: ["id"],
    },
    handler: async (a) => {
      const data = await drf("lawService.do", { target: "expc", ID: String(a.id).trim() });
      const s = data.ExpcService || {};
      return clip(
        `${s["안건명"] || ""}\n안건번호 ${s["안건번호"] || "-"} | 해석기관 ${s["해석기관명"] || s["해석기관코드"] || "-"} | 회신 ${fmtDate(s["회신일자"])}\n\n` +
        `■ 질의요지\n${strip(s["질의요지"]) || "(없음)"}\n\n■ 회답\n${strip(s["회답"]) || "(없음)"}\n\n■ 이유\n${strip(s["이유"]) || "(없음)"}`
      );
    },
  },
  {
    name: "search_annex",
    description: "법령·행정규칙(고시·훈령·예규)의 별표·서식 검색. 별표 이름('제안서의 평가항목'), 법령·규정 이름('협상에 의한 계약체결기준'), 둘을 합친 말('국가계약법 시행규칙 별표 2')로 찾으며 HWP/PDF 파일 주소를 준다(그 주소는 fetch_page로 읽는다). '별표9', '별지 제1호서식' 같은 부속자료 확인에 사용.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어 (예: 법인세, 감가상각, 협상에 의한 계약체결기준)" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      // 법령(licbyl)·행정규칙(admbyl) × 별표 이름(search=1)·소속 규정 이름(search=2). 전에는 법령의 별표 이름만 찾아,
      // 설명과 달리 법령 이름으로는 늘 0건이고 고시·예규의 별표는 아예 나오지 않았다(2026-12-22 실측).
      const want = Math.min(a.display || 10, 100);
      const raw = String(a.query || "").trim();
      const nm = raw.match(/(별표|별지|서식)\s*(?:제\s*)?(\d+)?\s*호?\s*(?:의\s*(\d+))?\s*(?:서식)?/);
      const rest = nm ? raw.replace(nm[0], " ").replace(/\s+/g, " ").trim() : "";
      const byRule = !!(nm && nm[2] && rest);
      const q = byRule ? rest : raw;
      const listOf = (r) => { for (const v of Object.values(r || {})) { const l = arr(v).filter((x) => x && typeof x === "object" && "별표명" in x); if (l.length) return l; } return []; };
      const SRC = [["licbyl", "2", "법령"], ["admbyl", "2", "행정규칙"], ["licbyl", "1", "법령"], ["admbyl", "1", "행정규칙"]].filter((x) => !byRule || x[1] === "2");
      const run = (text) => Promise.all(SRC.map(async ([target, search, label]) => {
        try {
          const data = await drf("lawSearch.do", { target, search, query: text, display: 100 });
          const root = data[Object.keys(data)[0]] || {};
          return { target, search, label, total: Number(root.totalCnt) || 0, items: listOf(root) };
        } catch (e) { return { target, search, label, total: 0, items: [], error: e.message }; }
      }));
      let used = q, got = await run(q), note = "";
      const tokens = q.split(/\s+/);
      // 약칭('하도급법 시행령')은 별표 검색이 알아듣지 못한다 → 법령 검색으로 정식 이름을 찾아 다시
      if (!got.some((g) => g.items.length) && !got.some((g) => g.error) && /(법|령|규칙|규정)$/.test(q)) {
        try {
          const d2 = await drf("lawSearch.do", { target: "law", query: q, display: 100 });
          const laws = arr((d2[Object.keys(d2)[0]] || {}).law);
          const hit = laws.find((x) => normName(x["법령약칭명"]) === normName(q) || normName(x["법령명한글"]) === normName(q)) || (laws.length === 1 ? laws[0] : null);
          const full = hit && strip(hit["법령명한글"]);
          if (full && normName(full) !== normName(q)) { used = full; got = await run(full); if (got.some((g) => g.items.length)) note = `※ "${q}"의 정식 이름 "${full}"(으)로 찾은 결과입니다.\n\n`; }
        } catch (e) { /* 아래 완화 검색으로 */ }
      }
      if (!got.some((g) => g.items.length) && !got.some((g) => g.error) && tokens.length > 2) {
        used = tokens.slice(0, 2).join(" "); got = await run(used);
        if (got.some((g) => g.items.length)) note = `※ 원 검색어 "${q}" 0건 → 검색어를 "${used}"로 완화해 재검색한 결과입니다.\n\n`;
      }
      const failed = got.filter((g) => g.error);
      const failNote = failed.length ? `\n\n[주의] 일부 검색이 실패해 결과가 빠졌을 수 있습니다(${failed.map((g) => `${g.label} ${g.search === "2" ? "규정 이름" : "별표 이름"}: ${g.error}`).join(" / ")}). 0건이어도 '없음'을 뜻하지 않습니다.` : "";
      const ruleOf = (x) => strip(x["관련법령명"] || x["관련행정규칙명"] || "");
      const seen = new Set(), all = [];
      for (const g of got) for (const x of g.items) {
        const k = `${g.target}|${x["별표일련번호"] || x["별표서식파일링크"] || ruleOf(x) + x["별표번호"] + x["별표명"]}`;
        if (seen.has(k)) continue; seen.add(k);
        all.push({ x, g, rule: ruleOf(x), name: strip(x["별표명"] || "") });
      }
      const bare = (t) => normName(t).replace(/^\([^)]*\)/, "");
      const nq = bare(used);
      const grade = (n) => (n === nq ? 0 : n.startsWith(nq) ? 1 : n.includes(nq) ? 2 : 3);
      const numKey = (x) => Number(String(x["별표번호"] || "0").padEnd(6, "0")) || 0;
      const kindRank = (x) => (/별표/.test(x["별표종류"] || "") ? 0 : 1);
      let rows = all.map((e, i) => ({ ...e, i, r: Math.min(grade(bare(e.rule)), grade(bare(e.name))) }));
      if (byRule) {
        const num = Number(nm[2]), sub = Number(nm[3] || 0);
        rows = rows.filter((e) => { const v = String(e.x["별표번호"] || ""); const n = Number(v.slice(0, 4)), s2 = Number(v.slice(4)) || 0; return (nm[1] === "별표") === /별표/.test(e.x["별표종류"] || "별표") && (n === num || (n === 0 && num === 1)) && s2 === sub; });
      }
      rows.sort((m, n) => m.r - n.r || m.rule.localeCompare(n.rule) || kindRank(m.x) - kindRank(n.x) || numKey(m.x) - numKey(n.x) || m.i - n.i);
      if (!rows.length) return `"${a.query}" 별표·서식 검색 결과가 없습니다(법령·행정규칙의 별표 이름과 규정 이름을 모두 찾음${byRule && all.length ? ` — "${rest}"의 별표·서식 ${all.length}건 중 그 번호가 없음` : ""}). 규정 이름만 넣어 다시 찾거나, get_law_text·get_admin_rule에 jo='별표 N'을 넣어 확인하세요.` + failNote;
      const shown = rows.slice(0, want);
      const lines = shown.map(({ x, g, rule, name }) => {
        const v = String(x["별표번호"] || ""); const n = Number(v.slice(0, 4)), s2 = Number(v.slice(4));
        const seq = x["관련법령일련번호"] || x["관련행정규칙일련번호"] || "-";
        const pdf = x["별표서식PDF파일링크"], f = x["별표서식파일링크"];
        return `[${x["별표종류"] || ""}${n ? ` 제${n}호${s2 ? `의${s2}` : ""}` : ""}] ${name} — ${rule}${g.target === "admbyl" ? ` (행정규칙${x["행정규칙종류"] ? "·" + x["행정규칙종류"] : ""})` : ""}\n` +
          `  소관 ${x["소관부처명"] || "-"} | ${g.target === "admbyl" ? `행정규칙일련번호 ${seq} (발령 ${fmtDate(x["발령일자"])})` : `관련법령 MST ${seq} (공포 ${fmtDate(x["공포일자"])})`}` +
          (f ? `\n  파일: https://www.law.go.kr${f}` : "") + (pdf ? ` | PDF: https://www.law.go.kr${pdf}` : "");
      });
      const cut = got.filter((g) => g.total > g.items.length).map((g) => `${g.label} ${g.search === "2" ? "규정 이름" : "별표 이름"} ${g.total}건 중 ${g.items.length}건`);
      return note + `${rows.length}건 중 ${shown.length}건 (규정 이름·별표 이름이 검색어와 가까운 순)${cut.length ? `\n※ 더 있음: ${cut.join(", ")}만 받음 — 규정 이름을 더 구체적으로` : ""}\n\n` + lines.join("\n\n") + failNote;
    },
  },
  {
    name: "search_ordinance",
    description: "지방자치단체 자치법규(조례·규칙) 검색.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어 (예: 주차장 설치)" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      const { items, root, note, rerankNote } = await nameSearch({
        target: "ordin", query: a.query, display: a.display,
        fields: ["자치법규명"], label: "자치법규", listPath: (r) => r.law,
      });
      if (!items.length) return `"${a.query}" 자치법규 검색 결과가 없습니다.`;
      const lines = items.map((x) =>
        `${x["자치법규명"]} (${x["자치법규종류"] || ""}) — ${x["지자체기관명"] || ""}\n` +
        `  자치법규ID ${x["자치법규ID"]} | 공포 ${fmtDate(x["공포일자"])} | 시행 ${fmtDate(x["시행일자"])}`
      );
      return note + rerankNote + `총 ${root.totalCnt}건 중 ${items.length}건\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "search_constitutional_decision",
    description: "헌법재판소 결정례 검색.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      const want = Math.min(a.display || 10, 100);
      const { items: raw, root, note } = await searchWithRelax("detc", a.query, { display: 100 }, (r) => r.Detc || r.detc);
      if (!raw.length) return `"${a.query}" 헌재결정례 검색 결과가 없습니다.`;
      const items = raw
        .map((x, i) => ({ x, i, c: tokenCoverage(x["사건명"], a.query), d: dateKey(x["종국일자"]) }))
        .sort((p, q) => q.c - p.c || q.d - p.d || p.i - q.i)
        .map((e) => e.x)
        .slice(0, want);
      const lines = items.map((x) =>
        `${x["사건명"] || ""}\n  ${x["사건번호"] || ""} | 종국일자 ${fmtDate(x["종국일자"])} | 헌재결정례일련번호: ${x["헌재결정례일련번호"] || x["헌재결정례ID"] || "-"}`
      );
      return note + `총 ${root.totalCnt}건 중 ${items.length}건 (검색어 적합도 → 종국일 최신 순)\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "search_committee_decision",
    description: "10개 위원회 결정례·재결례 통합검색. source: admin_appeal(중앙·시도 행정심판), ftc(공정거래위), privacy(개인정보보호위), labor(노동위), acrc(국민권익위), env(중앙환경분쟁조정위), kcc(방송미디어통신위), employment_insurance(고용보험심사위), industrial_accident(산재보상보험재심사위), land(중앙토지수용위). 본문은 결과의 일련번호로 get_committee_decision 호출. (조세심판원·관세·소청심사는 법제처 API 미제공)",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: ["admin_appeal", "ftc", "privacy", "labor", "acrc", "env", "kcc", "employment_insurance", "industrial_accident", "land"], description: "위원회 구분" },
        query: { type: "string", description: "검색어 (2~3단어 권장)" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
      required: ["source", "query"],
    },
    handler: async (a) => {
      const target = COMMITTEE[a.source];
      if (!target) throw new Error(`알 수 없는 source: ${a.source}`);
      const want = Math.min(a.display || 10, 100);
      const { items: raw, root, note } = await searchWithRelax(target, a.query, { display: 100 }, (r) => {
        for (const k of Object.keys(r)) if (Array.isArray(r[k]) || (r[k] && typeof r[k] === "object" && r[k]["사건번호"])) return r[k];
        return r[target] || r[target.toLowerCase()] || r[cap(target)];
      });
      if (!raw.length) return `"${a.query}" ${a.source} 결정례 검색 결과가 없습니다.`;
      const dateOf = (x) => x["의결일자"] || x["결정일자"] || x["재결일자"] || x["처분일자"] || "";
      const titleOf = (x) => x["사건명"] || x["안건명"] || x["제목"] || "";
      // 안건명이 "OO의 OO 위반행위에 대한 건" 형식이라 완전일치가 무의미하고,
      // 법제처 기본 정렬이 안건명 가나다순이라 최신 결정례가 뒤로 밀린다 → 일자 최신 우선.
      const items = raw
        .map((x, i) => ({ x, i, d: dateKey(dateOf(x)), p: /전\s*원/.test(String(x["회의종류"] || "")) ? 0 : 1 }))
        .sort((m, n) => n.d - m.d || m.p - n.p || m.i - n.i)
        .map((e) => e.x)
        .slice(0, want);
      const lines = items.map((x) => {
        const serialKey = Object.keys(x).find((k) => k.endsWith("일련번호"));
        return `${titleOf(x)}\n  사건번호 ${x["사건번호"] || "-"} | ${x["재결청"] || x["회의종류"] || x["기관명"] || ""} | 일자 ${fmtDate(dateOf(x))}\n  일련번호(본문조회용): ${serialKey ? x[serialKey] : "-"}`;
      });
      return note + `총 ${root.totalCnt || raw.length}건 중 ${items.length}건 (일자 최신 순)\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "get_committee_decision",
    description: "위원회 결정례·재결례 본문 조회. source는 search_committee_decision과 동일, id는 검색 결과의 일련번호.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: ["admin_appeal", "ftc", "privacy", "labor", "acrc", "env", "kcc", "employment_insurance", "industrial_accident", "land"], description: "위원회 구분" },
        id: { type: "string", description: "결정문/재결례 일련번호" },
        start: { type: "integer", description: "이 글자 위치부터 이어 읽기(긴 결정문 — 앞 응답 끝의 '다음 start' 값)" },
      },
      required: ["source", "id"],
    },
    handler: async (a) => {
      const target = COMMITTEE[a.source];
      if (!target) throw new Error(`알 수 없는 source: ${a.source}`);
      const data = await drf("lawService.do", { target, ID: String(a.id).trim() });
      const root = data[Object.keys(data)[0]] || {};
      const PRIORITY = ["사건명", "안건명", "사건번호", "재결청", "처분청", "의결일자", "결정일자", "재결일자", "청구취지", "신청취지", "주문", "청구요지", "재결요지", "결정요지", "이유", "판단", "결정문내용", "재결례내용"];
      const seen = new Set();
      const parts = [];
      for (const k of PRIORITY) {
        if (root[k] !== undefined && String(root[k]).trim() !== "") {
          parts.push(`■ ${k}\n${strip(root[k])}`);
          seen.add(k);
        }
      }
      for (const [k, v] of Object.entries(root)) {
        if (seen.has(k) || v === null || typeof v === "object") continue;
        const s = strip(v).trim();
        if (s) parts.push(`■ ${k}\n${s}`);
      }
      const full = parts.join("\n\n") || "(본문 데이터가 없습니다)";
      const at = Math.max(0, Math.floor(Number(a.start) || 0)), end = Math.min(full.length, at + MAX_OUT - 500);
      if (!at && end >= full.length) return withImgNote(full);
      return withImgNote((at ? `[${at}자부터]\n` : "") + full.slice(at, end)) + (end < full.length ? `\n\n…(전체 ${full.length}자 중 ${end}자까지. 이어 읽으려면 start=${end})` : "");
    },
  },
  {
    name: "search_english_law",
    description: "영문 번역 법령 검색 (영문 계약서·해외 제출용).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어 (영문 또는 국문)" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      const { items, root, note, rerankNote } = await nameSearch({
        target: "elaw", query: a.query, display: a.display,
        fields: ["법령명한글", "법령명영문", "법령약칭명"], label: "영문법령", listPath: (r) => r.law,
      });
      if (!items.length) return `"${a.query}" 영문법령 검색 결과가 없습니다.`;
      const lines = items.map((x) =>
        `${strip(x["법령명한글"])} / ${strip(x["법령명영문"])}\n  MST ${x["법령일련번호"]} | 공포 ${fmtDate(x["공포일자"])} | 시행 ${fmtDate(x["시행일자"])}`
      );
      return note + rerankNote + `총 ${root.totalCnt}건 중 ${items.length}건\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "search_treaty",
    description: "대한민국이 체결한 조약 검색(조세조약·투자협정 등).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어 (예: 이중과세 미국)" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      const { items, root, note, rerankNote } = await nameSearch({
        target: "trty", query: a.query, display: a.display,
        fields: ["조약명", "조약명한글"], label: "조약", listPath: (r) => r.Trty || r.trty,
      });
      if (!items.length) return `"${a.query}" 조약 검색 결과가 없습니다.`;
      const lines = items.map((x) =>
        `${x["조약명"] || x["조약명한글"] || ""}\n  조약번호 ${x["조약번호"] || "-"} | 발효 ${fmtDate(x["발효일자"])} | 조약일련번호 ${x["조약일련번호"] || "-"}`
      );
      return note + rerankNote + `총 ${root.totalCnt}건 중 ${items.length}건\n\n` + lines.join("\n\n");
    },
  },
  {
    name: "search_law_term",
    description: "법령용어사전 검색 — 법령상 용어의 공식 정의 확인.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "용어 (예: 소규모합병)" },
        display: { type: "integer", description: "결과 수 (기본 10)" },
      },
      required: ["query"],
    },
    handler: async (a) => {
      const data = await drf("lawSearch.do", { target: "lstrm", query: a.query, display: Math.min(a.display || 5, 20) });
      const root = data.LsTrmSearch || {};
      const items = arr(root.lstrm);
      if (!items.length) return `"${a.query}" 법령용어 검색 결과가 없습니다.`;
      // 정확 일치 우선 정렬 후 상위 5건의 정의를 병렬 조회
      items.sort((x, y) => (x["법령용어명"] === a.query.trim() ? -1 : 0) - (y["법령용어명"] === a.query.trim() ? -1 : 0));
      const top = items.slice(0, 5);
      const defs = await Promise.all(top.map(async (x) => {
        try {
          const d = await drf("lawService.do", { target: "lstrm", trmSeqs: x["법령용어ID"] });
          return strip((d.LsTrmService || {})["법령용어정의"] || "").trim() || "(정의 없음)";
        } catch { return "(정의 조회 실패)"; }
      }));
      const lines = top.map((x, i) => `■ ${x["법령용어명"]}\n${defs[i]}`);
      return `총 ${root.totalCnt}건 중 상위 ${top.length}건 (정의 포함)\n\n` + lines.join("\n\n");
    },
  },
];

/**
 * 조문 본문은 '시행일법령(eflaw)' API로 받는다.
 *
 * 왜: '현행법령(law)' API는 MST별로 공포 시점에 만들어진 본문을 돌려주므로, 먼저 공포됐지만
 * 시행이 늦은 개정판이 [현행]으로 지정되면 그 사이에 공포·시행된 개정 조문이 빠진다.
 * 실측(2026-10-23): 상법 [현행] MST 273629(공포 2025-09-09·시행 2026-09-10)를 law로 조회하면
 * 2026-03-06 신설 제341조의4(자기주식 소각의무)가 "조문 없음"으로 나오지만, 같은 MST를
 * eflaw(efYd=20260910)로 조회하면 정상 반환된다. 오류가 아닌 정상 응답이라 조용히 틀린다.
 *
 * eflaw는 MST만 주면 HTML 오류를 내고 efYd(시행일자)가 함께 있어야 한다. 그런데 MST 하나에
 * 시행일이 여럿인 개정이 흔하고(예: 법인세법 MST 280349 = 시행 2026-01-01·2026-07-01),
 * law API의 기본정보 시행일자는 그중 하나만 준다. 그래서 연혁 목록에서 그 MST의 시행일들을
 * 모아 ①현행 표시가 붙은 시행일 ②없으면 오늘 이전 가장 늦은 시행일 ③모두 미래면 가장 이른
 * 시행일 순으로 efYd를 고른다. 같은 목록으로 [현행]/[연혁]/[시행예정] 라벨도 정한다
 * (statusLabel은 시행일만 봐서, 이미 대체된 과거 판도 [현행]으로 표기하던 문제가 있었다 —
 * 실측: 상법 MST 284143 시행 2026-03-06 판).
 *
 * ID 경로는 eflaw가 바로 현행을 준다. eflaw가 실패하면 law 본문으로 폴백하고 응답 머리에 표기한다.
 */
async function lawVersions(lawName) {
  if (!lawName) return [];
  try {
    const data = await drf("lawSearch.do", { target: "eflaw", query: lawName, display: 100, sort: "efdes" });
    return arr((data.LawSearch || {}).law).filter((x) => x["법령명한글"] === lawName);
  } catch (_) {
    return [];
  }
}

function pickVersion(list, mst) {
  const mine = list.filter((x) => String(x["법령일련번호"]) === String(mst));
  if (!mine.length) return null;
  const today = todayKST();
  const cur = mine.find((x) => x["현행연혁코드"] === "현행");
  if (cur) return cur;
  const past = mine.filter((x) => String(x["시행일자"]) <= today).sort((a, b) => String(b["시행일자"]).localeCompare(String(a["시행일자"])));
  if (past.length) return past[0];
  return mine.sort((a, b) => String(a["시행일자"]).localeCompare(String(b["시행일자"])))[0];
}

async function resolveLawText({ mst, lawId, jo }) {
  const joParam = jo ? { JO: jo } : {};
  if (!mst) {
    try {
      const d = await drf("lawService.do", { target: "eflaw", ID: lawId, ...joParam });
      if (d && d["법령"]) return { law: d["법령"], source: "eflaw" };
    } catch (_) { /* 폴백 */ }
    const d = await drf("lawService.do", { target: "law", ID: lawId, ...joParam });
    return { law: d["법령"] || {}, source: "law" };
  }
  const first = await drf("lawService.do", { target: "law", MST: mst, ...joParam });
  const law0 = first["법령"] || {};
  const basic0 = law0["기본정보"] || {};
  const list = await lawVersions(basic0["법령명_한글"]);
  const v = pickVersion(list, mst);
  const efYd = String((v && v["시행일자"]) || basic0["시행일자"] || "").replace(/[^0-9]/g, "");
  let label, note;
  if (v) {
    label = statusLabel(v["시행일자"], v["현행연혁코드"]);
    if (v["현행연혁코드"] === "연혁") {
      const cur = list.find((x) => x["현행연혁코드"] === "현행");
      note = cur
        ? `⚠ 이 버전은 연혁(과거) 버전입니다. 현행은 MST ${cur["법령일련번호"]}(공포 ${fmtDate(cur["공포일자"])} / 시행 ${fmtDate(cur["시행일자"])})입니다.`
        : "⚠ 이 버전은 연혁(과거) 버전입니다.";
    }
  }
  if (efYd.length === 8) {
    try {
      const d = await drf("lawService.do", { target: "eflaw", MST: mst, efYd, ...joParam });
      if (d && d["법령"]) return { law: d["법령"], source: "eflaw", label, note };
    } catch (_) { /* 폴백 */ }
  }
  return { law: law0, source: "law", label, note };
}

/**
 * 부칙 조회. 조문 API는 부칙을 조문 단위로 주지 않지만 본문 응답의 "부칙.부칙단위"에 공포 회차별로 들어 있다.
 * 경과조치(예: 상법 제21448호 부칙 제2조 — 기존 자기주식 소각 유예)는 여기에만 있으므로 2차 출처로 대신하지 않게 한다.
 * jo 표기: "부칙"(최근 3건 + 목록) / "부칙 21448"(공포번호) / "부칙 2026.3.6"·"부칙 20260306"(공포일)
 */
function parseAddendaQuery(jo) {
  if (jo === undefined || jo === null) return null;
  const s = String(jo).trim();
  if (!/^부칙/.test(s)) return null;
  const rest = s.replace(/^부칙\s*/, "").replace(/^[<(]|[>)]$/g, "").trim();
  if (!rest) return { latest: 3 };
  const digits = rest.replace(/[^0-9]/g, "");
  if (/[.\-]/.test(rest) || digits.length === 8) {
    const parts = rest.split(/[.\-\s]+/).filter(Boolean);
    const d = parts.length >= 3 ? parts[0].padStart(4, "0") + parts[1].padStart(2, "0") + parts[2].padStart(2, "0") : digits;
    return { date: d };
  }
  return { no: digits.replace(/^제|호$/g, "") };
}

function flattenText(x) {
  if (x === undefined || x === null) return [];
  if (Array.isArray(x)) return x.flatMap(flattenText);
  if (typeof x === "object") return flattenText(x.content ?? Object.values(x));
  return [strip(String(x))];
}

function renderAddenda(law, q) {
  const units = arr((law["부칙"] || {})["부칙단위"])
    .map((u) => ({ date: String(u["부칙공포일자"] || ""), no: String(u["부칙공포번호"] || ""), lines: flattenText(u["부칙내용"]) }))
    .sort((x, y) => (y.date + y.no.padStart(6, "0")).localeCompare(x.date + x.no.padStart(6, "0")));
  if (!units.length) return "(이 버전 응답에 부칙 데이터가 없습니다. get_law_history로 해당 개정의 MST를 찾아 다시 조회하세요)";
  const index = units.map((u) => `- 부칙 <제${Number(u.no) || u.no}호, ${fmtDate(u.date)}>`).join("\n");
  let pick;
  if (q.no) pick = units.filter((u) => Number(u.no) === Number(q.no));
  else if (q.date) pick = units.filter((u) => u.date === q.date);
  else pick = units.slice(0, q.latest || 3);
  if (!pick.length) return `(지정한 부칙을 찾지 못했습니다. 이 버전에 실린 부칙 목록:)\n${index}`;
  const body = pick.map((u) => u.lines.join("\n")).join("\n\n");
  const head = q.no || q.date ? "" : `[최근 부칙 ${pick.length}건 — 특정 부칙은 jo='부칙 <공포번호>'로 조회]\n\n`;
  return head + body + `\n\n[이 버전에 실린 부칙 ${units.length}건 — 최신순]\n` + index;
}

/** 조문단위 렌더링 */
function renderJo(u) {
  let out = "";
  const num = u["조문번호"];
  const branch = u["조문가지번호"];
  const title = strip(u["조문제목"] || "");
  const body = strip(u["조문내용"] || "");
  if (u["조문여부"] === "조문" && !body.trim().startsWith(`제${num}조`)) {
    out += `제${num}조${branch && branch !== "0" ? `의${branch}` : ""}${title ? `(${title})` : ""} `;
  }
  out += body;
  const hangs = arr(u["항"]);
  for (const h of hangs) {
    out += "\n" + strip(h["항내용"] || "");
    for (const ho of arr(h["호"])) {
      out += "\n  " + strip(ho["호내용"] || "");
      for (const mok of arr(ho["목"])) {
        out += "\n    " + strip(arr(mok["목내용"]).join("\n    "));
      }
    }
  }
  if (u["조문시행일자"]) out += `\n(조문 시행일: ${fmtDate(u["조문시행일자"])})`;
  return out;
}

// ---------------------------------------------------------------- MCP protocol

const SERVER_INFO = { name: "korean-law-mcp", version: "1.0.0" };

// ── MCP 프로토콜 버전 협상 ──────────────────────────────────────────────────
// 규격 근거 두 가지.
//  (1) Lifecycle "Version Negotiation": 서버는 요청받은 버전을 지원하면 같은 값으로,
//      지원하지 않으면 "자기가 지원하는" 다른 버전으로 응답해야 한다(MUST).
//      요청값을 그대로 반향하면 존재하지 않는 프로토콜도 지원한다고 답하게 된다.
//  (2) Transports "Protocol Version Header": MCP-Protocol-Version 헤더가 미지원
//      버전이면 400 Bad Request 로 응답해야 한다(MUST). 이 400은 신형(2026-07-28)
//      클라이언트가 HTTP에서 구형 서버를 판별해 폴백하는 유일한 신호이기도 하므로,
//      200 으로 통과시키면 신형 클라이언트가 이 서버를 신형으로 오인한다.
// 목록은 @modelcontextprotocol/sdk 의 SUPPORTED_PROTOCOL_VERSIONS 와 동일하게 맞춰,
// SDK 기반 서버들과 협상 결과가 갈리지 않도록 한다.
const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

function negotiateProtocolVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
    ? requested
    : LATEST_PROTOCOL_VERSION;
}

// 헤더가 없으면 통과한다(규격상 서버는 2025-03-26 으로 간주). 값이 있으면 대조한다.
function protocolVersionHeaderError(req) {
  const raw = req.headers && req.headers["mcp-protocol-version"];
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v || SUPPORTED_PROTOCOL_VERSIONS.includes(v)) return null;
  return {
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: `Bad Request: Unsupported protocol version: ${v} (supported versions: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")})`,
    },
    id: null,
  };
}

async function handleRpc(msg) {
  const { id, method, params } = msg;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${params?.name}`);
      try {
        const text = await tool.handler(params?.arguments || {});
        return reply({ content: [{ type: "text", text: String(text) }] });
      } catch (e) {
        return reply({ content: [{ type: "text", text: `오류: ${e.message}` }], isError: true });
      }
    }
    default:
      if (method && method.startsWith("notifications/")) return null; // no response
      return fail(-32601, `Method not found: ${method}`);
  }
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : null;
}

// ─── 접근 게이트 ─────────────────────────────────────────────────────────────
// 엔드포인트 주소만 알면 누구나 호출할 수 있는 상태를 막기 위해, 호출자는 URL
// 쿼리스트링으로 발급받은 게이트키를 전달한다:  https://<도메인>/api/mcp?k=<발급키>
//   MCP_GATE_KEYS : 허용 키 목록(쉼표 구분). **비어 있으면 게이트 비활성**(모두 통과).
//   MCP_GATE_MODE : "enforce"면 키가 없거나 목록에 없을 때 401 차단.
//                   그 밖(기본 "observe")이면 통과시키되 로그만 남긴다.
// 로그에는 키 전문 대신 발급 대상 식별자(plk_<대상>_… 의 <대상>)만 남긴다.
// 상세 운영 절차는 sys-mcp-gatekey 스킬 참조.
const GATE_KEYS = (process.env.MCP_GATE_KEYS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const GATE_MODE = (process.env.MCP_GATE_MODE || "observe").trim().toLowerCase();

function gateKeyLabel(k) {
  if (!k) return "(none)";
  const m = String(k).match(/^plk_([A-Za-z0-9]+)_/);
  return m ? m[1] : `${String(k).slice(0, 8)}…`;
}

/** 통과하면 true. 차단하면 401 응답을 보내고 false를 돌려준다. */
function gateCheck(req, res) {
  let k = (req.query && req.query.k) || null;
  if (!k) {
    try {
      k = new URL(req.url, "http://localhost").searchParams.get("k");
    } catch (e) {
      k = null;
    }
  }
  const allowed = GATE_KEYS.length === 0 || (!!k && GATE_KEYS.includes(k));
  console.log(
    `[gate] mode=${GATE_MODE} method=${req.method} caller=${gateKeyLabel(k)} allowed=${allowed}`
  );
  if (!allowed && GATE_MODE === "enforce") {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32001,
          message:
            "접근 권한이 없습니다. 이 서버는 발급받은 게이트키가 포함된 주소(…/api/mcp?k=<발급키>)로만 호출할 수 있습니다.",
        },
      })
    );
    return false;
  }
  return true;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization, Mcp-Session-Id");
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  if (!gateCheck(req, res)) return;

  const pvError = protocolVersionHeaderError(req);
  if (pvError) {
    res.statusCode = 400;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify(pvError));
  }

  if (req.method === "GET") {
    // 규격상 GET 은 SSE 스트림(text/event-stream) 아니면 405 여야 한다. MCP
    // 클라이언트(Accept 에 text/event-stream 을 싣는다)에는 405 로 답하고,
    // 브라우저·헬스체크 용도의 평범한 GET 에는 기존 상태 JSON 을 그대로 준다.
    const accept = String((req.headers && req.headers.accept) || "");
    if (accept.includes("text/event-stream")) {
      res.statusCode = 405;
      res.setHeader("Allow", "POST, GET, OPTIONS");
      return res.end();
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ ok: true, server: SERVER_INFO.name, version: SERVER_INFO.version, tools: TOOLS.length }));
  }
  if (req.method !== "POST") { res.statusCode = 405; return res.end("Method Not Allowed"); }

  let msg;
  try { msg = await readBody(req); }
  catch { res.statusCode = 400; return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })); }

  try {
    const isBatch = Array.isArray(msg);
    const msgs = isBatch ? msg : [msg];
    const replies = [];
    for (const m of msgs) {
      const r = await handleRpc(m);
      if (r) replies.push(r);
    }
    if (!replies.length) { res.statusCode = 202; return res.end(); }
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify(isBatch ? replies : replies[0]));
  } catch (e) {
    res.statusCode = 500;
    return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: e.message } }));
  }
}
