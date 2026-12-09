// 실행 중인 예제 앱(npm start)에 실제 HTTP 요청을 보내 전체 흐름을 확인한다.
const BASE = process.env.BASE ?? "http://localhost:3300";
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "✔" : "✘"} ${name}${ok ? "" : `  ${detail}`}`);
  if (!ok) failures++;
};

async function req(path, { method = "GET", json, cookie, origin = BASE } = {}) {
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: {
      origin,
      ...(json !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  const setCookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { res, body, cookie: setCookie };
}

const stamp = Date.now();
const a = await req("/api/auth/sign-up/email", { method: "POST", json: { email: `a${stamp}@t.com`, password: "password-123", name: "에이" } });
check("가입 A", a.res.status === 200, a.res.status);
const b = await req("/api/auth/sign-up/email", { method: "POST", json: { email: `b${stamp}@t.com`, password: "password-123", name: "비" } });
check("가입 B", b.res.status === 200);

check("비로그인 목록 401", (await req("/api/todos")).res.status === 401);

const bad = await req("/api/todos", { method: "POST", json: { title: "   " }, cookie: a.cookie });
check("빈 제목 422 + 필드 에러", bad.res.status === 422 && bad.body.error.fields.title?.[0] === "할 일을 입력하세요", JSON.stringify(bad.body));

for (let i = 1; i <= 12; i++) await req("/api/todos", { method: "POST", json: { title: `할 일 ${i}` }, cookie: a.cookie });
let cursor = null, seen = [];
do {
  const page = await req(`/api/todos?limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { cookie: a.cookie });
  seen.push(...page.body.items);
  cursor = page.body.nextCursor;
} while (cursor);
check("커서로 12개 전부, 최신순", seen.length === 12 && seen[0].title === "할 일 12" && new Set(seen.map((t) => t.id)).size === 12, seen.map((t) => t.title).join(","));

const search = await req(`/api/todos?q=${encodeURIComponent("일 1")}`, { cookie: a.cookie });
check("검색 (일 1 → 1,10,11,12)", search.body.items.length === 4, search.body.items?.length);

const target = seen[0];
const patch = await req(`/api/todos/${target.id}`, { method: "PATCH", json: { done: true }, cookie: a.cookie });
check("A가 자기 것 수정", patch.body.done === true);
const doneList = await req(`/api/todos?done=true`, { cookie: a.cookie });
check("완료 필터", doneList.body.items.length === 1);

check("B는 A의 목록이 안 보임", (await req("/api/todos", { cookie: b.cookie })).body.items.length === 0);
check("B가 A 것 수정 → 404", (await req(`/api/todos/${target.id}`, { method: "PATCH", json: { done: false }, cookie: b.cookie })).res.status === 404);
check("B가 A 것 삭제 → 404", (await req(`/api/todos/${target.id}`, { method: "DELETE", cookie: b.cookie })).res.status === 404);
check("A가 삭제 → 204", (await req(`/api/todos/${target.id}`, { method: "DELETE", cookie: a.cookie })).res.status === 204);
check("잘못된 ID → 422", (await req(`/api/todos/abc`, { method: "DELETE", cookie: a.cookie })).res.status === 422);
check("잘못된 정렬 → 422", (await req(`/api/todos?sort=password`, { cookie: a.cookie })).res.status === 422);

const csrf = await req("/api/auth/sign-out", { method: "POST", json: {}, cookie: a.cookie, origin: "https://evil.example" });
check("다른 Origin에서 로그아웃 요청 → 403", csrf.res.status === 403, csrf.res.status);

const p1 = await req("/api/packages/zod");
const p2 = await req("/api/packages/zod");
check("외부 API 프록시: 두 번째 요청은 캐시(HIT), 같은 시점 데이터", p2.res.headers.get("x-cache") === "HIT" && p1.body.fetchedAt === p2.body.fetchedAt, `${p1.res.status} ${p1.res.headers.get("x-cache")} ${p2.res.headers.get("x-cache")} ${JSON.stringify(p1.body).slice(0, 200)}`);
check("프록시 응답 형식 + CDN 캐시 헤더", typeof p1.body.data?.version === "string" && p1.res.headers.get("cache-control")?.includes("s-maxage=60"));
check("프록시 요청 제한 헤더", p2.res.headers.get("ratelimit-limit") === "30");
check("없는 패키지 → 502 (내부 정보 숨김)", await req("/api/packages/this-package-does-not-exist-kit-xyz").then((r) => r.res.status === 502 && !JSON.stringify(r.body).includes("registry")));
check("잘못된 패키지 이름 → 422", (await req("/api/packages/..%2F..%2Fetc")).res.status === 422);

const home = await req("/", { cookie: a.cookie });
check("서버 컴포넌트에서 세션 인식", typeof home.body === "string" && home.body.includes("<strong>에이<!-- -->님</strong>"));

const out = await req("/api/auth/sign-out", { method: "POST", json: {}, cookie: a.cookie });
check("로그아웃 후 401", out.res.status === 200 && (await req("/api/todos", { cookie: a.cookie })).res.status === 401);

console.log(failures ? `\n실패 ${failures}개` : "\n전부 통과");
process.exit(failures ? 1 : 0);
