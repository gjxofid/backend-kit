import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError, errors } from "../validation/errors";
import { EXTENSIONS, MAGIC_BYTES_NEEDED, sniffType, type KnownType } from "./magic";
import type { StorageDriver } from "./types";

/**
 * 업로드 흐름 (파일이 우리 서버를 거치지 않아 서버리스 요청 크기 제한·비용 문제가 없다):
 *   1. 프론트 → POST /api/uploads        prepare(): 형식·크기 검사, 저장 위치(key) 결정, 임시 업로드 주소 발급
 *   2. 프론트 → PUT  (임시 주소)          파일을 저장소에 직접 올림
 *   3. 프론트 → POST /api/uploads/confirm confirm(): 실제 크기·형식(매직 넘버) 재확인, 통과한 key만 DB에 저장
 *
 * 2단계의 임시 주소는 크기를 강제하지 못하므로(PUT 방식 한계) 3단계에서 다시 확인하고, 어긋나면 지운다.
 */
export interface UploaderOptions {
  driver: StorageDriver;
  /** 허용 형식. 기본: jpeg, png, webp */
  allowedTypes?: readonly KnownType[];
  /** 최대 크기(바이트). 기본 5MB */
  maxBytes?: number;
  /** 저장 경로 앞부분. 예: "products", "avatars" */
  prefix: string;
  /** 임시 업로드 주소 유효 시간(초). 기본 300 */
  expiresInSec?: number;
}

export const prepareUploadInput = z.object({
  contentType: z.string().min(1).max(100),
  size: z.number().int().positive(),
});

const KEY_RE = /^[a-z0-9-]+(\/[A-Za-z0-9_-]+)+\.[a-z0-9]+$/;

export function createUploader(options: UploaderOptions) {
  const allowed = new Set<string>(options.allowedTypes ?? ["image/jpeg", "image/png", "image/webp"]);
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const expiresInSec = options.expiresInSec ?? 300;
  if (!/^[a-z0-9-]+$/.test(options.prefix)) throw new Error("upload: prefix는 소문자·숫자·하이픈만");

  // 대소문자를 바꾸거나 문자를 치환하면 서로 다른 사용자가 같은 폴더를 갖게 될 수 있다.
  // 안전한 문자만 있으면 그대로, 아니면 해시로 바꾼다(충돌 없음).
  const ownerSegment = (ownerId: string) =>
    /^[A-Za-z0-9_-]{1,64}$/.test(ownerId) ? ownerId : `h${createHash("sha256").update(ownerId).digest("hex").slice(0, 32)}`;
  const ownerPrefix = (ownerId: string) => `${options.prefix}/${ownerSegment(ownerId)}/`;
  const mb = (n: number) => `${Math.round((n / 1024 / 1024) * 10) / 10}MB`;

  function assertOwnKey(key: string, ownerId: string) {
    // 다른 사람 경로나 ../ 같은 경로 조작을 막는다.
    if (!KEY_RE.test(key) || !key.startsWith(ownerPrefix(ownerId))) throw errors.forbidden("이 파일에 접근할 수 없습니다.");
  }

  return {
    maxBytes,
    allowedTypes: [...allowed],

    async prepare(input: { contentType: string; size: number; ownerId: string }) {
      if (!allowed.has(input.contentType)) {
        throw new AppError("UNSUPPORTED_MEDIA_TYPE", `지원하지 않는 파일 형식입니다. 가능: ${[...allowed].map((t) => EXTENSIONS[t as KnownType]).join(", ")}`);
      }
      if (input.size > maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", `파일이 너무 큽니다. 최대 ${mb(maxBytes)}`);
      // 파일 이름은 사용자가 정한 것을 쓰지 않는다 (경로 조작·덮어쓰기·개인정보 노출 방지)
      const now = new Date();
      const key = `${ownerPrefix(input.ownerId)}${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}/${crypto.randomUUID()}.${EXTENSIONS[input.contentType as KnownType]}`;
      const signed = await options.driver.presignPut(key, { contentType: input.contentType, expiresInSec });
      return {
        key,
        uploadUrl: signed.url,
        headers: signed.headers,
        expiresAt: new Date(now.getTime() + expiresInSec * 1000).toISOString(),
      };
    },

    async confirm(key: string, ownerId: string) {
      assertOwnKey(key, ownerId);
      const info = await options.driver.head(key);
      if (!info) throw errors.notFound("업로드된 파일이 없습니다. 다시 올려 주세요.");

      const reject = async (message: string, code: "PAYLOAD_TOO_LARGE" | "VALIDATION_FAILED" = "VALIDATION_FAILED") => {
        await options.driver.delete(key).catch(() => {});
        return new AppError(code, message, code === "VALIDATION_FAILED" ? { fields: { file: [message] } } : {});
      };
      if (info.size > maxBytes) throw await reject(`파일이 너무 큽니다. 최대 ${mb(maxBytes)}`, "PAYLOAD_TOO_LARGE");
      const actual = sniffType(await options.driver.readStart(key, MAGIC_BYTES_NEEDED));
      const expectedExt = key.slice(key.lastIndexOf(".") + 1);
      if (!actual || !allowed.has(actual) || EXTENSIONS[actual] !== expectedExt) {
        throw await reject("파일 내용이 이미지 형식이 아닙니다.");
      }
      return { key, url: options.driver.publicUrl(key), size: info.size, contentType: actual };
    },

    async remove(key: string, ownerId: string) {
      assertOwnKey(key, ownerId);
      await options.driver.delete(key);
    },

    publicUrl: (key: string) => options.driver.publicUrl(key),
  };
}

export type Uploader = ReturnType<typeof createUploader>;
