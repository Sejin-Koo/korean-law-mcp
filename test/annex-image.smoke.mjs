// 행정규칙 별표 찾기·본문 그림 주소 스모크테스트(2026-12-22). 실행: node test/annex-image.smoke.mjs
process.env.LAW_OC = "x"; process.env.MCP_GATE_MODE = "observe";
const { default: handler } = await import("../api/mcp.js");
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "  OK  " : "  NG  ") + m); };
const RULE = "(계약예규) 협상에 의한 계약체결기준";
let broken = false;
globalThis.fetch = async (u) => {
  const q = new URL(u).searchParams, t = q.get("target"), s = q.get("search"), qq = q.get("query"); let body = {};
  if (u.includes("lawSearch")) {
    if (t === "law") return new Response(JSON.stringify({ LawSearch: { totalCnt: "1", law: { 법령명한글: "갑법 시행령", 법령약칭명: "갑약칭 시행령" } } }));
    if (broken && t === "admbyl") return new Response("<html>error</html>");
    const adm = { 별표일련번호: "1", 관련행정규칙일련번호: "2100000272436", 별표명: "제안서의 평가항목 및 배점한도", 관련행정규칙명: RULE, 별표번호: "000000", 별표종류: "별표", 소관부처명: "재정경제부", 발령일자: "20260102", 별표서식파일링크: "/LSW/flDownload.do?flSeq=160777021" };
    const law = [3, 2, 1].map((n) => ({ 별표일련번호: "L" + n, 관련법령일련번호: "9", 별표명: "과징금 부과기준 " + n, 관련법령명: "갑법 시행령", 별표번호: `000${n}00`, 별표종류: "별표", 별표서식파일링크: "/f" + n }));
    if (t === "admbyl") body = { admRulBylSearch: { totalCnt: s === "2" && RULE.includes(qq) ? "1" : "0", ...(s === "2" && RULE.includes(qq) ? { admbyl: adm } : {}) } };
    else body = { licBylSearch: { totalCnt: "3", ...(s === "2" && qq === "갑법 시행령" ? { licbyl: law } : { totalCnt: "0" }) } };
  } else if (t === "admrul") body = { AdmRulService: { 행정규칙기본정보: { 행정규칙명: RULE }, 조문내용: ["제1조(목적) 목적", "제7조(평가) 별표에 따라 평가한다."], 별표: { 별표단위: { 별표번호: "0000", 별표구분: "별표", 별표제목: "제안서의 평가항목", 별표내용: [["주1) 입찰가격이 100분의 80 미만이면"]], 별표서식파일링크: "/LSW/flDownload.do?flSeq=160777021" } } } };
  else if (t === "ftc") body = { FtcService: { 사건명: "담합 건", 이유: "다음 <표 71> 기재와 같다. <b>굵게</b> <개정 2026. 1. 1.><img src='/LSW/flDownload.do?flSeq=77' alt='x'><img src='table_image_79(1).png'><br>산식 <img id=\"13278239\"></img> 끝" + "가".repeat(70000) } };
  return new Response(JSON.stringify(body));
};
async function call(name, args) {
  const req = { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) };
  req.method = "POST"; req.url = "/api/mcp"; req.headers = { "content-type": "application/json" };
  let out = ""; const res = { setHeader() {}, writeHead() { return this; }, status() { return this; }, write(x) { out += x; }, end(x) { out += x || ""; }, json(x) { out = JSON.stringify(x); } };
  await handler(req, res); const j = JSON.parse(out.replace(/^event:.*\n/, "").replace(/^data: /, "")); return j.result.content[0].text;
}
let r = await call("search_annex", { query: "협상에 의한 계약체결기준" });
ok(/행정규칙일련번호 2100000272436/.test(r) && /flSeq=160777021/.test(r), "예규 이름으로 별표를 찾음");
r = await call("search_annex", { query: "갑법 시행령" }); ok(r.indexOf("기준 1") < r.indexOf("기준 2") && r.indexOf("기준 2") < r.indexOf("기준 3"), "법령 이름으로 찾고 번호순");
r = await call("search_annex", { query: "갑법 시행령 별표 2" }); ok(/기준 2/.test(r) && !/기준 1|기준 3/.test(r), "규정 이름 + 별표 번호");
r = await call("search_annex", { query: "갑약칭 시행령 별표 3" }); ok(/정식 이름 "갑법 시행령"/.test(r) && /기준 3/.test(r) && !/기준 1/.test(r), "약칭 + 별표 번호");
r = await call("search_annex", { query: "없는말" }); ok(/결과가 없습니다/.test(r) && !/실패/.test(r), "0건 안내");
broken = true; r = await call("search_annex", { query: "없는말" }); ok(/\[주의\] 일부 검색이 실패/.test(r), "일부 실패는 0건으로 단정하지 않음"); broken = false;
r = await call("get_admin_rule", { id: "2100000272436", jo: "별표" }); ok(/100분의 80 미만/.test(r) && /flSeq=160777021/.test(r), "jo='별표' 본문·파일");
r = await call("get_admin_rule", { id: "2100000272436", jo: "별표 1" }); ok(/100분의 80 미만/.test(r), "번호 없는 하나뿐인 별표를 '별표 1'로");
r = await call("get_admin_rule", { id: "2100000272436", find: "100분의 80" }); ok(/별표/.test(r) && /1곳/.test(r), "낱말 찾기가 별표까지");
r = await call("get_admin_rule", { id: "2100000272436", jo: "7" }); ok(/이 규정의 별표·서식 1건/.test(r), "별표를 가리키는 조문에 별표 안내");
r = await call("get_admin_rule", { id: "2100000272436", jo: "1" }); ok(!/별표·서식 1건/.test(r), "별표와 무관한 조문은 그대로");
r = await call("get_committee_decision", { source: "ftc", id: "1" });
ok(r.includes("[그림: https://www.law.go.kr/LSW/flDownload.do?flSeq=77]") && r.includes("flSeq=13278239]") && /★ \[그림: 주소\]/.test(r) && /start=59500/.test(r), "의결서 그림 주소·이어 읽기 안내");
ok(r.includes("다음 <표 71> 기재와") && r.includes("<개정 2026. 1. 1.>") && !r.includes("<b>") && r.includes("[그림: 주소 없음]") && !r.includes("table_image"), "꺾쇠 글자는 남기고 태그만 지움, 내부 이름은 주소로 내지 않음");
r = await call("get_committee_decision", { source: "ftc", id: "1", start: 59500 }); ok(/^\[59500자부터\]/.test(r) && !/이어 읽으려면/.test(r), "이어 읽기 끝");
console.log(`통과 ${pass}, 실패 ${fail}`); process.exit(fail ? 1 : 0);
