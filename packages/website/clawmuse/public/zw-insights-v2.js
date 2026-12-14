// 造物 Web 统计 v2。只发送白名单维度和累计计数，不读取表单、标题、账户或原始网址。
(function () {
  "use strict";
  if (window.zwInsights || navigator.globalPrivacyControl || navigator.doNotTrack === "1") return;
  try {
    void window.localStorage;
    void window.sessionStorage;
    void crypto.getRandomValues;
  } catch {
    return;
  }
  var endpoint = "https://vsm.0qo.com/api/public/web-events";
  var host = location.hostname.replace(/^www\./, "");
  if (host !== "clawmuse.com" || location.protocol !== "https:") return;
  var sensitive = /^(app\.qo\.cn|tohush\.com|h5\.qo\.cn)$/.test(host);
  var labels = ["source", "medium", "campaign", "content"];
  var clickKeys = ["gclid", "fbclid", "ttclid", "msclkid", "gdt_vid"];
  var publicSections =
    /^(tools?|editor|pricing|plans|blog|articles?|docs|download|features|templates?|resources|guide|games?|play|about|products?|explore|support|free-tools|image|audio|video|convert|compress|resize|calculator|compress-image|resize-image|image-converter|slides|charts|music|examples|solutions|help|learn|search|category|tags?)$/;
  function token() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), function (n) {
      return n.toString(16).padStart(2, "0");
    }).join("");
  }
  function get(store, key) {
    try {
      return JSON.parse(store.getItem(key));
    } catch {
      return null;
    }
  }
  function save(store, key, value) {
    try {
      store.setItem(key, JSON.stringify(value));
    } catch {
      /* 本次仍可统计 */
    }
  }
  function landing() {
    var parts = location.pathname.toLowerCase().split("/").filter(Boolean);
    if (
      /^(en|zh|fr|ja|ko|it|es|de|pt|ar|ru|id|hi|nl|tr|pl|th|vi)(-[a-z]{2,4})?$/.test(parts[0] || "")
    )
      parts.shift();
    if (sensitive) {
      if (location.hash.startsWith("#/") && location.hash.length > 2) return "";
      if (!parts.length) return "home";
      if (
        host === "h5.qo.cn" ||
        !/^(tests(\/(gad-7|phq-9|isi|cbi|pss-10|rses|ucla-3))?|breath(\/(box-breathing|sigh))?|feelings-wheel|sleep-calculator|sleep-efficiency-calculator)$/.test(
          parts.join("/"),
        )
      )
        return "";
      return "tools";
    }
    if (!parts.length) return "home";
    if (
      /^(admin|account|settings|user|users|profile|chat|payment|auth|oauth|api|private|dashboard|studio|workspace|share|s|reset-password|callback|billing|order|orders|history|legal|privacy|wp-admin|wp-login.php)$/.test(
        parts[0],
      )
    )
      return "";
    return publicSections.test(parts[0]) ? parts[0] : "other";
  }
  function attribution() {
    var params = new URLSearchParams(location.search);
    var info = {
      ref: "direct",
      click:
        clickKeys.find(function (key) {
          return params.has(key);
        }) || "",
    };
    var domain = "";
    try {
      domain = new URL(document.referrer).hostname.replace(/^www\./, "");
    } catch {
      /* 无来源 */
    }
    if (domain && domain !== host) {
      if (/(^|\.)(google|bing|baidu|yahoo|duckduckgo|sogou|yandex)\./.test(domain))
        info.ref = "search";
      else if (
        /(^|\.)(facebook|instagram|tiktok|x|twitter|weixin|xiaohongshu|douyin|reddit|youtube)\./.test(
          domain,
        )
      )
        info.ref = "social";
      else info.ref = "referral";
    }
    labels.forEach(function (name) {
      var value = params.get("utm_" + name) || "";
      info[name] =
        /^[a-zA-Z0-9_\u4e00-\u9fff.-]{1,64}$/.test(value) && !/\d{11,}/.test(value) ? value : "";
    });
    return info;
  }
  var current = "",
    visit,
    visitor,
    last,
    timer,
    started;
  function allowed() {
    try {
      return localStorage.getItem("zw.optout") !== "1" && window.zwAnalyticsConsent !== false;
    } catch {
      return false;
    }
  }
  function tick() {
    var now = Date.now();
    if (started && visit && now > started) visit.ms += Math.min(65000, now - started);
    started = !document.hidden && current ? now : 0;
  }
  function report() {
    if (!visit || !allowed() || !current || !landing()) return;
    if (visit.day !== new Date(Date.now() + 28800000).toISOString().slice(0, 10)) {
      if (!document.hidden) {
        current = "";
        enter();
      }
      return;
    }
    tick();
    var data = Object.assign({}, visit.tags, {
      v: 2,
      sid: visit.id,
      vid: visitor.id,
      page: visit.page,
      pv: visit.pv,
      seconds: Math.floor(visit.ms / 1000),
      actions: visit.actions,
      goals: visit.goals,
      downloads: visit.downloads,
      fresh: visitor.first === visit.id,
      probe: window.zwInsightsProbe === true,
    });
    save(sessionStorage, "zw.session.2", visit);
    try {
      fetch(endpoint, {
        method: "POST",
        body: JSON.stringify(data),
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        keepalive: true,
        mode: "cors",
      }).catch(function () {});
    } catch {
      /* 采集失败不影响业务 */
    }
  }
  function enter() {
    if (!allowed()) return;
    var path = location.pathname;
    if (current === path) return;
    tick();
    if (current && visit) {
      clearTimeout(timer);
      save(sessionStorage, "zw.session.2", visit);
      if (landing()) report();
    }
    current = path;
    var page = landing();
    if (!page) {
      current = "";
      started = 0;
      return;
    }
    var now = Date.now();
    var day = new Date(now + 28800000).toISOString().slice(0, 10);
    visitor = get(localStorage, "zw.browser.2");
    visit = get(sessionStorage, "zw.session.2");
    if (
      !visitor ||
      visitor.until <= now ||
      !visit ||
      visit.day !== day ||
      now - visit.last > 1800000
    ) {
      visit = {
        id: token(),
        day: day,
        page: page,
        tags: attribution(),
        pv: 0,
        ms: 0,
        actions: 0,
        downloads: 0,
        goals: 0,
      };
      if (!visitor || visitor.until <= now) {
        visitor = { id: token(), until: now + 35 * 86400000, first: visit.id };
        save(localStorage, "zw.browser.2", visitor);
      }
    }
    started = document.hidden ? 0 : now;
    visit.last = now;
    visit.pv++;
    report();
  }
  function track(kind) {
    if (current !== location.pathname) enter();
    if (
      !current ||
      !visit ||
      !allowed() ||
      !landing() ||
      !["action", "complete", "download"].includes(kind)
    )
      return;
    var now = Date.now();
    if (
      now - visit.last > 1800000 ||
      visit.day !== new Date(now + 28800000).toISOString().slice(0, 10)
    ) {
      current = "";
      enter();
    }
    visit.last = now;
    if (kind === "complete") visit.goals++;
    else if (kind === "download") visit.downloads++;
    else visit.actions++;
    save(sessionStorage, "zw.session.2", visit);
    clearTimeout(timer);
    if (kind !== "action") report();
    else timer = setTimeout(report, 800);
  }
  window.addEventListener("hashchange", function () {
    if (sensitive) {
      current = "";
      started = 0;
      enter();
    }
  });
  window.zwInsights = { track: track, page: enter };
  document.addEventListener(
    "click",
    function (event) {
      if (!event.isTrusted || !event.target.closest) return;
      var el = event.target.closest('a,button,[role="button"],[data-zw-goal]');
      if (!el) return;
      if (
        el.hasAttribute("download") ||
        /\.(zip|dmg|apk|exe|msi|pkg|deb|appimage)$/i.test(el.pathname || "")
      )
        track("download");
      else if (el.getAttribute("data-zw-goal") === "complete") track("complete");
      else if (el.tagName === "BUTTON" || el.getAttribute("role") === "button") track("action");
    },
    true,
  );
  window.addEventListener("pagehide", function () {
    if (current) report();
    started = 0;
  });
  document.addEventListener("visibilitychange", function () {
    if (!current) return;
    if (document.hidden) report();
    else started = Date.now();
  });
  window.addEventListener("pageshow", function () {
    if (current) started = Date.now();
  });
  // 只在路由变化时刷新，避免替换框架的 history 实现。
  setInterval(function () {
    if (!document.hidden && last !== location.pathname) {
      last = location.pathname;
      enter();
    }
  }, 1200);
  setInterval(function () {
    if (current && visit && !document.hidden && Date.now() - visit.last < 1800000) report();
  }, 60000);
  last = location.pathname;
  enter();
})();
