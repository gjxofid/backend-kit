import { AwsClient } from "aws4fetch";
import type { StorageDriver } from "./types";

/**
 * S3 호환 저장소 (Cloudflare R2, AWS S3, Supabase Storage S3, MinIO).
 *
 * 환경변수 예 (Cloudflare R2):
 *   S3_ENDPOINT=https://<계정ID>.r2.cloudflarestorage.com
 *   S3_REGION=auto
 *   S3_BUCKET=my-bucket
 *   S3_ACCESS_KEY_ID=... / S3_SECRET_ACCESS_KEY=...
 *   S3_PUBLIC_BASE_URL=https://pub-xxxx.r2.dev   (버킷 공개 주소 또는 연결한 도메인)
 *
 * 버킷 CORS 설정 필요: 내 사이트 주소에서 PUT, 헤더 content-type 허용.
 */
export interface S3DriverOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  fetch?: typeof fetch;
}

export function s3Driver(options: S3DriverOptions): StorageDriver {
  const client = new AwsClient({
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    region: options.region,
    service: "s3",
  });
  const f = options.fetch ?? fetch;
  const base = options.endpoint.replace(/\/+$/, "");
  // 경로 방식(endpoint/bucket/key): R2·MinIO·Supabase에서 모두 동작
  const objectUrl = (key: string) => `${base}/${options.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const send = async (req: Request) => f(await client.sign(req));

  return {
    async presignPut(key, { contentType, expiresInSec }) {
      const url = new URL(objectUrl(key));
      url.searchParams.set("X-Amz-Expires", String(expiresInSec));
      const signed = await client.sign(new Request(url, { method: "PUT", headers: { "content-type": contentType } }), {
        aws: { signQuery: true, allHeaders: true },
      });
      // content-type까지 서명에 포함 → 브라우저가 다른 형식으로 올리면 저장소가 거부한다
      return { url: signed.url, headers: { "content-type": contentType } };
    },
    async head(key) {
      const res = await send(new Request(objectUrl(key), { method: "HEAD" }));
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`S3 HEAD 실패 (${res.status})`);
      return { size: Number(res.headers.get("content-length") ?? 0), contentType: res.headers.get("content-type") };
    },
    async readStart(key, bytes) {
      const res = await send(new Request(objectUrl(key), { headers: { range: `bytes=0-${bytes - 1}` } }));
      if (!res.ok) throw new Error(`S3 GET 실패 (${res.status})`);
      return new Uint8Array(await res.arrayBuffer()).slice(0, bytes);
    },
    async delete(key) {
      const res = await send(new Request(objectUrl(key), { method: "DELETE" }));
      if (!res.ok && res.status !== 404) throw new Error(`S3 DELETE 실패 (${res.status})`);
    },
    publicUrl(key) {
      return `${options.publicBaseUrl.replace(/\/+$/, "")}/${key}`;
    },
  };
}
