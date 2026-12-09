import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { AppError, errors } from "../validation/errors";
import type { StorageDriver } from "./types";

/**
 * 로컬 개발용 저장소: S3 계정 없이 업로드 흐름 전체를 시험할 수 있다.
 * public/uploads 에 저장하고, 서명된 주소로만 올릴 수 있다.
 *
 * Vercel 같은 서버리스에서는 파일 시스템이 읽기 전용·일회성이라 쓸 수 없다 → 배포 환경에서는 s3Driver.
 *
 *   // app/api/uploads/local/route.ts  (개발에서만)
 *   export const PUT = (req: Request) => localUploadHandler(driver)(req);
 */
export interface LocalDriverOptions {
  /** 저장 폴더 (예: path.join(process.cwd(), "public/uploads")) */
  dir: string;
  /** 브라우저에서 보이는 경로 (예: "/uploads") */
  publicPath: string;
  /** PUT을 받을 API 경로 (예: "/api/uploads/local") */
  uploadPath: string;
  secret: string;
  /** 업로드 라우트가 받을 최대 크기 */
  maxBytes: number;
  now?: () => number;
}

export type LocalDriver = StorageDriver & { verifyAndWrite(req: Request): Promise<Response> };

export function localDriver(options: LocalDriverOptions): LocalDriver {
  if (process.env.VERCEL) throw new Error("localDriver는 Vercel에서 쓸 수 없습니다. s3Driver를 쓰세요.");
  if (options.secret.length < 32) throw new Error("localDriver: secret은 32자 이상");
  const now = options.now ?? Date.now;
  const root = resolve(options.dir);

  const sign = (key: string, ct: string, exp: number) =>
    createHmac("sha256", options.secret).update(`${key}\n${ct}\n${exp}`).digest("base64url");

  const pathOf = (key: string) => {
    const p = resolve(root, key);
    if (!p.startsWith(root + sep)) throw errors.forbidden("잘못된 경로입니다.");
    return p;
  };

  return {
    async presignPut(key, { contentType, expiresInSec }) {
      const exp = Math.floor(now() / 1000) + expiresInSec;
      const q = new URLSearchParams({ key, ct: contentType, exp: String(exp), sig: sign(key, contentType, exp) });
      return { url: `${options.uploadPath}?${q}`, headers: { "content-type": contentType } };
    },
    async head(key) {
      try {
        const s = await stat(pathOf(key));
        let contentType: string | null = null;
        try {
          contentType = (await readFile(pathOf(key) + ".type", "utf8")) || null;
        } catch {}
        return { size: s.size, contentType };
      } catch {
        return null;
      }
    },
    async readStart(key, bytes) {
      const fh = await open(pathOf(key), "r");
      try {
        const buf = new Uint8Array(bytes);
        const { bytesRead } = await fh.read(buf, 0, bytes, 0);
        return buf.slice(0, bytesRead);
      } finally {
        await fh.close();
      }
    },
    async delete(key) {
      await rm(pathOf(key), { force: true });
      await rm(pathOf(key) + ".type", { force: true });
    },
    publicUrl(key) {
      return `${options.publicPath.replace(/\/+$/, "")}/${key}`;
    },

    /** 서명된 PUT 요청을 확인하고 파일을 쓴다. */
    async verifyAndWrite(req) {
      try {
        const url = new URL(req.url);
        const key = url.searchParams.get("key") ?? "";
        const ct = url.searchParams.get("ct") ?? "";
        const exp = Number(url.searchParams.get("exp"));
        const sig = Buffer.from(url.searchParams.get("sig") ?? "");
        const expected = Buffer.from(sign(key, ct, exp));
        if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) throw errors.forbidden("서명이 올바르지 않습니다.");
        if (!Number.isFinite(exp) || exp < Math.floor(now() / 1000)) throw errors.forbidden("업로드 주소가 만료되었습니다.");
        if (req.headers.get("content-type") !== ct) throw errors.forbidden("Content-Type이 서명과 다릅니다.");

        // 크기 제한을 넘으면 중간에 끊는다 (S3도 실제로는 confirm에서 재확인)
        const reader = req.body?.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > options.maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", "파일이 너무 큽니다.");
          chunks.push(value);
        }
        const file = pathOf(key);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, Buffer.concat(chunks));
        await writeFile(file + ".type", ct);
        return new Response(null, { status: 200 });
      } catch (err) {
        if (err instanceof AppError) return err.toResponse();
        throw err;
      }
    },
  };
}
