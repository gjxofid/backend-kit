/** 저장소 드라이버. S3 호환(R2·S3·Supabase Storage)과 로컬 개발용이 있다. */
export interface StorageDriver {
  /** 브라우저가 파일을 직접 올릴 수 있는 임시 주소(PUT) */
  presignPut(key: string, options: { contentType: string; expiresInSec: number }): Promise<{ url: string; headers: Record<string, string> }>;
  /** 올라간 파일 정보. 없으면 null */
  head(key: string): Promise<{ size: number; contentType: string | null } | null>;
  /** 앞부분 바이트 (파일 형식 확인용) */
  readStart(key: string, bytes: number): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
  /** 화면에 보여줄 주소 */
  publicUrl(key: string): string;
}
