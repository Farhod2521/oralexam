import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LangInit } from "@/components/LangSwitcher";
import { ToastProvider } from "@/components/ui";
import { LANG_COOKIE, normalizeLang } from "@/i18n";
import { AuthProvider } from "@/lib/auth";
import "./globals.css";

async function currentLang() {
  return normalizeLang((await cookies()).get(LANG_COOKIE)?.value);
}

export async function generateMetadata(): Promise<Metadata> {
  return (await currentLang()) === "ru"
    ? {
        title: "OnlineExam — устный экзамен",
        description: "Онлайн устный экзамен: видеособеседование, запись и контроль взгляда",
      }
    : {
        title: "OnlineExam — og'zaki imtihon",
        description: "Jonli og'zaki imtihon: video-suhbat, yozib olish va qarash nazorati",
      };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const lang = await currentLang();
  return (
    <html lang={lang}>
      <body>
        <LangInit lang={lang}>
          <AuthProvider>
            <ToastProvider>{children}</ToastProvider>
          </AuthProvider>
        </LangInit>
      </body>
    </html>
  );
}
