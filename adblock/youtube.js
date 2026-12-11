// Ludiem — YouTube Adblock v2.0.0 (see manifest.json)
//
// Three-layer blocker (paired with Rust's WebView2 network filter):
// 1. document_start JSON pruning on ytInitialPlayerResponse, ytInitialData,
//    JSON.parse, fetch (/youtubei/v1/player, /next, /browse, /search,
//    /reel/reel_watch_sequence, /ad_break), and XHR — strips adPlacements,
//    playerAds, adSlots, mid-roll breaks, feed ad cards, and anti-adblock
//    enforcement popups BEFORE YouTube's player parses them.
// 2. Comprehensive CSS hiding for home, watch, search, and Shorts ad slots.
// 3. Fast fallback in-stream skipper (handles ad-showing & ad-interrupting)
//    in case server-side ads slip through, restoring user speed & mute state.
(function () {
  "use strict";
  var host = location.hostname || "";
  if (host !== "youtube.com" && !/\.youtube\.com$/.test(host)) return;
  if (window.__ludiemYtAdblock) return;
  window.__ludiemYtAdblock = true;

  var AD_OBJECT_KEYS = {
    adPlacements: 1,
    playerAds: 1,
    adSlots: 1,
    adBreakHeartbeatParams: 1,
    adBreakParams: 1
  };

  var AD_ITEM_KEYS = [
    "adSlotRenderer",
    "promotedSparklesWebRenderer",
    "promotedSparklesTextSearchRenderer",
    "displayAdRenderer",
    "inFeedAdLayoutRenderer",
    "bannerPromoRenderer",
    "statementBannerRenderer",
    "actionCompanionAdRenderer",
    "promotedVideoRenderer",
    "compactPromotedVideoRenderer",
    "searchPyvRenderer"
  ];

  function isAdItem(item) {
    if (!item || typeof item !== "object") return false;
    for (var i = 0; i < AD_ITEM_KEYS.length; i++) {
      if (item[AD_ITEM_KEYS[i]]) return true;
    }
    if (item.richItemRenderer && item.richItemRenderer.content) {
      var c = item.richItemRenderer.content;
      for (var j = 0; j < AD_ITEM_KEYS.length; j++) {
        if (c[AD_ITEM_KEYS[j]]) return true;
      }
    }
    if (item.feedEntryRenderer && item.feedEntryRenderer.item && item.feedEntryRenderer.item.adSlotRenderer) {
      return true;
    }
    return false;
  }

  function pruneAds(node, depth) {
    if (!node || typeof node !== "object" || depth > 14) return node;
    if (Array.isArray(node)) {
      var w = 0;
      for (var i = 0; i < node.length; i++) {
        var el = node[i];
        if (isAdItem(el)) continue;
        pruneAds(el, depth + 1);
        node[w++] = el;
      }
      if (w !== node.length) node.length = w;
      return node;
    }
    for (var k in AD_OBJECT_KEYS) {
      if (Object.prototype.hasOwnProperty.call(node, k)) {
        if (k === "adPlacements" || k === "playerAds" || k === "adSlots") {
          node[k] = [];
        } else {
          delete node[k];
        }
      }
    }
    if (
      node.auxiliaryUi &&
      node.auxiliaryUi.messageRenderers &&
      node.auxiliaryUi.messageRenderers.enforcementMessageViewModel
    ) {
      delete node.auxiliaryUi.messageRenderers.enforcementMessageViewModel;
    }
    var keys = Object.keys(node);
    for (var m = 0; m < keys.length; m++) {
      var key = keys[m];
      var val = node[key];
      if (val && typeof val === "object") {
        pruneAds(val, depth + 1);
      }
    }
    return node;
  }

  // 1a. Trap window.ytInitialPlayerResponse and window.ytInitialData before YouTube reads them.
  function trapGlobal(propName) {
    try {
      var cur = window[propName];
      if (cur && typeof cur === "object") pruneAds(cur, 0);
      Object.defineProperty(window, propName, {
        configurable: true,
        enumerable: true,
        get: function () { return cur; },
        set: function (v) {
          cur = (v && typeof v === "object") ? pruneAds(v, 0) : v;
        }
      });
    } catch (e) {}
  }
  trapGlobal("ytInitialPlayerResponse");
  trapGlobal("ytInitialData");

  // 1b. Fast-path JSON.parse pruner: skips non-ad payloads with zero overhead.
  var origParse = JSON.parse;
  try {
    JSON.parse = function (text, reviver) {
      var res = origParse.call(this, text, reviver);
      if (
        typeof text === "string" &&
        res &&
        typeof res === "object" &&
        (text.indexOf("adPlacements") !== -1 ||
          text.indexOf("playerAds") !== -1 ||
          text.indexOf("adSlots") !== -1 ||
          text.indexOf("adSlotRenderer") !== -1 ||
          text.indexOf("promotedSparkles") !== -1 ||
          text.indexOf("enforcementMessageViewModel") !== -1)
      ) {
        try { pruneAds(res, 0); } catch (e) {}
      }
      return res;
    };
  } catch (e) {}

  // 1c. fetch interceptor for YouTube InnerTube API calls.
  var API_PRUNE_RE = /\/youtubei\/v1\/(player|next|browse|search|reel\/reel_watch_sequence)\b/;
  var AD_BREAK_RE = /\/youtubei\/v1\/ad_break\b/;

  function urlFromFetchArg(input) {
    if (typeof input === "string") return input;
    if (input && typeof input.url === "string") return input.url;
    if (input && typeof input.href === "string") return input.href;
    return "";
  }

  try {
    var origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function (input, init) {
        var u = urlFromFetchArg(input);
        if (AD_BREAK_RE.test(u)) {
          return Promise.resolve(
            new Response("{}", {
              status: 200,
              headers: { "Content-Type": "application/json" }
            })
          );
        }
        var p = origFetch.apply(this, arguments);
        if (!API_PRUNE_RE.test(u)) return p;
        return p.then(function (resp) {
          try {
            var ct = (resp.headers && resp.headers.get("content-type")) || "";
            if (ct.indexOf("json") === -1) return resp;
            return resp.clone().text().then(function (txt) {
              if (
                txt.indexOf("adPlacements") === -1 &&
                txt.indexOf("playerAds") === -1 &&
                txt.indexOf("adSlots") === -1 &&
                txt.indexOf("adSlotRenderer") === -1 &&
                txt.indexOf("enforcementMessageViewModel") === -1 &&
                txt.indexOf("promotedSparkles") === -1
              ) {
                return resp;
              }
              var parsed = origParse(txt);
              pruneAds(parsed, 0);
              var headers = new Headers(resp.headers);
              headers.delete("content-length");
              headers.delete("content-encoding");
              var cleanResp = new Response(JSON.stringify(parsed), {
                status: resp.status,
                statusText: resp.statusText,
                headers: headers
              });
              try {
                if (resp.url) Object.defineProperty(cleanResp, "url", { value: resp.url });
              } catch (e) {}
              return cleanResp;
            }).catch(function () { return resp; });
          } catch (e) {
            return resp;
          }
        });
      };
    }
  } catch (e) {}

  // 1d. XMLHttpRequest interceptor for legacy/XHR player & ad_break requests.
  try {
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__ludiemUrl = typeof url === "string" ? url : String(url || "");
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var u = this.__ludiemUrl || "";
      if (AD_BREAK_RE.test(u)) {
        try {
          Object.defineProperty(this, "status", { value: 200 });
          Object.defineProperty(this, "readyState", { value: 4 });
          Object.defineProperty(this, "responseText", { value: "{}" });
          Object.defineProperty(this, "response", { value: "{}" });
          if (typeof this.onreadystatechange === "function") this.onreadystatechange();
          if (typeof this.onload === "function") this.onload();
          return;
        } catch (e) {}
      }
      if (API_PRUNE_RE.test(u)) {
        this.addEventListener("readystatechange", function () {
          if (this.readyState !== 4 || this.status !== 200) return;
          try {
            var raw = this.responseText;
            if (
              typeof raw === "string" &&
              (raw.indexOf("adPlacements") !== -1 ||
                raw.indexOf("playerAds") !== -1 ||
                raw.indexOf("adSlots") !== -1)
            ) {
              var obj = JSON.parse(raw);
              pruneAds(obj, 0);
              var clean = JSON.stringify(obj);
              Object.defineProperty(this, "responseText", { value: clean, configurable: true });
              Object.defineProperty(this, "response", { value: clean, configurable: true });
            }
          } catch (e) {}
        });
      }
      return origSend.apply(this, arguments);
    };
  } catch (e) {}

  // 2. Comprehensive CSS rules for display, feed, sidebar, masthead, Shorts & enforcement ads.
  var CSS_HIDE = [
    "ytd-display-ad-renderer",
    "ytd-promoted-sparkles-web-renderer",
    "ytd-promoted-sparkles-text-search-renderer",
    "ytd-promoted-video-renderer",
    "ytd-compact-promoted-video-renderer",
    "ytd-ad-slot-renderer",
    "ytd-in-feed-ad-layout-renderer",
    "ytd-banner-promo-renderer",
    "ytd-statement-banner-renderer",
    "ytd-action-companion-ad-renderer",
    "ytd-companion-slot-renderer",
    "ytd-player-legacy-desktop-watch-ads-renderer",
    "ytd-rich-item-renderer:has(ytd-ad-slot-renderer)",
    "ytd-rich-section-renderer:has(ytd-ad-slot-renderer)",
    "ytd-rich-section-renderer:has(ytd-statement-banner-renderer)",
    "ytd-reel-video-renderer:has(ytd-ad-slot-renderer)",
    "ytm-promoted-sparkles-web-renderer",
    "#player-ads",
    "#masthead-ad",
    "#panels ytd-engagement-panel-section-list-renderer[target-id='engagement-panel-ads']",
    ".ytp-ad-overlay-container",
    ".ytp-ad-text-overlay",
    ".ytp-ad-module .ytp-ad-image-overlay",
    ".ytp-featured-product",
    ".ytd-mealbar-promo-renderer",
    "ytd-enforcement-message-view-model",
    "tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)"
  ].join(",") + "{display:none!important}";

  function injectStyle() {
    try {
      if (document.getElementById("ludiem-yt-adblock-style")) return;
      var st = document.createElement("style");
      st.id = "ludiem-yt-adblock-style";
      st.textContent = CSS_HIDE;
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {}
  }

  // 3. Fast fallback skipper for server-side / dynamically injected in-stream ads.
  var adState = null;

  function dismissEnforcement() {
    try {
      var enf = document.querySelector("ytd-enforcement-message-view-model");
      if (!enf) return;
      var dlg = enf.closest("tp-yt-paper-dialog");
      if (dlg) dlg.remove();
      var bd = document.querySelector("tp-yt-iron-overlay-backdrop");
      if (bd) bd.remove();
      var v = document.querySelector(".html5-video-player video");
      if (v && v.paused) {
        try { v.play(); } catch (e) {}
      }
    } catch (e) {}
  }

  function skipAds() {
    try {
      dismissEnforcement();
      var adPlayer = document.querySelector(
        ".html5-video-player.ad-showing, .html5-video-player.ad-interrupting"
      );

      if (!adPlayer) {
        if (adState) {
          var prevVid = adState.video;
          if (prevVid) {
            try { prevVid.playbackRate = adState.rate; } catch (e) {}
            try { prevVid.muted = adState.muted; } catch (e) {}
          }
          adState = null;
        }
        return;
      }

      var video = adPlayer.querySelector("video");
      if (!video) return;
      if (!adState || adState.video !== video) {
        adState = { video: video, muted: !!video.muted, rate: video.playbackRate || 1 };
      }

      var skip = adPlayer.querySelector(
        ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-skip-ad-button-modern, .ytp-ad-skip-button-container button, [id^='skip-button'] button, .ytp-ad-skip-button-slot button"
      );
      if (skip) {
        try { skip.click(); } catch (e) {}
      }
      var closeOverlay = adPlayer.querySelector(".ytp-ad-overlay-close-button");
      if (closeOverlay) {
        try { closeOverlay.click(); } catch (e) {}
      }

      try { video.muted = true; } catch (e) {}
      try { video.playbackRate = 16; } catch (e) {}
      if (isFinite(video.duration) && video.duration > 0) {
        try { video.currentTime = Math.max(0, video.duration - 0.1); } catch (e) {}
      }
    } catch (e) {}
  }

  var tickQueued = false;
  function tick() {
    if (tickQueued) return;
    tickQueued = true;
    setTimeout(function () {
      tickQueued = false;
      injectStyle();
      skipAds();
    }, 100);
  }

  function boot() {
    injectStyle();
    try {
      var obs = new MutationObserver(tick);
      obs.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
    setInterval(skipAds, 150);
    skipAds();
  }

  if (document.documentElement) boot();
  else document.addEventListener("DOMContentLoaded", boot);
})();
