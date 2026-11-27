// PLM Web Workbench의 공통 문서 구조와 전역 스타일을 제공한다.
import Script from "next/script";
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AX PLM Workbench",
  description: "PLM 제품과 Revision 업무를 위한 개발용 Web Workbench",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko">
      <body>{children}<Script src="http://localhost:3010/ax-common.js" strategy="afterInteractive" /></body>
    </html>
  );
}
