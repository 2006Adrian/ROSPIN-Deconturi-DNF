import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import '@/components/shared/motion.css';

export const metadata: Metadata = {
  title: 'ROSPIN Platform — Deconturi',
  description: 'ROSPIN Platform Module 3: Expense Reimbursements (Demo)',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ro">
      <body>{children}</body>
    </html>
  );
}
