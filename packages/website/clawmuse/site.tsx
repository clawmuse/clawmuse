import { languages, locales, type Language } from "./i18n/locales";
import { faqItems } from "./i18n/faq";
import { useSiteTranslation, getTranslator } from "./i18n/i18n";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type MouseEvent } from "react";
import {
  ArrowRight,
  AudioLines,
  Activity,
  Check,
  Download,
  FileCode2,
  FolderTree,
  Globe,
  LockKeyhole,
  MessageSquare,
  Target,
  ArrowUpRight,
  Command,
  FolderGit2,
  Laptop,
  Menu,
  Moon,
  ShieldCheck,
  Smartphone,
  Sun,
  X,
} from "lucide-react";
import { ClaudeIcon, CodexIcon } from "./demo-provider-icon";
import { AppMark, Mark, Wordmark } from "./mark";
import { ProductDemo } from "./product-demo";
import { AgentShowcase } from "./agents";
import changelog from "./changelog.json";
import { EngineeringCapabilities, HighlightsShowcase } from "./home-spotlights";
import {
  fileVersion,
  installerDownloadUrl,
  installerMirrorUrl,
  primaryPlatformInstaller,
  release,
} from "./downloads";

import {
  accountUrl,
  appUrl,
  descriptionFor,
  href,
  pageLanguages,
  routeInfo,
  sourceUrl,
  documentTitleFor,
  titleFor,
  type Page,
} from "./content";
import { trackLinkInteraction, trackVirtualPageView } from "./analytics";
import { FAQ, PageLink, SectionHeading, type Localized } from "./ui";
import { InnerPage } from "./pages";

