/**
 * sw.js - PWA 离线缓存服务（v2.0）
 * 策略：
 * - 核心 HTML / CSS / JS 采用 Network-First（联网永远秒同步最新迭代，断网无缝走离线缓存）
 * - 大体积离线解析库 vendor/* 与图标采用 Cache-First（加载飞快、零重复耗流量）
 */
const CACHE_NAME = "sprint-quiz-studio-v3.2";

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css?v=3.2",
  "./js/store.js?v=3.2",
  "./js/parser.js?v=3.2",
  "./js/ai.js?v=3.2",
  "./js/exporter.js?v=3.2",
  "./js/app.js?v=3.2",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./banks/manifest.json",
  "./banks/diagnostics.json",
  "./banks/preventive.json",
  "./banks/history.json",
  "./banks/chemistry.json"
];

const VENDOR_ASSETS = [
  "./vendor/mammoth.browser.min.js",
  "./vendor/xlsx.full.min.js",
  "./vendor/pdf.min.js",
  "./vendor/pdf.worker.min.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll([...CORE_ASSETS, ...VENDOR_ASSETS])).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // 不拦截外部 AI API 请求
  if (url.origin !== self.location.origin) return;

  const isVendorOrIcon =
    url.pathname.includes("/vendor/") ||
    url.pathname.includes("/icons/") ||
    url.pathname.includes("/images/");

  if (isVendorOrIcon) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  // 核心页面与脚本：优先走网络拿到最新代码，离线时自动回退缓存
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match("./index.html")))
  );
});
