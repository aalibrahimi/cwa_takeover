// The phone app's service worker. It does one job: show a notification when the site pushes one, and open
// the app at the right place when it is tapped. It caches nothing, so the app is always the live version.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = { title: "Takeover", body: "", url: "/app", tag: undefined };
  try {
    message = { ...message, ...event.data.json() };
  } catch (e) {
    // A push with no readable body still shows something, so the phone does not penalise silent pushes.
  }
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body || "",
      tag: message.tag,
      icon: "/app-icons/icon-192.png",
      badge: "/app-icons/icon-192.png",
      data: { url: message.url || "/app" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/app";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      // Reuse the app if it is already open; otherwise open it.
      for (const w of windows) {
        if (new URL(w.url).pathname.startsWith("/app")) {
          w.navigate(url);
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
