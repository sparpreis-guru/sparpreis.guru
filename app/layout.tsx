import type { Metadata } from 'next'
import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import './globals.css'

export const metadata: Metadata = {
  title: 'sparpreis.guru',
  description: 'Mit dem sparpreis.guru die günstigsten Sparpreise der Deutschen Bahn über einen Zeitraum auf einen Blick finden.',
  generator: 'v0.dev',
    icons: {
        icon: '/favicon-32x32.png', // /public path
    },
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" className={`${GeistSans.className} ${GeistSans.variable} ${GeistMono.variable}`}>
      <body>{children}</body>
    </html>
  )
}
