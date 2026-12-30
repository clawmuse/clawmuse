import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  classifyOutboundOrDownloadLink,
  GA_MEASUREMENT_ID,
  isLikelyAutomatedTraffic,
  shouldEnableAnalytics,
} from "../clawmuse/analytics";
import { descriptionFor, documentTitleFor } from "../clawmuse/content";
import { InnerPage } from "../clawmuse/pages";

describe("ClawMuse GA4 bot filtering and event classification", () => {
  const realBrowserEnv = {
    hostname: "clawmuse.com",
    protocol: "https:",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    webdriver: false,
    doNotTrack: null,
    globalPrivacyControl: false,
    visibilityState: "visible",
  };

  it("enables analytics for real visitors on production HTTPS domain", () => {
    expect(shouldEnableAnalytics(realBrowserEnv)).toBe(true);
    expect(shouldEnableAnalytics({ ...realBrowserEnv, hostname: "www.clawmuse.com" })).toBe(true);
  });

  it("blocks automated crawlers, headless probes, localhost, privacy opt-out, and prerender", () => {
    expect(shouldEnableAnalytics({ ...realBrowserEnv, hostname: "localhost" })).toBe(false);
    expect(shouldEnableAnalytics({ ...realBrowserEnv, protocol: "http:" })).toBe(false);
    expect(shouldEnableAnalytics({ ...realBrowserEnv, webdriver: true })).toBe(false);
    expect(shouldEnableAnalytics({ ...realBrowserEnv, doNotTrack: "1" })).toBe(false);
    expect(shouldEnableAnalytics({ ...realBrowserEnv, globalPrivacyControl: true })).toBe(false);
    expect(shouldEnableAnalytics({ ...realBrowserEnv, visibilityState: "prerender" })).toBe(false);

    for (const botUa of [
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
      "UptimeRobot/2.0",
      "curl/8.7.1",
      "",
    ]) {
      expect(isLikelyAutomatedTraffic({ userAgent: botUa }), botUa).toBe(true);
      expect(shouldEnableAnalytics({ ...realBrowserEnv, userAgent: botUa }), botUa).toBe(false);
    }
  });

  it("classifies installer downloads and key outbound CTA clicks", () => {
    expect(
      classifyOutboundOrDownloadLink({
        href: "https://agent-relay.clawmuse.com/updates/installers/v1.6.4/ClawMuse-1.6.4-arm64.dmg",
        hasDownloadAttribute: true,
        language: "en",
      }),
    ).toEqual({
      eventName: "file_download",
      params: {
        file_name: "ClawMuse-1.6.4-arm64.dmg",
        link_url:
          "https://agent-relay.clawmuse.com/updates/installers/v1.6.4/ClawMuse-1.6.4-arm64.dmg",
        content_language: "en",
      },
    });

    expect(
      classifyOutboundOrDownloadLink({
        href: "https://apps.apple.com/app/clawmuse/id123456",
        hasDownloadAttribute: false,
        language: "zh-CN",
      }),
    ).toEqual({
      eventName: "app_store_click",
      params: {
        link_url: "https://apps.apple.com/app/clawmuse/id123456",
        content_language: "zh-CN",
      },
    });

    expect(
      classifyOutboundOrDownloadLink({
        href: "https://app.clawmuse.com/",
        hasDownloadAttribute: false,
        language: "en",
      }),
    ).toEqual({
      eventName: "open_workspace",
      params: {
        link_url: "https://app.clawmuse.com/",
        content_language: "en",
      },
    });

    expect(
      classifyOutboundOrDownloadLink({
        href: "/download/",
        hasDownloadAttribute: false,
        language: "en",
      }),
    ).toBeNull();
  });

  it("ships production-only bot and prerender guards in public/ga-init.js", () => {
    const gaInitSource = readFileSync(
      resolve(import.meta.dirname, "../clawmuse/public/ga-init.js"),
      "utf8",
    );
    expect(gaInitSource).toContain(GA_MEASUREMENT_ID);
    expect(gaInitSource).toContain('host === "clawmuse.com"');
    expect(gaInitSource).toContain("navigator.webdriver");
    expect(gaInitSource).toContain('document.visibilityState === "prerender"');
    expect(gaInitSource).toContain("prerenderingchange");
    expect(gaInitSource).toContain("window.__clawmuseGaActive");
  });
});

