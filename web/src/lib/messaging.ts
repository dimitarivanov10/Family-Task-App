import { getToken, onMessage } from "firebase/messaging";
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { db, getMessagingInstance } from "./firebase";
import { getErrorMessage } from "./errors";

const DEVICE_ID_KEY = "familyTaskApp.deviceId";

export function getOrCreateDeviceId(): string {
  let deviceId = localStorage.getItem(DEVICE_ID_KEY);
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    localStorage.setItem(DEVICE_ID_KEY, deviceId);
  }
  return deviceId;
}

// One label per step enablePushNotifications goes through, so the UI can
// show live progress instead of a single opaque "working…" spinner — see
// the step-by-step console.log calls below for the matching debug trail.
export type PushRegistrationStep = "permission" | "service-worker" | "token" | "firestore";

// iOS only delivers web push to a PWA added to the home screen — never to
// a tab open in regular Safari, even with permission granted.
export function isIosNonStandalone(): boolean {
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  return isIos && !isStandalone;
}

export async function enablePushNotifications(
  uid: string,
  onStep?: (step: PushRegistrationStep) => void,
): Promise<"granted" | "denied" | "unsupported"> {
  const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;
  if (!vapidKey) {
    throw new Error(
      "Липсва VAPID ключ (VITE_FIREBASE_VAPID_KEY в .env) — известията не могат да се регистрират.",
    );
  }

  const messaging = await getMessagingInstance();
  if (!messaging) {
    console.warn("[push] Firebase Messaging не се поддържа в този браузър.");
    return "unsupported";
  }

  onStep?.("permission");
  const permission = await Notification.requestPermission();
  console.log("[push] резултат от заявката за разрешение:", permission);
  if (permission !== "granted") {
    return "denied";
  }

  onStep?.("service-worker");
  const registration = await navigator.serviceWorker.ready;
  console.log("[push] service worker е готов, scope:", registration.scope);

  onStep?.("token");
  let token: string | null;
  try {
    token = await getToken(messaging, {
      vapidKey,
      serviceWorkerRegistration: registration,
    });
  } catch (err) {
    console.error("[push] неуспешно извличане на FCM токен:", err);
    throw new Error("Неуспешно извличане на токен за известия: " + getErrorMessage(err));
  }
  console.log("[push] токен получен:", token != null);
  if (!token) {
    return "denied";
  }

  onStep?.("firestore");
  const deviceId = getOrCreateDeviceId();
  const devicePath = `users/${uid}/devices/${deviceId}`;
  console.log("[push] текущ uid:", uid, "| записва се в:", devicePath);
  try {
    await setDoc(doc(db, "users", uid, "devices", deviceId), {
      fcmToken: token,
      updatedAt: serverTimestamp(),
      userAgent: navigator.userAgent,
    });
    console.log("[push] устройството е записано успешно в", devicePath);
  } catch (err) {
    console.error("[push] неуспешен запис във Firestore на", devicePath, err);
    throw new Error("Неуспешен запис на устройството: " + getErrorMessage(err));
  }

  return "granted";
}

export async function listenForForegroundMessages(
  onNotification: (title: string, body: string) => void,
): Promise<() => void> {
  const messaging = await getMessagingInstance();
  if (!messaging) {
    return () => {};
  }
  return onMessage(messaging, (payload) => {
    // Data-only messages (see sw.ts) carry title/body under `data`, not
    // `notification` — there is no `notification` field anymore.
    onNotification(payload.data?.title ?? "Напомняне", payload.data?.body ?? "");
  });
}
