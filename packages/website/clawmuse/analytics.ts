import type { Language } from "./i18n/locales";

export const GA_MEASUREMENT_ID = "G-DLXRL4ECV5";

export const BOT_USER_AGENT_PATTERN =
  /bot|crawler|spider|slurp|bingpreview|headlesschrome|phantomjs|puppeteer|playwright|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|statuscake|checkly|datadog|semrush|ahrefs|mj12bot|dotbot|bytespider|gptbot|claudebot|facebookexternalhit|twitterbot|slackbot|discordbot|telegrambot|whatsapp|curl\/|wget\/|python-requests|go-http-client|httpclient|scrapy|axios\//i;

const INSTALLER_FILE_PATTERN = /\.(dmg|exe|msi|apk|deb|rpm|appimage|tar\.gz|zip|pkg)$/i;

export interface AnalyticsEnvironment {
  hostname: string;
  protocol: string;
  userAgent: string;
  webdriver?: boolean;
  doNotTrack?: string | null;
  globalPrivacyControl?: boolean;
  visibilityState?: string;
}

export function isLikelyAutomatedTraffic(
  env: Pick<AnalyticsEnvironment, "userAgent" | "webdriver">,
): boolean {
  if (env.webdriver === true) return true;
  if (!env.userAgent) return true;
  return BOT_USER_AGENT_PATTERN.test(env.userAgent);
}

export function shouldEnableAnalytics(env: AnalyticsEnvironment): boolean {
  const host = env.hostname.replace(/^www\./, "").toLowerCase();
  if (host !== "clawmuse.com" || env.protocol !== "https:") return false;
  if (env.doNotTrack === "1" || env.globalPrivacyControl === true) return false;
  if (env.visibilityState === "prerender") return false;
  if (isLikelyAutomatedTraffic(env)) return false;
  return true;
}

interface AnalyticsWindow extends Window {
  gtag?: (...args: unknown[]) => void;
  __clawmuseGaActive?: boolean;
}

function activeGtag(): ((...args: unknown[]) => void) | null {
  if (typeof window === "undefined") return null;
  const win = window as AnalyticsWindow;
  if (win.__clawmuseGaActive !== true || typeof win.gtag !== "function") return null;
  return win.gtag;
}

export function trackVirtualPageView(input: {
  path: string;
  title: string;
  language: Language;
  location?: string;
}): void {
  const gtag = activeGtag();
  if (!gtag) return;
  gtag("event", "page_view", {
    page_location: input.location ?? window.location.href,
    page_path: input.path,
    page_title: input.title,
    content_language: input.language,
  });
}

export interface ClassifiedLinkEvent {
  eventName: "file_download" | "app_store_click" | "open_workspace" | "github_click";
  params: Record<string, string>;
}

export function classifyOutboundOrDownloadLink(input: {
  href: string;
  hasDownloadAttribute: boolean;
  language: Language;
}): ClassifiedLinkEvent | null {
  let url: URL;
  try {
    url = new URL(input.href, "https://clawmuse.com");
  } catch {
    return null;
  }

  const pathname = url.pathname;
  if (
    input.hasDownloadAttribute ||
    pathname.includes("/updates/installers/") ||
    INSTALLER_FILE_PATTERN.test(pathname)
  ) {
    const trimmedPath = pathname.replace(/\/+$/, "");
    const fileName = trimmedPath.slice(trimmedPath.lastIndexOf("/") + 1) || pathname;
    return {
      eventName: "file_download",
      params: {
        file_name: decodeURIComponent(fileName),
        link_url: url.href,
        content_language: input.language,
      },
    };
  }

  const host = url.hostname.toLowerCase();
  if (host === "apps.apple.com") {
    return {
      eventName: "app_store_click",
      params: { link_url: url.href, content_language: input.language },
    };
  }
  if (host === "app.clawmuse.com") {
    return {
      eventName: "open_workspace",
      params: { link_url: url.href, content_language: input.language },
    };
  }
  if (host === "github.com") {
    return {
      eventName: "github_click",
      params: { link_url: url.href, content_language: input.language },
    };
  }

  return null;
}

export function trackLinkInteraction(input: {
  href: string;
  hasDownloadAttribute: boolean;
  language: Language;
}): void {
  const gtag = activeGtag();
  if (!gtag) return;
  const classified = classifyOutboundOrDownloadLink(input);
  if (!classified) return;
  gtag("event", classified.eventName, classified.params);
}
