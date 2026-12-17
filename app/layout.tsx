import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Financial Document RAG Assistant",
  description:
    "Evidence-grounded Q&A assistant across Adani Green Energy, ReNew, and Waaree financial reports with page-level citations.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        {children}
      </body>
    </html>
  );
}
