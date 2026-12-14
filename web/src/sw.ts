// @ts-nocheck
// Custom service worker: precaches the app shell (for offline/installable
// PWA support) and handles FCM push notifications while the app is in the
// background or closed. Not type-checked with the rest of the app because
// its ambient types (self, __WB_MANIFEST, ServiceWorkerGlobalScope) belong
// to a different lib ("webworker") than the main app ("dom").
import { initializeApp } from "firebase/app";
import { getMessaging, onBackgroundMessage } from "firebase/messaging/sw";
import { precacheAndRoute } from "workbox-precaching";
import { firebaseConfig } from "./lib/firebaseConfig";

precacheAndRoute(self.__WB_MANIFEST);

initializeApp(firebaseConfig);
const messaging = getMessaging();

// Data-only messages only (no top-level "notification" payload) — if a
// message carries a notification payload, the FCM SW SDK shows its own
// notification for it on top of whatever we show here, producing the
// duplicate iOS was seeing. With data-only messages, nothing but this
// handler ever calls showNotification, and it always calls it exactly
// once per push, which iOS requires.
onBackgroundMessage(messaging, (payload) => {
  const data = payload.data || {};
  const title = data.title || "Напомняне за задача";
  const body = data.body || "";
  // Fixed per (task, reminder offset): a retried/redelivered push for the
  // same reminder replaces the existing notification instead of stacking
  // a duplicate, while a different reminder for the same task (or a push
  // with no task) still shows as its own notification.
  const tag = data.taskId ? `task-${data.taskId}-${data.reminder || "default"}` : undefined;
  self.registration.showNotification(title, {
    body,
    icon: "/icons/icon-192.png",
    tag,
    data,
  });
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const taskId = event.notification.data?.taskId;
  const familyId = event.notification.data?.familyId;
  const targetUrl = taskId
    ? `/?task=${encodeURIComponent(taskId)}${familyId ? `&family=${encodeURIComponent(familyId)}` : ""}`
    : "/";

  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of allClients) {
        if ("navigate" in client && "focus" in client) {
          await client.navigate(targetUrl);
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })(),
  );
});