function resolveInternalLink(event: MouseEvent<HTMLDivElement>): URL | null {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return null;
  }
  const anchor = (event.target as HTMLElement | null)?.closest?.("a");
  if (!anchor || anchor.target || anchor.hasAttribute("download")) return null;
  const rawHref = anchor.getAttribute("href");
  if (!rawHref || rawHref.startsWith("#") || /^(mailto:|tel:|javascript:)/i.test(rawHref)) {
    return null;
  }
  try {
    const url = new URL(rawHref, window.location.href);
    if (url.origin !== window.location.origin) return null;
    if (url.pathname === window.location.pathname && url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

type SiteProps = Localized & { page: Page; found?: boolean };
export function Site({
  language: initialLanguage,
  page: initialPage,
  found: initialFound = true,
}: SiteProps) {
  const [route, setRoute] = useState({
    language: initialLanguage,
    page: initialPage,
    found: initialFound,
  });
  useEffect(() => {
    setRoute({ language: initialLanguage, page: initialPage, found: initialFound });
  }, [initialFound, initialLanguage, initialPage]);
  useEffect(() => {
    const onPopState = () => setRoute(routeInfo(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const { language, page, found } = route;
  const { t } = useSiteTranslation(language);
  const initialRouteTrackedRef = useRef(false);
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = locales[language].dir;
    const nextTitle = found ? documentTitleFor(page, language) : "404 — ClawMuse";
    document.title = nextTitle;
    if (found) {
      const description = descriptionFor(language, page);
      document
        .querySelector<HTMLMetaElement>('meta[name="description"]')
        ?.setAttribute("content", description);
      document
        .querySelector<HTMLLinkElement>('link[rel="canonical"]')
        ?.setAttribute("href", `https://clawmuse.com${href(page, language)}`);
    }
    if (!initialRouteTrackedRef.current) {
      initialRouteTrackedRef.current = true;
      return;
    }
    trackVirtualPageView({
      path: `${window.location.pathname}${window.location.search}`,
      title: nextTitle,
      language,
      location: window.location.href,
    });
  }, [found, language, page]);
  const handleSiteClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.("a");
      const rawHref = anchor?.getAttribute("href");
      if (anchor && rawHref && event.nativeEvent.isTrusted) {
        trackLinkInteraction({
          href: rawHref,
          hasDownloadAttribute: anchor.hasAttribute("download"),
          language,
        });
      }
      const url = resolveInternalLink(event);
      if (!url) return;
      const targetRoute = routeInfo(url.pathname);
      if (!targetRoute.found) return;
      event.preventDefault();
      window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
      setRoute(targetRoute);
      if (url.hash) {
        requestAnimationFrame(() => {
          document.getElementById(url.hash.slice(1))?.scrollIntoView();
        });
      } else {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    },
    [language],
  );
  let body = <Home language={language} />;
  if (!found) body = <NotFound language={language} />;
  else if (page !== "/") body = <InnerPage page={page} language={language} />;
  return (
    <div className="site refined-site" onClick={handleSiteClick}>
      <a className="skip-link" href="#main">
        {t("site.skipToContent")}
      </a>
      <Header language={language} page={page} />
      <main id="main">{body}</main>
      <Footer language={language} />
    </div>
  );
}

function Header({ language, page }: SiteProps) {
  const { t } = useSiteTranslation(language);
  const [open, setOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [theme, setTheme] = useState("dark");
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
  }, []);
  const toggleMenu = useCallback(() => setOpen((value) => !value), []);
  const toggleTheme = useCallback(
    () =>
      setTheme((value) => {
        const next = value === "dark" ? "light" : "dark";
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem("clawmuse-theme", next);
        } catch {
          /* Storage may be disabled. */
        }
        return next;
      }),
    [],
  );
  const changeLanguage = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const next = languages.find((item) => item === event.target.value);
      if (next)
        window.location.assign(href(page, next) + window.location.search + window.location.hash);
    },
    [page],
  );
  const closeMenu = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open) return;
    headerRef.current?.querySelector<HTMLAnchorElement>("nav a")?.focus();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      menuButtonRef.current?.focus();
    }
    function dismissOutside(event: Event) {
      if (event.target instanceof Node && !headerRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    window.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    return () => {
      window.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
    };
  }, [open]);
  const nav: Page[] = [
    "/product",
    ...(language === "en" || language === "zh-CN" ? ["/plugins" as const] : []),
    ...(language === "en" || language === "zh-CN" ? ["/agents" as const] : []),
    "/docs",
    ...(language === "en" || language === "zh-CN" ? ["/blog" as const] : []),
  ];
  const isCurrentPage = (item: Page) => {
    if (page === item) return true;
    if (item === "/plugins" && page.startsWith("/plugins/")) return true;
    if (item === "/agents" && page.startsWith("/agents/")) return true;
    if (item === "/docs" && (page.startsWith("/docs/") || page.startsWith("/guides/"))) return true;
    if (item === "/blog" && page.startsWith("/blog/")) return true;
    return false;
  };
  return (
    <header className="site-header" ref={headerRef}>
      <div className="header-inner container">
        <a
          className="wordmark"
          href={href("/", language)}
          aria-label={t("header.clawmuseHome")}
          onClick={closeMenu}
        >
          <AppMark />
          <Wordmark />
        </a>
        <nav
          id="main-nav"
          className={open ? "nav open" : "nav"}
          aria-label={t("header.mainNavigation")}
        >
          {nav.map((item) => (
            <a
              key={item}
              href={href(item, language)}
              aria-current={isCurrentPage(item) ? "page" : undefined}
              onClick={closeMenu}
            >
              {navLabel(item, language)}
            </a>
          ))}
          <a className="mobile-login" href={appUrl}>
            {t("header.openWorkspace")}
            <ArrowUpRight size={15} />
          </a>
          <a className="mobile-login" href={accountUrl}>
            {t("header.manageAccount")}
            <ArrowUpRight size={15} />
          </a>
          <a className="mobile-login" href={sourceUrl} target="_blank" rel="noopener noreferrer">
            GitHub
            <ArrowUpRight size={15} />
          </a>
        </nav>
        <div className="header-actions">
          <button
            type="button"
            className="icon-button theme-toggle"
            onClick={toggleTheme}
            aria-label={
              theme === "dark" ? t("header.switchToLightTheme") : t("header.switchToDarkTheme")
            }
          >
            {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <span className="language-picker">
            <Globe className="language-picker-globe" size={14} aria-hidden="true" />
            <span className="language-picker-sizer" aria-hidden="true">
              {locales[language].label}
            </span>
            <select
              className="language-select"
              aria-label={t("common.language")}
              value={language}
              onChange={changeLanguage}
            >
              {pageLanguages(page).map((locale) => (
                <option key={locale} value={locale} lang={locale} dir={locales[locale].dir}>
                  {locales[locale].label}
                </option>
              ))}
            </select>
          </span>
          <a
            className="header-github"
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub"
          >
            <GitHubMark />
            <span>GitHub</span>
          </a>
          <a className="button header-login" href={appUrl}>
            {t("header.openWorkspace")}
            <ArrowUpRight size={15} />
          </a>
          <button
            ref={menuButtonRef}
            className="icon-button menu-toggle"
            type="button"
            onClick={toggleMenu}
            aria-expanded={open}
            aria-controls="main-nav"
            aria-label={open ? t("header.closeMenu") : t("header.openMenu")}
          >
            {open ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </div>
    </header>
  );
}

type DetectedClientPlatform =
  | { kind: "ios" }
  | { kind: "macos"; arch: "x64" | "arm64" }
  | { kind: "windows"; arch: "x64" | "arm64" }
  | { kind: "android" }
  | null;

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>;
  };
}

