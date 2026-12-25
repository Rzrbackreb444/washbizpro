/** Registers the offline fallback so a store's page can be installed as an app. */
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {
    /* the site works the same without it */
  });
}
