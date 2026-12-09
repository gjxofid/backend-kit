/**
 * 프론트에서 파일 올리기: 준비 → 저장소에 직접 PUT → 확인.
 *
 *   const { url, key } = await uploadFile(file, { onProgress: (p) => setProgress(p) });
 *   // key를 상품·프로필 저장 API에 함께 보낸다
 */
export interface UploadedFile {
  key: string;
  url: string;
  size: number;
  contentType: string;
}

export interface UploadOptions {
  prepareUrl?: string;
  confirmUrl?: string;
  /** 0~1 진행률 (XMLHttpRequest가 있는 브라우저에서만) */
  onProgress?: (ratio: number) => void;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error?.message ?? `업로드 실패 (${res.status})`);
  return body as T;
}

function putWithProgress(url: string, file: Blob, headers: Record<string, string>, onProgress: (r: number) => void, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`업로드 실패 (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("네트워크 오류로 업로드하지 못했습니다."));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.onabort = () => reject(new DOMException("취소됨", "AbortError"));
    xhr.send(file);
  });
}

export async function uploadFile(file: File | Blob, options: UploadOptions = {}): Promise<UploadedFile> {
  const f = options.fetch ?? fetch;
  const prepared = await json<{ key: string; uploadUrl: string; headers: Record<string, string> }>(
    await f(options.prepareUrl ?? "/api/uploads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: file.type, size: file.size }),
      signal: options.signal,
    }),
  );

  if (options.onProgress && typeof XMLHttpRequest !== "undefined") {
    await putWithProgress(prepared.uploadUrl, file, prepared.headers, options.onProgress, options.signal);
  } else {
    const put = await f(prepared.uploadUrl, { method: "PUT", headers: prepared.headers, body: file, signal: options.signal });
    if (!put.ok) throw new Error(`업로드 실패 (${put.status})`);
  }
  options.onProgress?.(1);

  return json<UploadedFile>(
    await f(options.confirmUrl ?? "/api/uploads/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: prepared.key }),
      signal: options.signal,
    }),
  );
}
