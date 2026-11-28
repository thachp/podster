import { cookies } from "next/headers";
import { savedTheme, THEME_COOKIE } from "@/lib/theme";
import "./globals.css";

export const metadata = { title: "Podster" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Rendered on the server, never set by a script, so a dark page paints dark from its first frame.
  const theme = savedTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="en" data-theme={theme}>
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
