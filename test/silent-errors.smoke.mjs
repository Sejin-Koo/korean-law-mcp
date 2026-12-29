// 오류 없이 틀리게 답하던 것(2026-12-27 점검) 재발 방지. 실행: node test/silent-errors.smoke.mjs
process.env.LAW_OC = "x";
const { default: handler } = await import("../api/mcp.js");
let pass = 0, fail = 0; const ok = (c, m, r) => { c ? pass++ : fail++; console.log((c ? "  OK  " : "  NG  ") + m + (c ? "" : "\n" + String(r).slice(0, 700))); };
const day = (n) => new Date(Date.now() + 9 * 3600e3 + n * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
// 갑법(LID 001): 판 150개 — MST 1000(현행) … 옛 판 MST 1149는 두 번째 쪽에 있다
const V = Array.from({ length: 150 }, (_, i) => ({ 법령ID: "001", 법령명한글: "갑 거래에 관한 법률", 법령약칭명: "갑법", 법령일련번호: String(1000 + i), 시행일자: day(-10 - i * 30), 공포일자: day(-40 - i * 30), 현행연혁코드: i ? "연혁" : "현행", 공포번호: String(500 - i) }));
let lidBroken = false;
const jo = (n, b, t) => ({ 조문번호: String(n), 조문가지번호: b ? String(b) : undefined, 조문여부: "조문", 조문제목: t, 조문내용: `제${n}조${b ? "의" + b : ""}(${t}) 내용${n}-${b || 0}` });
const filler = "내용을 정한다. ".repeat(60);
const RULE = `제1장 총칙제1-1조(목적) ${filler}제2-1조(범위) 이 조는 제7-5조(인용)에 따라 정한다. ${filler}<개정 2020. 1. 1.>제5-17조(감사) 「다른 법」 제9조(남의 조)에 따른다. ${filler}제5-18조(발행가액) 할인율을 정한다. 1. 첫째 ${filler}제7-5조(인용) 끝.`;
const GUIDE = "Ⅰ. 목적 이 지침은 정한다.1. 뜻 하도급법 제3조(서면의 발급)를 본다. " + filler.trim() + "2. 범위 " + filler + filler;
const RULES = [{ 행정규칙명: "을규정", 행정규칙일련번호: "2100000000002", 행정규칙종류: "고시", 발령일자: day(-5), 시행일자: day(5), 현행연혁구분: "현행" }, { 행정규칙명: "을규정", 행정규칙일련번호: "2100000000001", 행정규칙종류: "고시", 발령일자: day(-100), 시행일자: day(-100), 현행연혁구분: "연혁" }, { 행정규칙명: "을규정", 행정규칙일련번호: "2100000000000", 행정규칙종류: "고시", 발령일자: day(-400), 시행일자: day(-400), 현행연혁구분: "연혁" }];
// 병규정: 옛 판 193개가 뒤섞인 순서로 두 쪽에 나뉘고 지금 시행 중인 판은 둘째 쪽에 있다. '현행'으로 온 판은 아직 시행 전(2026-12-29 보험업감독업무시행세칙과 같은 모양)
const BY = Array.from({ length: 193 }, (_, i) => ({ 행정규칙명: "병규정", 행정규칙일련번호: String(2200000001000 + i), 행정규칙종류: "세칙", 발령일자: day(-100 - i * 40), 시행일자: day(-90 - i * 40), 현행연혁구분: "연혁" }));
const BY_NEXT = { 행정규칙명: "병규정", 행정규칙일련번호: "2200000009999", 행정규칙종류: "세칙", 발령일자: day(-12), 시행일자: day(3), 현행연혁구분: "현행" };
const BY_SHUF = [...BY.slice(1, 101), BY[0], ...BY.slice(101)];
const LONG = "가나다라마바사아자차".repeat(15000) + "끝글";
let page2Broken = false;
globalThis.fetch = async (u) => {
  const q = new URL(u).searchParams, t = q.get("target"), g = (k) => q.get(k); let b = {};
  if (u.includes("lawSearch")) {
    if (t === "eflaw") { if (lidBroken) return new Response("<html>"); const all = g("LID") === "001" || g("query") === V[0].법령명한글 ? V : []; const n = Number(g("display")), p = Number(g("page") || 1); b = { LawSearch: { totalCnt: String(all.length), law: all.slice((p - 1) * n, p * n) } }; }
    else if (t === "law") { const names = ["나상법", "다상법", "라상법", "마상법", "상법", "상법 시행령", "바상법"]; b = { LawSearch: g("query") === "상법" ? { totalCnt: "7", law: names.map((x, i) => ({ 법령명한글: x, 법령일련번호: String(i), 시행일자: day(-9), 현행연혁코드: "현행" })) } : { totalCnt: "1", law: V[0] } }; }
    else if (t === "admrul" && g("query") === "병규정") { const n = Number(g("page") || 1); if (page2Broken && n > 1) return new Response("<html>"); b = { AdmRulSearch: g("nw") === "2" ? { totalCnt: "193", admrul: BY_SHUF.slice((n - 1) * 100, n * 100) } : { totalCnt: "1", admrul: BY_NEXT } }; }
    else if (t === "admrul") b = { AdmRulSearch: { totalCnt: "3", admrul: g("nw") === "2" ? RULES : [RULES[0]] } };
    else if (t === "expc" && g("query") === "제목하나") { const A = { 안건명: "제목은 걸렸지만 다른 안건", 법령해석례일련번호: "8", 회신일자: "20260101" }, B = { 안건명: "본문에 있는 안건", 법령해석례일련번호: "9", 회신일자: "20250101" }; b = { Expc: g("search") === "2" ? { totalCnt: "2", expc: [A, B] } : { totalCnt: "1", expc: A } }; }
    else if (t === "expc") b = { Expc: g("search") === "2" && g("query") === "본문낱말" ? { totalCnt: "1", expc: { 안건명: "어떤 안건", 법령해석례일련번호: "7", 회신일자: "20240709" } } : { totalCnt: "0" } };
  } else if (t === "law" || t === "eflaw") {
    const v = V.find((x) => x.법령일련번호 === g("MST")) || (g("ID") === "001" ? V[0] : null);
    if (!v) b = { Law: "일치하는 법령이 없습니다." };
    else { const J = g("JO"); const us = [jo(2, 0, "정의"), jo(360, 2, "교환"), jo(360, 3, "이전")].filter((x) => !J || J === String(x.조문번호).padStart(4, "0") + String(x.조문가지번호 || 0).padStart(2, "0")); b = { 법령: { 기본정보: { 법령명_한글: v.법령명한글, 법령ID: "001", 시행일자: v.시행일자, 공포일자: v.공포일자 }, 조문: { 조문단위: us }, 부칙: { 부칙단위: [{ 부칙공포일자: "20260306", 부칙공포번호: "21448", 부칙내용: "부칙본문갑" }, { 부칙공포일자: "20250101", 부칙공포번호: "20000", 부칙내용: "부칙본문을" }] } } }; }
  } else if (t === "admrul" && g("ID") === "2200000009999") b = { AdmRulService: { 행정규칙기본정보: BY_NEXT, 조문내용: [RULE], 별표: { 별표단위: [{ 별표번호: "0015", 별표구분: "별표", 별표제목: "표준약관", 별표내용: LONG }] } } };
  else if (t === "admrul") { const r = RULES.find((x) => x.행정규칙일련번호 === g("ID")); b = r ? { AdmRulService: { 행정규칙기본정보: r, 조문내용: [r === RULES[2] ? GUIDE : RULE] } } : { Law: "일치하는 행정규칙이 없습니다." }; }
  else if (t === "prec") b = { Law: "일치하는 판례가 없습니다.  판례명을 확인하여 주십시오." };
  else if (t === "expc") b = g("ID") === "7" ? { ExpcService: { 안건명: "어떤 안건", 질의요지: "질의", 회답: "회답", 해석일자: "20240709" } } : { Law: "없음" };
  return new Response(JSON.stringify(b));
};
const log = console.log; 
async function call(name, args) {
  const req = { method: "POST", url: "/api/mcp", headers: {}, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) };
  let out = ""; console.log = () => {}; await handler(req, { setHeader() {}, end(x) { out += x || ""; } }); console.log = log;
  return JSON.parse(out).result.content[0].text;
}
let r = await call("get_law_text", { mst: "1149", jo: "2" });
ok(/법률 \[연혁\]/.test(r) && /현행은 MST 1000/.test(r) && !/\[현행\]/.test(r), "100건 밖의 옛 판도 [연혁]", r);
r = await call("get_law_text", { mst: "1000", jo: "2" }); ok(/\[현행\]/.test(r), "현행 판은 [현행]", r);
lidBroken = true; r = await call("get_law_text", { mst: "1149", jo: "2" }); ok(/현행 여부 미확인/.test(r) && !/\[현행\]\n/.test(r), "판 목록을 못 받으면 현행이라고 하지 않음", r); lidBroken = false;
r = await call("get_law_text", { mst: "1000", jo: "제360조의2, 제360조의3" }); ok(/내용360-2/.test(r) && /내용360-3/.test(r), "여러 조문", r);
r = await call("get_law_text", { mst: "1000", jo: "제360조의2 및 제999조" }); ok(/내용360-2/.test(r) && /제999조: \(이 시행일/.test(r), "여러 조문 중 없는 조문 표시", r);
r = await call("get_law_text", { mst: "1000", jo: "제2조, 제360조의3, 부칙" }); ok(/내용2-0/.test(r) && /내용360-3/.test(r) && /부칙본문갑/.test(r), "조문과 부칙을 함께", r);
r = await call("get_law_text", { mst: "1000", jo: "부칙 21448, 제2조" }); ok(/내용2-0/.test(r) && /부칙본문갑/.test(r) && !/부칙본문을/.test(r), "부칙이 앞이어도 뒤 조문을 빼지 않음", r);
r = await call("get_law_text", { mst: "1000", jo: "별표 2, 제2조" }); ok(/내용2-0/.test(r) && /별표/.test(r), "별표가 앞이어도 뒤 조문을 빼지 않음", r);
r = await call("get_law_text", { mst: "1000", jo: "부칙 <제21448호, 2026.03.06>" }); ok(/부칙본문갑/.test(r) && !/부칙본문을/.test(r), "부칙 목록 표기를 그대로 적어도 그 부칙", r);
r = await call("get_law_text", { mst: "1000", jo: "제2장" }); ok(/조문 번호가 아닙니다/.test(r) && !/내용2/.test(r), "장 번호로 조문을 주지 않음", r);
r = await call("get_law_text", { mst: "1000", jo: "제2조제1항" }); ok(/내용2-0/.test(r), "조·항을 함께 적으면 그 조문", r);
r = await call("get_law_text", { mst: "1000", jo: "제2조~제5조" }); ok(/범위/.test(r), "범위는 나눠 적으라고 안내", r);
r = await call("get_law_text", { mst: "9", jo: "1" }); ok(/찾지 못했습니다/.test(r) && !/현행/.test(r.replace("[현행] MST", "")), "없는 MST", r);
for (const q of ["갑거래에관한법률", "갑법"]) { r = await call("get_law_history", { query: q, display: 5 }); ok(/정식 이름 "갑 거래에 관한 법률"/.test(r) && /5개 판/.test(r), `연혁 이름 '${q}'`, r); }
const p1 = await call("search_law", { query: "상법", display: 3 }), p2 = await call("search_law", { query: "상법", display: 3, page: 2 }), p3 = await call("search_law", { query: "상법", display: 3, page: 3 });
const ids = [p1, p2, p3].flatMap((x) => [...x.matchAll(/일련번호\): (\d+)/g)].map((m) => m[1])); ok(ids.length === 7 && new Set(ids).size === 7 && ids[0] === "4", "법령 검색 쪽 넘김에 겹침·누락 없음", ids);
r = await call("search_admin_rule", { query: "을규정" }); ok(/시행 전\(/.test(r) && !/\| 현행\n/.test(r) && /지금 시행 중인 판: 행정규칙일련번호 2100000000001/.test(r), "시행 전 고시와 지금 시행 중인 판", r);
r = await call("search_admin_rule", { query: "을규정", history: true }); ok(/0002 .*시행 전/.test(r) && /0001 .*현행\(지금 시행 중\)/.test(r) && /0000 .*연혁/.test(r), "연혁 목록의 현행 표시", r);
r = await call("get_admin_rule", { id: "2100000000002", jo: "제5-18조" }); ok(/제5-18조\(발행가액\)/.test(r) && !/제7-5조\(인용\) 끝/.test(r) && !/제5-17조\(감사\)/.test(r) && /아직 시행되지 않은 판/.test(r) && /2100000000001/.test(r), "장-조 번호 고시의 조문·시행 전 경고", r);
r = await call("get_admin_rule", { id: "2100000000001", jo: "5-17" }); ok(/제9조\(남의 조\)에 따른다/.test(r) && !/아직 시행되지/.test(r), "다른 법 인용에서 조문이 끊기지 않음", r);
r = await call("get_admin_rule", { id: "2100000000000", jo: "2" }); ok(/2\. 범위/.test(r), "조문 번호 없는 지침은 전처럼 항목으로", r);
r = await call("search_admin_rule", { query: "병규정" }); ok(/지금 시행 중인 판: 행정규칙일련번호 2200000001000 /.test(r), "둘째 쪽에 있는 판도 지금 시행 중인 판으로", r);
r = await call("search_admin_rule", { query: "병규정", history: true, display: 300 }); ok(/총 194건 중 194건/.test(r) && /9999 .*시행 전/.test(r) && /0001000 .*현행\(지금 시행 중\)/.test(r) && (r.match(/지금 시행 중/g) || []).length === 1, "연혁 목록을 끝 쪽까지", r);
page2Broken = true; r = await call("search_admin_rule", { query: "병규정" }); ok(!/지금 시행 중인 판: 행정규칙/.test(r) && /history=true로 찾으세요/.test(r), "판 목록을 다 못 받으면 단정하지 않음", r);
r = await call("search_admin_rule", { query: "병규정", history: true }); ok(/⚠ 목록 93건을 받지 못했습니다/.test(r) && !/지금 시행 중\)/.test(r), "못 받은 건수를 알림", r); page2Broken = false;
{ let at = 0, whole = "", n = 0; do { r = await call("get_admin_rule", { id: "2200000009999", jo: "별표 15", ...(at ? { start: at } : {}) }); const m = r.match(/start=(\d+)\)$/); whole += r.replace(/^\[\d+자부터\]\n/, "").replace(/\n\n…\(전체[^)]*\)$/, ""); at = m ? Number(m[1]) : 0; n++; } while (at && n < 9);
  ok(n === 3 && whole.includes(LONG), "긴 별표를 start로 빠짐없이 이어 읽음", n + " " + whole.length); }
r = await call("get_admin_rule", { id: "9999999999999" }); ok(/찾지 못했습니다/.test(r), "없는 행정규칙 번호", r);
r = await call("get_precedent", { id: "1" }); ok(/^\[본문 없음\]/.test(r) && /국세법령정보시스템/.test(r) && !/판시사항\n\(없음\)/.test(r), "본문 없는 판례", r);
r = await call("search_interpretation", { query: "본문낱말" }); ok(/본문 검색으로 찾은/.test(r) && /어떤 안건/.test(r), "해석례 본문까지 검색", r);
r = await call("search_interpretation", { query: "제목하나" }); ok(/제목 1건 \+ 본문 검색 총 2건 중 2건/.test(r) && /\n제목은 걸렸지만[\s\S]*\[본문\] 본문에 있는 안건/.test(r) && r.match(/일련번호\(본문조회용\)/g).length === 2, "제목에 한 건만 걸려도 본문 결과를 붙임", r);
r = await call("search_interpretation", { query: "제목하나", search: 1 }); ok(!/본문에 있는 안건/.test(r), "search=1이면 제목만", r);
r = await call("search_interpretation", { query: "없는말" }); ok(/제목·본문 검색 0건/.test(r), "해석례 0건 안내", r);
r = await call("get_interpretation", { id: "7" }); ok(/회신 2024\.07\.09/.test(r), "해석례 회신일", r);
r = await call("get_interpretation", { id: "8" }); ok(/^\[본문 없음\]/.test(r), "없는 해석례", r);
console.log(`통과 ${pass}, 실패 ${fail}`); process.exit(fail ? 1 : 0);
