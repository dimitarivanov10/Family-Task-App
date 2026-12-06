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

onBackgroundMessage(messaging, (payload) => {
  const title = payload.notification?.title || "Напомняне за задача";
  const body = payload.notification?.body || "";
  self.registration.showNotification(title, {
    body,
    icon: "/icons/icon-192.png",
    data: payload.data,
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
