/**
 * 파일 앞부분 바이트(매직 넘버)로 실제 형식을 확인한다.
 * 브라우저가 보낸 Content-Type이나 확장자는 사용자가 마음대로 바꿀 수 있으므로 믿지 않는다.
 * (예: HTML 파일을 image/png라고 올려 다른 사용자 브라우저에서 스크립트를 실행시키는 공격)
 */
export const IMAGE_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
} as const;

export const DOCUMENT_TYPES = { "application/pdf": "pdf" } as const;

export type KnownType = keyof typeof IMAGE_TYPES | keyof typeof DOCUMENT_TYPES;
export const EXTENSIONS: Record<KnownType, string> = { ...IMAGE_TYPES, ...DOCUMENT_TYPES };

const ascii = (b: Uint8Array, start: number, text: string) =>
  text.split("").every((c, i) => b[start + i] === c.charCodeAt(0));

export const MAGIC_BYTES_NEEDED = 16;

export function sniffType(b: Uint8Array): KnownType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "image/png";
  if (b.length >= 12 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "image/webp";
  if (b.length >= 6 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) return "image/gif";
  if (b.length >= 12 && ascii(b, 4, "ftyp") && (ascii(b, 8, "avif") || ascii(b, 8, "avis"))) return "image/avif";
  if (b.length >= 5 && ascii(b, 0, "%PDF-")) return "application/pdf";
  return null;
}