// Prerendered HTML keeps /download; client hydration upgrades known OS targets to 1-click download.
function useDetectedPlatform(): DetectedClientPlatform {
  const [detected, setDetected] = useState<DetectedClientPlatform>(null);
  useEffect(() => {
    let cancelled = false;
    const ua = navigator.userAgent || "";
    const platform = navigator.platform || "";
    const iPadDesktopMode = platform === "MacIntel" && navigator.maxTouchPoints > 1;
    if (/iphone|ipad|ipod/i.test(ua) || iPadDesktopMode) {
      setDetected({ kind: "ios" });
      return;
    }
    if (/android/i.test(ua)) {
      setDetected({ kind: "android" });
      return;
    }
    const navData = (navigator as NavigatorWithUAData).userAgentData;
    async function refineArchitecture(kind: "windows" | "macos") {
      try {
        const values = await navData?.getHighEntropyValues?.(["architecture"]);
        if (cancelled || !values) return;
        if (kind === "windows" && values.architecture === "arm") {
          setDetected({ kind: "windows", arch: "arm64" });
        } else if (kind === "macos" && values.architecture === "arm") {
          setDetected({ kind: "macos", arch: "arm64" });
        } else if (kind === "macos" && values.architecture === "x86") {
          setDetected({ kind: "macos", arch: "x64" });
        }
      } catch {
        /* Architecture hint unavailable. */
      }
    }
    if (/win/i.test(platform) || /windows/i.test(ua)) {
      const initialArch: "x64" | "arm64" = /arm64|aarch64/i.test(ua) ? "arm64" : "x64";
      setDetected({ kind: "windows", arch: initialArch });
      void refineArchitecture("windows");
      return () => {
        cancelled = true;
      };
    }
    if (/mac/i.test(platform) || /macintosh|mac os x/i.test(ua)) {
      // Safari reports MacIntel on both architectures. Let users choose without a CPU hint.
      void refineArchitecture("macos");
      return () => {
        cancelled = true;
      };
    }
  }, []);
  return detected;
}

export function DownloadButton({
  language,
  label,
  showAllPlatforms = false,
}: Localized & { label: string; showAllPlatforms?: boolean }) {
  const { t } = useSiteTranslation(language);
  const detected = useDetectedPlatform();
  const allPlatformsLink = showAllPlatforms ? (
    <PageLink page="/download" language={language} className="text-link smart-download-more">
      {t("downloads.allPlatforms")}
    </PageLink>
  ) : null;

  if (detected?.kind === "ios") {
    return (
      <span className="smart-download-group">
        <a className="button primary" href={release.ios.url}>
          {t("downloads.downloadOnAppStore")}
          <ArrowUpRight size={17} />
        </a>
        {allPlatformsLink}
      </span>
    );
  }

  if (detected?.kind === "macos") {
    const macFile = primaryPlatformInstaller("macos", detected.arch);
    if (macFile) {
      return (
        <span className="smart-download-group">
          <a className="button primary" href={installerMirrorUrl(macFile)} download>
            <Download size={17} />
            {t("downloads.downloadForMac")}
            <span className="button-meta">v{fileVersion(macFile)}</span>
          </a>
          {allPlatformsLink}
        </span>
      );
    }
  }

  if (detected?.kind === "windows") {
    const winFile = primaryPlatformInstaller("windows", detected.arch);
    if (winFile) {
      return (
        <span className="smart-download-group">
          <a className="button primary" href={installerMirrorUrl(winFile)} download>
            <Download size={17} />
            {t("downloads.downloadForWindows")}
            <span className="button-meta">{winFile.arch}</span>
          </a>
          {allPlatformsLink}
        </span>
      );
    }
  }

  if (detected?.kind === "android") {
    const apkFile = primaryPlatformInstaller("android");
    if (apkFile) {
      return (
        <span className="smart-download-group">
          <a className="button primary" href={installerMirrorUrl(apkFile)} download>
            <Download size={17} />
            {t("downloads.downloadForAndroid")}
          </a>
          {allPlatformsLink}
        </span>
      );
    }
  }

  return (
    <PageLink page="/download" language={language} className="button primary">
      {label}
    </PageLink>
  );
}

