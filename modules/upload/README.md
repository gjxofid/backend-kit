# upload

이미지(·PDF) 업로드. 파일은 브라우저가 저장소에 **직접** 올리고, 서버는 주소 발급과 확인만 한다.
(Vercel 함수는 요청 본문 크기 제한이 있어 파일을 서버로 받으면 큰 이미지가 실패한다)

## 흐름
1. `POST /api/uploads` → `uploader.prepare()`: 형식·크기 검사, 저장 위치 결정(사용자 파일 이름은 쓰지 않음), 5분짜리 업로드 주소
2. 브라우저 → 저장소에 `PUT`
3. `POST /api/uploads/confirm` → `uploader.confirm()`: 실제 크기·**파일 앞부분 바이트(매직 넘버)**로 형식 재확인, 어긋나면 삭제
4. 돌려받은 `key`를 상품·프로필 저장 API에 함께 보낸다

## 드라이버
| 드라이버 | 용도 |
| --- | --- |
| `s3Driver` | 배포용. Cloudflare R2(무료 사용량 넉넉, 전송료 없음), AWS S3, Supabase Storage(S3 호환) |
| `localDriver` | 개발용. `public/` 밖 폴더(예: `.uploads`)에 저장하고 `serve()` 라우트로 내보냄. Vercel에서는 시작할 때 에러 |

프론트: `uploadFile(file, { onProgress })` (`client.ts`)

## 주의
- 저장소 버킷에 CORS 설정 필요: 내 사이트 주소에서 `PUT` + `content-type` 헤더 허용.
- SVG는 기본 허용 목록에 없다(스크립트를 담을 수 있음).
- 로컬 저장소를 `public/`에 두면 안 된다: Next.js 프로덕션 서버는 빌드 때 있던 public 파일만 내보낸다(실제로 겪은 문제).
- 확인(confirm)을 안 거친 파일은 버려진다. R2·S3 수명 주기 규칙으로 오래된 미확인 파일을 지우거나, DB에 연결되지 않은 key를 주기적으로 정리한다.
- S3 서명은 `aws4fetch`가 만든다. moto(가짜 S3)로 흐름을 검증했지만, 가짜 서버는 서명을 엄격히 검사하지 않는다. 실제 R2·S3 연결은 첫 배포 때 한 번 확인 필요(확신도: 중간).