describe("ClawMuse core landing page SEO metadata and internal links", () => {
  it("highlights core search intent keywords on /, /product, /docs, /download, and /docs/linux", () => {
    for (const route of ["/", "/product", "/docs", "/download"] as const) {
      expect(documentTitleFor(route, "en"), route).toMatch(/ClawMuse/);
      expect(descriptionFor("en", route), route).toMatch(/Claude Code/i);
      expect(descriptionFor("en", route), route).toMatch(/Codex/i);
      expect(descriptionFor("en", route), route).toMatch(/Antigravity/i);

      expect(documentTitleFor(route, "zh-CN"), route).toContain("ClawMuse");
      expect(descriptionFor("zh-CN", route), route).toContain("Claude Code");
      expect(descriptionFor("zh-CN", route), route).toContain("Codex");
      expect(descriptionFor("zh-CN", route), route).toContain("Antigravity");
    }

    for (const route of ["/", "/product", "/docs"] as const) {
      expect(documentTitleFor(route, "en"), route).toMatch(/Claude Code/);
      expect(documentTitleFor(route, "zh-CN"), route).toContain("Claude Code");
    }

    expect(descriptionFor("zh-CN", "/download")).toContain("开源");
    expect(documentTitleFor("/docs/linux", "en")).toMatch(/Claude Code|Codex/);
    expect(documentTitleFor("/docs/linux", "zh-CN")).toContain("Linux");
  });

  it("exposes direct platform installer links above the fold and at the end of /product, /docs, and /support", () => {
    for (const [page, topTestId] of [
      ["/product", "product-top-platform-downloads"],
      ["/docs", "docs-top-platform-downloads"],
      ["/support", "support-top-platform-downloads"],
    ] as const) {
      for (const language of ["en", "zh-CN"] as const) {
        const html = renderToStaticMarkup(createElement(InnerPage, { page, language }));
        expect(html, `${language} ${page}`).toContain(`data-testid="${topTestId}"`);
        expect(html, `${language} ${page}`).toContain('data-testid="end-cta-platform-downloads"');
        expect(html, `${language} ${page}`).toMatch(/\.dmg"/);
        expect(html, `${language} ${page}`).toMatch(/\.exe"/);
        expect(html, `${language} ${page}`).toMatch(/\.deb"/);
        expect(html, `${language} ${page}`).toMatch(/\.apk"/);
        expect(html, `${language} ${page}`).toContain("https://apps.apple.com/app/clawmuse/");
        expect(html, `${language} ${page}`).toContain(
          language === "zh-CN" ? 'href="/zh/download/"' : 'href="/download/"',
        );
      }
    }
  });

  it("links /download and /product to key supporting guides and agent pages", () => {
    const downloadHtml = renderToStaticMarkup(
      createElement(InnerPage, { page: "/download", language: "zh-CN" }),
    );
    expect(downloadHtml).toContain('href="/zh/docs/linux/"');
    expect(downloadHtml).toContain('href="/zh/agents/"');
    expect(downloadHtml).toContain('href="/zh/security/"');

    const productHtml = renderToStaticMarkup(
      createElement(InnerPage, { page: "/product", language: "en" }),
    );
    expect(productHtml).toContain('href="/download/"');
    expect(productHtml).toContain('href="/agents/"');
    expect(productHtml).toContain('href="/plugins/"');
    expect(productHtml).toContain('href="/guides/phone-ai-coding/"');
    expect(productHtml).toContain('href="/compare/claude-code-codex/"');
    expect(productHtml).toContain('href="/docs/linux/"');
  });
});
