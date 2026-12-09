import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineRoute } from "../validation";
import { uploadFile } from "./client";
import { createUploader, localDriver, prepareUploadInput, s3Driver, sniffType, type LocalDriver } from "./index";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 1, 2, 3]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const WEBP = new TextEncoder().encode("RIFF\x00\x00\x00\x00WEBPVP8 ");
const HTML = new TextEncoder().encode("<html><script>alert(1)</script></html>");

describe("sniffType", () => {
  it("매직 넘버로 형식을 판별한다", () => {
    expect(sniffType(PNG)).toBe("image/png");
    expect(sniffType(JPG)).toBe("image/jpeg");
    expect(sniffType(WEBP)).toBe("image/webp");
    expect(sniffType(new TextEncoder().encode("GIF89a......"))).toBe("image/gif");
    expect(sniffType(new TextEncoder().encode("\0\0\0\x1cftypavif"))).toBe("image/avif");
    expect(sniffType(HTML)).toBeNull();
    expect(sniffType(new Uint8Array())).toBeNull();
  });
});

describe("uploader + localDriver", () => {
  let dir: string;
  let clock = Date.UTC(2026, 11, 9);
  let driver: LocalDriver;
  let up: ReturnType<typeof createUploader>;
  const BASE = "http://localhost:3000";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-up-"));
    driver = localDriver({ dir, publicPath: "/uploads", uploadPath: `${BASE}/api/uploads/local`, secret: "s".repeat(40), maxBytes: 1024, now: () => clock });
    up = createUploader({ driver, prefix: "products", maxBytes: 1024 });
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const put = (url: string, body: Uint8Array<ArrayBuffer>, ct: string) => driver.verifyAndWrite(new Request(url, { method: "PUT", headers: { "content-type": ct }, body }));

  it("정상 흐름: 준비 → PUT → 확인", async () => {
    const p = await up.prepare({ contentType: "image/png", size: PNG.length, ownerId: "UserA1" });
    expect(p.key).toMatch(/^products\/UserA1\/\d{6}\/[0-9a-f-]{36}\.png$/);
    expect((await put(p.uploadUrl, PNG, "image/png")).status).toBe(200);
    const done = await up.confirm(p.key, "UserA1");
    expect(done).toMatchObject({ key: p.key, url: `/uploads/${p.key}`, size: PNG.length, contentType: "image/png" });
  });

  it("serve: 확인된 형식으로만 내보내고, 형식 기록이 없거나 경로가 이상하면 404", async () => {
    const p = await up.prepare({ contentType: "image/png", size: PNG.length, ownerId: "viewer" });
    await put(p.uploadUrl, PNG, "image/png");
    const res = await driver.serve(p.key);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect((await driver.serve("products/../../etc/passwd.png")).status).toBe(404);
    expect((await driver.serve("products/viewer/nope.png")).status).toBe(404);
  });

  it("형식·크기는 준비 단계에서 거부", async () => {
    await expect(up.prepare({ contentType: "image/svg+xml", size: 10, ownerId: "a" })).rejects.toMatchObject({ status: 415 });
    await expect(up.prepare({ contentType: "text/html", size: 10, ownerId: "a" })).rejects.toMatchObject({ status: 415 });
    await expect(up.prepare({ contentType: "image/png", size: 2048, ownerId: "a" })).rejects.toMatchObject({ status: 413 });
  });

  it("png라고 하고 HTML을 올리면 확인 단계에서 거부하고 파일을 지운다", async () => {
    const p = await up.prepare({ contentType: "image/png", size: HTML.length, ownerId: "evil" });
    await put(p.uploadUrl, HTML, "image/png");
    await expect(up.confirm(p.key, "evil")).rejects.toMatchObject({ status: 422 });
    expect(await driver.head(p.key)).toBeNull();
  });

  it("jpg로 준비하고 png를 올려도 거부 (확장자와 내용 불일치)", async () => {
    const p = await up.prepare({ contentType: "image/jpeg", size: PNG.length, ownerId: "u" });
    await put(p.uploadUrl, PNG, "image/jpeg");
    await expect(up.confirm(p.key, "u")).rejects.toMatchObject({ status: 422 });
  });

  it("다른 사람 파일·경로 조작은 403", async () => {
    const p = await up.prepare({ contentType: "image/png", size: PNG.length, ownerId: "owner" });
    await put(p.uploadUrl, PNG, "image/png");
    await expect(up.confirm(p.key, "other")).rejects.toMatchObject({ status: 403 });
    await expect(up.remove(p.key, "other")).rejects.toMatchObject({ status: 403 });
    await expect(up.confirm("products/owner/../../etc/passwd.png", "owner")).rejects.toMatchObject({ status: 403 });
    expect(await driver.head(p.key)).not.toBeNull();
  });

  it("대소문자만 다른 사용자 ID는 다른 폴더 (충돌 없음)", async () => {
    const a = await up.prepare({ contentType: "image/png", size: 10, ownerId: "AbC" });
    const b = await up.prepare({ contentType: "image/png", size: 10, ownerId: "abc" });
    expect(a.key.split("/")[1]).not.toBe(b.key.split("/")[1]);
    const weird = await up.prepare({ contentType: "image/png", size: 10, ownerId: "a@b.com/../x" });
    expect(weird.key.split("/")[1]).toMatch(/^h[0-9a-f]{32}$/);
  });

  it("서명 위조·만료·형식 바꿔치기·크기 초과는 PUT 단계에서 거부", async () => {
    const p = await up.prepare({ contentType: "image/png", size: PNG.length, ownerId: "u2" });
    expect((await put(p.uploadUrl.replace(/sig=[^&]+/, "sig=AAAA"), PNG, "image/png")).status).toBe(403);
    expect((await put(p.uploadUrl.replace(/key=[^&]+/, "key=products%2Fu2%2Fother.png"), PNG, "image/png")).status).toBe(403);
    expect((await put(p.uploadUrl, PNG, "text/html")).status).toBe(403);
    expect((await put(p.uploadUrl, new Uint8Array(2000), "image/png")).status).toBe(413);
    clock += 301_000;
    expect((await put(p.uploadUrl, PNG, "image/png")).status).toBe(403);
    clock -= 301_000;
  });

  it("프론트 uploadFile → API 라우트까지 한 번에", async () => {
    const me = "frontUser";
    const prepareRoute = defineRoute({ body: prepareUploadInput }, ({ body }) => up.prepare({ ...body, ownerId: me }));
    const confirmRoute = defineRoute({ body: z.object({ key: z.string().max(300) }) }, ({ body }) => up.confirm(body.key, me));
    const fakeFetch = (async (input: string, init: RequestInit) => {
      const url = new URL(input, BASE);
      const req = new Request(url, init);
      if (url.pathname === "/api/uploads") return prepareRoute(req);
      if (url.pathname === "/api/uploads/confirm") return confirmRoute(req);
      if (url.pathname === "/api/uploads/local") return driver.verifyAndWrite(req);
      return new Response("", { status: 404 });
    }) as typeof fetch;

    const progress: number[] = [];
    const file = new File([JPG], "내 사진.jpg", { type: "image/jpeg" });
    const result = await uploadFile(file, { fetch: fakeFetch, onProgress: (r) => progress.push(r) });
    expect(result.contentType).toBe("image/jpeg");
    expect(result.key).not.toContain("내 사진"); // 사용자 파일 이름은 쓰지 않음
    expect(progress.at(-1)).toBe(1);

    const bad = new File([HTML], "x.png", { type: "image/png" });
    await expect(uploadFile(bad, { fetch: fakeFetch })).rejects.toThrow("이미지 형식이 아닙니다");
    const files = await readdir(join(dir, "products", me), { recursive: true });
    expect(files.filter((f) => f.endsWith(".png"))).toHaveLength(0);
  });
});

