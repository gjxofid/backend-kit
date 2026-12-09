# community

게시판: 게시글, 댓글(답글 1단계), 좋아요.

## 기능
| 함수 | 규칙 |
| --- | --- |
| `createPost` / `updatePost` / `deletePost` | 수정·삭제는 작성자 또는 `canModerate` (rbac의 `policy.can` 결과를 넘김). 삭제는 소프트 삭제 |
| `getPost(id, viewerId)` | 작성자 이름, `likedByMe` 포함 |
| `listPosts(query)` | list-query 규칙(검색·작성자 필터·최신/좋아요/댓글순·커서). 본문 대신 120자 미리보기 |
| `addComment` / `deleteComment` | 답글의 답글 불가, 다른 글의 댓글에 답글 불가. 답글 달린 댓글을 지우면 "삭제된 댓글입니다."로 자리만 남김 |
| `listComments(postId)` | 트리 구조 |
| `toggleLike(postId, userId)` | 누르기/취소. `{ liked, likeCount }` |

입력 규칙(`inputs.ts`: 제목 100자, 본문 10,000자, 댓글 1,000자)은 프론트 폼에도 그대로 쓴다.

## 설계 이유
- 좋아요·댓글 수를 컬럼에 저장(목록 정렬이 빠름). 수가 어긋나지 않게 게시글 행을 잠그고(`FOR UPDATE`) 갱신한다.
  실제 Postgres에서 연결 10개로 좋아요 50번·댓글 30개를 동시에 보내 검증했고, 잠금을 빼면 수가 틀어지는 것도 확인했다.
- 본문은 일반 텍스트로만 저장·출력한다(HTML 허용 시 XSS 위험). 마크다운이 필요하면 출력할 때 안전한 렌더러로.
- 신고·차단 기능은 없다. 공개 서비스로 운영하려면 추가가 필요하다.
