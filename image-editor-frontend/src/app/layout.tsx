
import type { Metadata } from "next";
import Script from "next/script";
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

const siteUrl = "https://midflow.ai";
const siteTitle = "MidFlow | AI Workflow Marketplace for Image & Video";
const siteDescription = "Discover, run, and publish AI image and video workflows. MidFlow is the marketplace where creators build workflows and earn every time someone runs them.";
const structuredData = [
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "MidFlow",
    url: siteUrl,
    email: "founder@midflow.ai",
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "MidFlow",
    url: siteUrl,
    description: siteDescription,
  },
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "MidFlow",
    applicationCategory: "MultimediaApplication",
    operatingSystem: "Web",
    url: siteUrl,
    description: siteDescription,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  },
];

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: siteTitle,
    template: "%s | MidFlow",
  },
  description: siteDescription,
  applicationName: "MidFlow",
  keywords: [
    "AI workflow marketplace",
    "AI image workflows",
    "AI video workflows",
    "creator workflows",
    "AI content pipeline",
    "AI lip sync",
    "image and video creation",
    "AI creator economy",
    "workflow publishing",
  ],
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  openGraph: {
    type: "website",
    url: siteUrl,
    siteName: "MidFlow",
    title: siteTitle,
    description: siteDescription,
    images: [
      {
        url: "/showcase/Prompt_chaining.png",
        alt: "MidFlow AI workflow builder",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: siteTitle,
    description: siteDescription,
    images: ["/showcase/Prompt_chaining.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full">
      <body
        className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased min-h-full transition-colors duration-300`}
        style={{
          backgroundColor: 'var(--editor-bg-primary)',
          color: 'var(--editor-text-primary)',
        }}
      >
        <Script
          id="jsonld"
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(structuredData),
          }}
        />
        <Script async src="/js/pa-c9bJq0HpoVyqWYk_nlSiv.js" strategy="afterInteractive" />
        <Script
          id="plausible-init"
          dangerouslySetInnerHTML={{
            __html:
              "window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init()",
          }}
          strategy="afterInteractive"
        />
        <Script
          async
          src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-8514506714113601"
          crossOrigin="anonymous"
          strategy="afterInteractive"
        />
        <Script
          async
          src="https://www.googletagmanager.com/gtag/js?id=G-PYC02Y7CP7"
          strategy="afterInteractive"
        />
        <Script
          id="gtm-config"
          dangerouslySetInnerHTML={{
            __html: `
              window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              gtag('js', new Date());
              gtag('config', 'G-PYC02Y7CP7');
            `,
          }}
          strategy="afterInteractive"
        />
        <AuthProvider>
          <ThemeProviders 
            attribute="class" 
            defaultTheme="dark"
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