// ── S3 호환 저장소: moto(가짜 S3 서버)가 설치돼 있으면 실제 HTTP로 검증 ──
const hasMoto = spawnSync("which", ["moto_server"]).status === 0;
describe.skipIf(!hasMoto)("s3Driver (moto S3 서버)", () => {
  let proc: ChildProcess;
  const endpoint = "http://127.0.0.1:5055";
  const creds = { accessKeyId: "test", secretAccessKey: "test", region: "us-east-1" };
  let driver: ReturnType<typeof s3Driver>;

  beforeAll(async () => {
    proc = spawn("moto_server", ["-p", "5055"], { stdio: "ignore" });
    for (let i = 0; i < 50; i++) {
      try {
        await fetch(endpoint);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    driver = s3Driver({ endpoint, bucket: "kit-test", publicBaseUrl: "https://cdn.example.com", ...creds });
    const { AwsClient } = await import("aws4fetch");
    const aws = new AwsClient({ ...creds, service: "s3" });
    const res = await fetch(await aws.sign(`${endpoint}/kit-test`, { method: "PUT" }));
    expect(res.ok).toBe(true);
  }, 30_000);
  afterAll(() => proc?.kill());

  it("presigned PUT → HEAD → 앞부분 읽기 → 삭제", async () => {
    const up = createUploader({ driver, prefix: "avatars" });
    const p = await up.prepare({ contentType: "image/webp", size: WEBP.length, ownerId: "u1" });
    const url = new URL(p.uploadUrl);
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");

    const res = await fetch(p.uploadUrl, { method: "PUT", headers: p.headers, body: WEBP });
    expect(res.status).toBe(200);
    const done = await up.confirm(p.key, "u1");
    expect(done).toMatchObject({ size: WEBP.length, contentType: "image/webp", url: `https://cdn.example.com/${p.key}` });

    await up.remove(p.key, "u1");
    expect(await driver.head(p.key)).toBeNull();
  });

  it("가짜 이미지는 S3에서도 확인 단계에서 지운다", async () => {
    const up = createUploader({ driver, prefix: "avatars" });
    const p = await up.prepare({ contentType: "image/png", size: HTML.length, ownerId: "u1" });
    await fetch(p.uploadUrl, { method: "PUT", headers: p.headers, body: HTML });
    await expect(up.confirm(p.key, "u1")).rejects.toMatchObject({ status: 422 });
    expect(await driver.head(p.key)).toBeNull();
  });
});