interface ReleaseHighlight {
  id: string;
  sectionTitle: string;
  text: string;
}

function GitHubMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.27-.01-1.18-.02-2.14-3.2.69-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.05 11.05 0 0 1 5.79 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.4-5.27 5.68.41.36.78 1.07.78 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

function HeroCopy({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  return (
    <div className="hero-copy">
      <div className="hero-badge">
        <span className="live-dot" />
        {t("home.yourPersonalAiWorkspaceInBeta")}
      </div>
      <h1>{t("home.heroHeadline")}</h1>
      <p>{t("home.keepYourAiWorkMovingFromYourPhoneStart")}</p>
      <div className="hero-actions">
        <DownloadButton language={language} label={t("home.getStarted")} />
        <a className="button ghost" href="#experience">
          {t("home.exploreTheWorkspace")}
          <ArrowRight size={17} />
        </a>
      </div>
      <div className="hero-footnote">
        <FolderGit2 size={14} />
        {t("plans.promise")}
        <a href={sourceUrl}>
          GitHub <ArrowUpRight size={13} />
        </a>
        <span className="hero-footnote-sep" aria-hidden="true">
          ·
        </span>
        <a href={href("/download", language)}>{t("downloads.allPlatforms")}</a>
      </div>
    </div>
  );
}

function HeroReleaseCard({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  const isChinese = language === "zh-CN" || language === "zh-TW";
  const entries = isChinese ? changelog["zh-CN"] : changelog.en;
  const latest = entries[0];
  if (!latest) return null;
  const items: ReleaseHighlight[] = [];
  for (const section of latest.sections) {
    for (const text of section.items) {
      if (items.length < 3) {
        items.push({ id: `${section.title}-${items.length}`, sectionTitle: section.title, text });
      }
    }
  }
  return (
    <aside className="hero-release-card" aria-label={t("home.whatsNew")}>
      <header className="hero-release-head">
        <span className="hero-release-title">
          <i className="live-dot" aria-hidden="true" />
          <span>{t("home.whatsNew")}</span>
          <span className="hero-release-version">v{latest.version}</span>
        </span>
        <time className="hero-release-date" dateTime={latest.date}>
          {latest.date}
        </time>
      </header>
      <ul className="hero-release-list" dir={isChinese ? undefined : "ltr"}>
        {items.map((item) => (
          <li key={item.id}>
            <span className="hero-release-tag">{item.sectionTitle}</span>
            <p>{item.text}</p>
          </li>
        ))}
      </ul>
      <footer className="hero-release-foot">
        <span>macOS · Windows · Linux · iOS · Android</span>
        <PageLink page="/changelog" language={language} className="hero-release-more">
          {t("home.releaseNotes")}
          <ArrowUpRight size={13} aria-hidden="true" />
        </PageLink>
      </footer>
    </aside>
  );
}

function Home({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  const hasAgentCatalog = language === "en" || language === "zh-CN";
  return (
    <div className="home-page">
      <section className="hero container personal-hero">
        <div className="hero-split">
          <HeroCopy language={language} />
          <HeroReleaseCard language={language} />
        </div>
      </section>
      <section
        id="experience"
        className="container experience home-product-showcase"
        aria-labelledby="experience-title"
      >
        <h2 id="experience-title" className="sr-only">
          {t("home.pickUpWhereYourIdeasLeftOff")}
        </h2>
        <ProductDemo language={language} />
      </section>
      {hasAgentCatalog ? (
        <AgentShowcase language={language} />
      ) : (
        <div className="provider-strip container">
          <span>{t("home.bringTheCodingAgentsYouAlreadyUse")}</span>
          <div>
            <b>Claude Code</b>
            <b>Codex</b>
            <b>GitHub Copilot</b>
            <b>OpenCode</b>
            <b>Pi</b>
            <b>Antigravity</b>
            <b>Muse Code</b>
          </div>
        </div>
      )}
      <HighlightsShowcase language={language} />
      <RealDeviceShowcase language={language} />
      <WebWorkspaceSection language={language} />
      <EngineeringCapabilities language={language} />
      <section className="trust-band">
        <div className="container trust-grid">
          <div>
            <SectionHeading
              eyebrow={t("home.03YourEnvironmentStaysYours")}
              title={t("home.reachFurtherStayInControl")}
            >
              {t("home.projectsAndAgentsRunOnTheMachineYouChoose")}
            </SectionHeading>
            <PageLink page="/security" language={language}>
              {t("home.understandSecurityAndDataBoundaries")}
            </PageLink>
          </div>
          <ConnectionDiagram language={language} />
        </div>
      </section>
      <section className="section container start-section">
        <SectionHeading
          eyebrow={t("home.04YourFirstConnection")}
          title={t("home.oneAccountYourDevicesTogether")}
        />
        <div className="steps-grid">
          {[
            [
              t("home.prepareYourMachine"),
              t("home.installClawmuseAndConfigureYourCodingAgentLinuxNeeds"),
            ],
            [t("home.signInAndConnect"), t("home.signInWithTheSameAccountOnYourComputer")],
            [t("home.startSomething"), t("home.chooseAnOnlineDeviceOpenAWorkspaceAndGive")],
          ].map(([title, body], i) => (
            <article key={title}>
              <span className="step-number">0{i + 1}</span>
              <h3>{title}</h3>
              <p>{body}</p>
            </article>
          ))}
        </div>
        <PageLink page="/docs" language={language}>
          {t("home.readTheGettingStartedGuide")}
        </PageLink>
      </section>
      <section className="section container home-faq">
        <SectionHeading eyebrow={t("home.goodQuestions")} title={t("home.aFewThingsToKnow")} />
        <FAQ items={faqItems(language)} />
      </section>
      <EndCTA language={language} />
    </div>
  );
}

type RealShowcaseScene = "chat" | "diff" | "files";

export function RealDeviceShowcase({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  const [scene, setScene] = useState<RealShowcaseScene>("diff");
  const handleSelectScene = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const next = event.currentTarget.dataset.showcaseScene;
    if (next === "diff" || next === "chat" || next === "files") setScene(next);
  }, []);
  const assetLocale = language === "zh-CN" || language === "zh-TW" ? "zh" : "en";
  const items = [
    {
      id: "diff" as const,
      icon: FileCode2,
      label: t("realShowcase.tabDiff"),
      caption: t("realShowcase.tabDiffCaption"),
    },
    {
      id: "chat" as const,
      icon: MessageSquare,
      label: t("realShowcase.tabChat"),
      caption: t("realShowcase.tabChatCaption"),
    },
    {
      id: "files" as const,
      icon: FolderTree,
      label: t("realShowcase.tabFiles"),
      caption: t("realShowcase.tabFilesCaption"),
    },
  ];
  const current = items.find((item) => item.id === scene) ?? items[0];
  const wideSrc = `/screenshots/${assetLocale}-wide-${current.id}.webp`;
  const phoneSrc = `/screenshots/${assetLocale}-phone-${current.id}.webp`;

  return (
    <section className="section container real-showcase" data-testid="real-device-showcase">
      <div className="real-showcase-head">
        <SectionHeading eyebrow={t("realShowcase.eyebrow")} title={t("realShowcase.title")}>
          {t("realShowcase.body")}
        </SectionHeading>
        <div className="real-showcase-controls">
          <div className="real-showcase-tabs" role="group" aria-label={t("realShowcase.eyebrow")}>
            {items.map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                className="real-showcase-tab"
                aria-pressed={scene === id}
                data-showcase-scene={id}
                onClick={handleSelectScene}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
          <p className="real-showcase-caption">{current.caption}</p>
        </div>
      </div>
      <div className="real-showcase-stage" dir="ltr">
        <figure className="real-device-card real-device-wide">
          <figcaption className="real-device-bar">
            <span className="plugin-window-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>{t("realShowcase.wideLabel")}</span>
          </figcaption>
          <img
            src={wideSrc}
            alt={`${t("realShowcase.wideLabel")} — ${current.label}`}
            width={1280}
            height={853}
            loading="lazy"
            decoding="async"
          />
        </figure>
        <figure className="real-device-card real-device-phone">
          <figcaption className="real-device-bar">
            <Smartphone size={13} aria-hidden="true" />
            <span>{t("realShowcase.phoneLabel")}</span>
          </figcaption>
          <img
            src={phoneSrc}
            alt={`${t("realShowcase.phoneLabel")} — ${current.label}`}
            width={540}
            height={1173}
            loading="lazy"
            decoding="async"
          />
        </figure>
      </div>
    </section>
  );
}

function webWorkspaceCopy(language: Language) {
  const t = getTranslator(language);
  return {
    eyebrow: t("webWorkspace.eyebrow"),
    title: t("webWorkspace.title"),
    body: t("webWorkspace.body"),
    cta: t("webWorkspace.cta"),
    workspaceGroup: t("webWorkspace.workspaceGroup"),
    sessionsGroup: t("webWorkspace.sessionsGroup"),
    session1: t("webWorkspace.session1"),
    session2: t("webWorkspace.session2"),
    prompt: t("webWorkspace.prompt"),
    reply: t("webWorkspace.reply"),
    placeholder: t("webWorkspace.placeholder"),
    points: [t("webWorkspace.point1"), t("webWorkspace.point2"), t("webWorkspace.point3")],
  };
}

export function WebWorkspaceSection({ language }: Localized) {
  const copy = webWorkspaceCopy(language);
  return (
    <section className="section container web-workspace-section">
      <div className="web-workspace-card">
        <div className="web-workspace-copy">
          <Globe className="web-workspace-watermark" size={180} aria-hidden="true" />
          <span className="eyebrow">{copy.eyebrow}</span>
          <h2>{copy.title}</h2>
          <p>{copy.body}</p>
          <ul>
            {copy.points.map((point) => (
              <li key={point}>
                <Check size={15} aria-hidden="true" />
                <span>{point}</span>
              </li>
            ))}
          </ul>
          <div className="hero-actions">
            <a className="button primary" href={appUrl}>
              {copy.cta}
              <ArrowUpRight size={16} />
            </a>
          </div>
        </div>
        <WebBrowserPreview language={language} />
      </div>
    </section>
  );
}

function WebBrowserPreview({ language }: Localized) {
  const copy = webWorkspaceCopy(language);
  return (
    <figure className="web-browser-preview" dir="ltr">
      <figcaption className="web-browser-bar">
        <span className="plugin-window-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <div className="web-browser-url">
          <LockKeyhole size={12} aria-hidden="true" />
          <code>app.clawmuse.com</code>
        </div>
        <span className="web-browser-status">
          <i className="live-dot" />
          {getTranslator(language)("docs.connected")}
        </span>
      </figcaption>
      <div className="web-browser-body">
        <WebBrowserSidebar copy={copy} />
        <WebBrowserMain copy={copy} />
      </div>
    </figure>
  );
}

function WebBrowserSidebar({ copy }: { copy: ReturnType<typeof webWorkspaceCopy> }) {
  return (
    <aside className="web-browser-sidebar">
      <div className="web-host-pill">
        <span className="live-dot" />
        <div>
          <strong>MacBook Pro</strong>
        </div>
      </div>
      <div className="web-workspace-group">
        <span className="web-group-label">{copy.workspaceGroup}</span>
        <div className="web-workspace-item is-active">
          <FolderGit2 size={13} />
          <span>clawmuse</span>
        </div>
      </div>
      <div className="web-workspace-group">
        <span className="web-group-label">{copy.sessionsGroup}</span>
        <div className="web-session-item is-active">
          <ClaudeIcon size={12} />
          <span>{copy.session1}</span>
        </div>
        <div className="web-session-item">
          <CodexIcon size={12} />
          <span>{copy.session2}</span>
        </div>
      </div>
    </aside>
  );
}

function WebBrowserMain({ copy }: { copy: ReturnType<typeof webWorkspaceCopy> }) {
  return (
    <div className="web-browser-main">
      <div className="web-main-head">
        <strong>{copy.session1}</strong>
        <span>Claude Code · Sonnet 4.6</span>
      </div>
      <div className="web-main-chat">
        <div className="app-user-bubble is-compact">{copy.prompt}</div>
        <div className="web-assistant-card">
          <p>{copy.reply}</p>
          <div className="app-file-pill">
            <FileCode2 size={13} />
            <code>src/workspace/router.ts</code>
            <b>+32 −6</b>
          </div>
        </div>
      </div>
      <div className="web-main-composer">
        <span>{copy.placeholder}</span>
        <span className="web-composer-meta">5h 68% · Sonnet 4.6</span>
      </div>
    </div>
  );
}

export function FeatureGrid({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  const features = [
    {
      id: "agents",
      icon: <Command />,
      title: t("featureGrid.manyAgentsOneWorkspace"),
      body: t("featureGrid.chooseTheCodingAgentForTheJobAndKeep"),
      tag: t("featureGrid.agentsTag"),
    },
    {
      id: "context",
      icon: <FolderGit2 />,
      title: t("featureGrid.seeTheWorkAsItHappens"),
      body: t("featureGrid.keepWorkspacesFileChangesAndTerminalsCloseMoveFrom"),
      tag: t("featureGrid.contextTag"),
    },
    {
      id: "continuity",
      icon: <Smartphone />,
      title: t("featureGrid.stayInvolvedFromYourPhone"),
      body: t("featureGrid.followATaskAddDirectionAndMakeDecisionsWhen"),
      tag: t("featureGrid.continuityTag"),
    },
    {
      id: "voice",
      icon: <AudioLines />,
      title: t("tour.voice"),
      body: t("tour.voiceBody"),
      tag: t("featureGrid.voiceTag"),
    },
    {
      id: "goals",
      icon: <Target />,
      title: t("featureGrid.goalsTitle"),
      body: t("featureGrid.goalsBody"),
      tag: t("featureGrid.goalsTag"),
    },
    {
      id: "status",
      icon: <Activity />,
      title: t("updates.status"),
      body: t("updates.statusBody"),
      tag: t("featureGrid.statusTag"),
    },
  ];
  return (
    <div className="feature-grid">
      {features.map((item) => (
        <article className="feature-card" key={item.id}>
          <div className="feature-icon">{item.icon}</div>
          <span className="micro-label">{item.tag}</span>
          <h3>{item.title}</h3>
          <p>{item.body}</p>
        </article>
      ))}
    </div>
  );
}
export function ConnectionDiagram({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  return (
    <div className="connection-diagram">
      <div className="connection-node">
        <Smartphone />
        <strong>{t("connectionDiagram.yourPhone")}</strong>
        <small>{t("connectionDiagram.reviewDirectDecide")}</small>
      </div>
      <div className="connection-bridge">
        <span />
        <ShieldCheck size={21} />
        <small>{t("connectionDiagram.endToEndEncryption")}</small>
        <span />
      </div>
      <div className="connection-node">
        <Laptop />
        <strong>{t("connectionDiagram.yourMachine")}</strong>
        <small>{t("connectionDiagram.codeToolsExecution")}</small>
      </div>
    </div>
  );
}
export function PlatformDownloadLinks({
  language,
  centered = false,
  testId,
}: Localized & { centered?: boolean; testId?: string }) {
  const { t } = useSiteTranslation(language);
  const linux = primaryPlatformInstaller("linux", "x64");
  const windows = primaryPlatformInstaller("windows", "x64");
  const macos = primaryPlatformInstaller("macos", "arm64");
  const android = primaryPlatformInstaller("android");
  return (
    <div
      className={centered ? "platform-download-links is-centered" : "platform-download-links"}
      role="group"
      aria-label={t("downloads.platformInstallers")}
      data-testid={testId}
    >
      {macos && (
        <a className="platform-download-chip" href={installerDownloadUrl(macos)} download>
          <Download size={13} aria-hidden="true" />
          <span>macOS</span>
          <small>{macos.format}</small>
        </a>
      )}
      {windows && (
        <a className="platform-download-chip" href={installerDownloadUrl(windows)} download>
          <Download size={13} aria-hidden="true" />
          <span>Windows</span>
          <small>{windows.format}</small>
        </a>
      )}
      {linux && (
        <a className="platform-download-chip" href={installerDownloadUrl(linux)} download>
          <Download size={13} aria-hidden="true" />
          <span>Linux</span>
          <small>{linux.format}</small>
        </a>
      )}
      {android && (
        <a className="platform-download-chip" href={installerDownloadUrl(android)} download>
          <Download size={13} aria-hidden="true" />
          <span>Android</span>
          <small>{android.format}</small>
        </a>
      )}
      <a className="platform-download-chip" href={release.ios.url}>
        <span>iOS</span>
        <small>App Store</small>
        <ArrowUpRight size={13} aria-hidden="true" />
      </a>
      <PageLink
        page="/download"
        language={language}
        className="platform-download-chip is-all-platforms"
      >
        {t("downloads.allPlatforms")}
      </PageLink>
    </div>
  );
}

export function EndCTA({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  return (
    <section className="end-cta container">
      <div className="cta-symbol">
        <Mark />
      </div>
      <span className="eyebrow">{t("endCTA.fromInspirationToAction")}</span>
      <h2>{t("endCTA.yourNextIdeaCanStartFromHere")}</h2>
      <DownloadButton language={language} label={t("endCTA.findYourWayIn")} showAllPlatforms />
      <PlatformDownloadLinks language={language} centered testId="end-cta-platform-downloads" />
    </section>
  );
}
function Footer({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  const hasRichCatalog = language === "en" || language === "zh-CN";
  const groups: { title: string; links: Page[] }[] = [
    {
      title: t("footer.product"),
      links: [
        "/product",
        ...(hasRichCatalog ? (["/plugins", "/agents"] as const) : []),
        "/download",
        "/pricing",
        "/changelog",
      ],
    },
    {
      title: t("footer.resources"),
      links: [
        "/docs",
        "/docs/linux",
        ...(hasRichCatalog ? (["/learn", "/blog"] as const) : []),
        "/support",
      ],
    },
    {
      title: t("footer.clawmuse"),
      links: ["/about", "/security", "/brand", "/privacy", "/terms", "/account-deletion"],
    },
  ];
  return (
    <footer className="site-footer container">
      <div className="footer-top">
        <div className="footer-brand">
          <a className="wordmark" href={href("/", language)} aria-label="ClawMuse">
            <AppMark />
            <Wordmark />
          </a>
          <p className="footer-tagline">{t("footer.giveInspirationTheAbilityToAct")}</p>
          <div className="footer-brand-links">
            <a className="footer-account" href={appUrl}>
              {t("header.openWorkspace")} <ArrowUpRight size={13} />
            </a>
            <a className="footer-account" href={accountUrl}>
              {t("header.manageAccount")} <ArrowUpRight size={13} />
            </a>
            <a className="footer-account" href={release.ios.url}>
              App Store <ArrowUpRight size={13} />
            </a>
            <a className="footer-account" href={sourceUrl}>
              GitHub <ArrowUpRight size={13} />
            </a>
          </div>
        </div>
        {groups.map((group) => (
          <div className="footer-group" key={group.title}>
            <strong>{group.title}</strong>
            {group.links.map((item) => (
              <a href={href(item, language)} key={item}>
                {navLabel(item, language) ?? titleFor(item, language)}
              </a>
            ))}
          </div>
        ))}
      </div>
      <div className="footer-bottom">
        <span>© {new Date().getUTCFullYear()} ClawMuse</span>
        <span>{t("plans.promise")}</span>
      </div>
      <div className="footer-watermark" aria-hidden="true">
        <span>CLAWMUSE&gt;_</span>
      </div>
    </footer>
  );
}
function NotFound({ language }: Localized) {
  const { t } = useSiteTranslation(language);
  return (
    <section className="container not-found">
      <span className="eyebrow">{t("notFound.404ASmallDetour")}</span>
      <h1>{t("notFound.thisPathIsStillUnwritten")}</h1>
      <p>{t("notFound.headHomeOrPickThingsUpInTheGuides")}</p>
      <PageLink page="/" language={language} className="button primary">
        {t("notFound.backToHome")}
      </PageLink>
      <PageLink page="/docs" language={language}>
        {t("notFound.gettingStarted")}
      </PageLink>
    </section>
  );
}

function navLabel(page: Page, language: Language) {
  const t = getTranslator(language);
  const labels: Partial<Record<Page, string>> = {
    "/product": t("navLabel.product"),
    "/plugins": language === "zh-CN" ? "官方插件" : "Plugins",
    "/agents": language === "zh-CN" ? "Agent 集成" : "Agents",
    "/docs": t("navLabel.guides"),
    "/learn": t("navLabel.learn"),
    "/blog": t("navLabel.blog"),
    "/brand": t("navLabel.brand"),
    "/pricing": t("navLabel.pricing"),
    "/about": t("navLabel.about"),
  };
  return labels[page];
}
