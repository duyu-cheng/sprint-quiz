/**
 * sw.js - PWA 极速秒开离线缓存服务（v4.4）
 * 策略：
 * - 核心 HTML / CSS / JS 采用 Stale-While-Revalidate：每次打开 0.1s 秒读本机缓存，同时后台静默拉取新版
 * - 大体积离线解析库 vendor/* 不在首屏预下载，按需导题时懒加载并永久缓存（首屏瘦身 80%+）
 * - 图标与题库数据采用 Cache-First（断网/电梯/地铁也能秒开刷题）
 */
const CACHE_NAME = "nuan-deng-v4.20";

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css?v=4.20",
  "./js/store.js?v=4.20",
  "./js/parser.js?v=4.20",
  "./js/ai.js?v=4.20",
  "./js/exporter.js?v=4.20",
  "./js/sync.js?v=4.20",
  "./js/app.js?v=4.20",
  "./icons/favicon.png?v=4.20",
  "./icons/icon-192.png?v=4.20"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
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
  // 不拦截外部 AI API 请求及热更新清单
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/ota-manifest.json") || url.pathname.endsWith("/bundled-manifest.json")) return;

  const isStaticAsset =
    url.pathname.includes("/vendor/") ||
    url.pathname.includes("/icons/") ||
    url.pathname.includes("/images/") ||
    (url.pathname.includes("/banks/") && !url.pathname.endsWith("manifest.json"));

  // 大体积懒加载库、图标与题库包：Cache-First（命中即 0ms 返回）
  if (isStaticAsset) {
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

  // 核心页面、脚本与目录：Stale-While-Revalidate（有缓存立即秒开，后台静默刷新）
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req, { ignoreSearch: req.mode === "navigate" }).then((cached) => {
        const netPromise = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(netPromise);
          return cached;
        }
        return netPromise.then((res) => res || cache.match("./index.html"));
      })
    )
  );
});
