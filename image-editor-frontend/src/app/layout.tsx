
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeProviders } from "@/components/ThemeProviders";
import { AuthProvider } from "@/context/AuthProvider";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "MidFlow — Build AI Media Workflows",
  description: "Create image and video editing pipelines with AI. Combine models, automate steps, and bring your ideas to life.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full">
      <head>
        <script async src="http://187.124.171.31:63718/js/pa-c9bJq0HpoVyqWYk_nlSiv.js"></script>
        <script
          dangerouslySetInnerHTML={{
            __html:
              "window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init()",
          }}
        />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased min-h-full transition-colors duration-300`}
        style={{
          backgroundColor: 'var(--editor-bg-primary)',
          color: 'var(--editor-text-primary)',
        }}
      >
        <AuthProvider>
          <ThemeProviders 
            attribute="class" 
            defaultTheme="brand"
            themes={['brand', 'light', 'dark']}
            enableSystem={false} 
          >
            {children}
          </ThemeProviders>
        </AuthProvider>
      </body>
    </html>
  );
}
