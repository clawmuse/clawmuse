(function () {
  "use strict";
  var MEASUREMENT_ID = "G-DLXRL4ECV5";
  var BOT_UA_PATTERN =
    /bot|crawler|spider|slurp|bingpreview|headlesschrome|phantomjs|puppeteer|playwright|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|statuscake|checkly|datadog|semrush|ahrefs|mj12bot|dotbot|bytespider|gptbot|claudebot|facebookexternalhit|twitterbot|slackbot|discordbot|telegrambot|whatsapp|curl\/|wget\/|python-requests|go-http-client|httpclient|scrapy|axios\//i;

  function isProductionHost() {
    var host = (location.hostname || "").replace(/^www\./, "").toLowerCase();
    return host === "clawmuse.com" && location.protocol === "https:";
  }

  function isPrivacyOptOut() {
    return (
      navigator.doNotTrack === "1" ||
      navigator.globalPrivacyControl === true ||
      window.doNotTrack === "1"
    );
  }

  function isAutomatedClient() {
    if (navigator.webdriver === true) return true;
    if (
      window.__playwright__binding__ ||
      window.__pw_manual ||
      window.callPhantom ||
      window._phantom ||
      window.Cypress ||
      window.__nightmare
    ) {
      return true;
    }
    var ua = navigator.userAgent || "";
    if (!ua || BOT_UA_PATTERN.test(ua)) return true;
    return false;
  }

  if (!isProductionHost() || isPrivacyOptOut() || isAutomatedClient()) {
    window.__clawmuseGaActive = false;
    return;
  }

  window.dataLayer = window.dataLayer || [];
  function gtag() {
    window.dataLayer.push(arguments);
  }
  window.gtag = gtag;

  var initialized = false;
  function initGoogleTag() {
    if (initialized) return;
    initialized = true;
    window.__clawmuseGaActive = true;
    gtag("js", new Date());
    gtag("config", MEASUREMENT_ID, {
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    });
    var script = document.createElement("script");
    script.async = true;
    script.src = "https://www.googletagmanager.com/gtag/js?id=" + MEASUREMENT_ID;
    document.head.appendChild(script);
  }

  function scheduleInit() {
    if (document.readyState === "complete") {
      setTimeout(initGoogleTag, 0);
    } else {
      window.addEventListener(
        "load",
        function () {
          setTimeout(initGoogleTag, 0);
        },
        { once: true },
      );
    }
  }

  // Defer initialization until a prerendered page is actually activated by a user,
  // avoiding 0-second non-engaged ghost sessions from browser speculation prefetch.
  if (document.visibilityState === "prerender") {
    document.addEventListener("prerenderingchange", scheduleInit, { once: true });
  } else {
    scheduleInit();
  }
})();
