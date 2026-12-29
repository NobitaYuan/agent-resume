import { defaultLocale, locales, Locale } from "./config";
import { isDesktopApp } from "@/lib/desktop";

const localeSet = new Set(locales);
const desktopLocaleKey = "agent-resume-locale";

export function isSupportedLocale(value: string): value is Locale {
  return localeSet.has(value as Locale);
}

export function getLocaleFromPathname(pathname: string): Locale | null {
  const firstSegment = pathname.split("/").filter(Boolean)[0];
  if (!firstSegment) {
    return null;
  }
  return isSupportedLocale(firstSegment) ? firstSegment : null;
}

export function getPreferredLocale(pathname = ""): Locale {
  const localeFromPath = getLocaleFromPathname(pathname);
  if (localeFromPath) {
    return localeFromPath;
  }

  // Electron 的自定义协议不依赖浏览器 Cookie 持久化。
  if (isDesktopApp()) {
    try {
      const locale = window.localStorage.getItem(desktopLocaleKey);
      return locale && isSupportedLocale(locale) ? locale : defaultLocale;
    } catch {
      return defaultLocale;
    }
  }

  if (typeof document !== "undefined") {
    const cookieLocale = document.cookie
      .split("; ")
      .find((row) => row.startsWith("NEXT_LOCALE="))
      ?.split("=")[1];

    if (cookieLocale && isSupportedLocale(cookieLocale)) {
      return cookieLocale;
    }
  }

  return defaultLocale;
}

export function savePreferredLocale(locale: Locale) {
  if (isDesktopApp()) {
    try {
      window.localStorage.setItem(desktopLocaleKey, locale);
    } catch {
      // 存储不可用时仍允许本次切换。
    }
  } else if (typeof document !== "undefined") {
    document.cookie = `NEXT_LOCALE=${locale}; path=/; max-age=31536000; SameSite=Lax`;
  }
}

export function replacePathLocale(pathname: string, locale: Locale): string {
  const segments = pathname.split("/").filter(Boolean);

  if (segments.length > 0 && isSupportedLocale(segments[0])) {
    segments[0] = locale;
    return `/${segments.join("/")}`;
  }

  return `/${locale}`;
}
