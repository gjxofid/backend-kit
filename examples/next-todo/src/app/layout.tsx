import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "backend-kit 예제: 할 일", description: "backend-kit 모듈 연결 예제" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
