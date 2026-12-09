import { z } from "zod";
import { listQuerySchema } from "../list-query/schema";

// 프론트 폼과 서버가 같이 쓰는 입력 규칙 (서버 전용 코드 없음)
export const postInput = z.object({
  title: z.string().trim().min(1, "제목을 입력하세요").max(100, "제목은 100자까지입니다"),
  body: z.string().trim().min(1, "내용을 입력하세요").max(10_000, "내용은 10,000자까지입니다"),
});
export const postPatch = postInput.partial();
export const commentInput = z.object({
  body: z.string().trim().min(1, "댓글을 입력하세요").max(1000, "댓글은 1,000자까지입니다"),
  parentId: z.uuid().optional(),
});
export const postListQuery = listQuerySchema({
  sortable: ["createdAt", "likeCount", "commentCount"],
  defaultSort: "-createdAt",
  filters: { authorId: z.string().max(100).optional() },
});

