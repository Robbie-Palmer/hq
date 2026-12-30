import type { ReactNode } from "react";
import "./globals.css";
import { Toaster } from "@hq/ui/sonner";
import { ThemeProvider } from "@hq/ui/theme-provider";

export default function FinanceLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <body>
        <ThemeProvider>
          {children}
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
