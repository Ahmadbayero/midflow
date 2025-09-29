
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeProviders } from "@/components/ThemeProviders";
import { AuthProvider } from "@/context/AuthProvider";
import "./globals.css";
// Import the Konva fix to ensure it runs before any Konva components
import "@/components/KonvaFix";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "AI Media Editor",
  description: "Edit images and videos with AI assistance",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full">
      <body
        className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased min-h-full bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 transition-colors duration-300`}
      >
        <AuthProvider>
          <ThemeProviders 
            attribute="class" 
            defaultTheme="light" 
            enableSystem={false} 
          >
            {children}
          </ThemeProviders>
        </AuthProvider>
      </body>
    </html>
  );
}
