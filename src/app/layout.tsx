import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'ROSPIN Platform — Deconturi',
  description: 'ROSPIN Platform Module 3: Expense Reimbursements (Demo)',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ro">
      <body>{children}</body>
    </html>
  );
}
