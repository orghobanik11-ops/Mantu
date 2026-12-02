import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'Mantu — Your Personal AI OS', description: 'A personal AI workspace built around your workflow.' };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }
