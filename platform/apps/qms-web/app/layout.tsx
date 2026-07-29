// QMS Web Workbench의 공통 문서 구조와 전역 스타일을 제공한다.
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AX QMS Workbench",
  description: "검사기준 승인과 품질 현황을 위한 개발용 Web Workbench",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ko"><body>{children}</body></html>;
}
