import { useEffect, useRef, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { useAuth } from "../context/AuthContext";
import { db } from "../lib/firebase";
import {
  enablePushNotifications,
  getOrCreateDeviceId,
  isIosNonStandalone,
  type PushRegistrationStep,
} from "../lib/messaging";
import { getErrorMessage } from "../lib/errors";

const STEP_LABELS: Record<PushRegistrationStep, string> = {
  permission: "Искане на разрешение за известия…",
  "service-worker": "Проверка на service worker…",
  token: "Извличане на токен за известия…",
  firestore: "Запазване на устройството в профила ви…",
};

export default function NotificationsBanner() {
  const { user } = useAuth();
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  // null = still checking whether this device already has a confirmed
  // registration doc. Browser permission alone doesn't prove the
  // Firestore write ever succeeded (see enablePushNotifications' step
  // logging in the console) — only this read does.
  const [registered, setRegistered] = useState<boolean | null>(null);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoTriedRef = useRef(false);

  useEffect(() => {
    if (typeof Notification === "undefined") {
      setPermission("unsupported");
      return;
    }
    setPermission(Notification.permission);
  }, []);

  useEffect(() => {
    if (!user) {
      setRegistered(null);
      return;
    }
    const deviceId = getOrCreateDeviceId();
    return onSnapshot(
      doc(db, "users", user.uid, "devices", deviceId),
      (snap) => setRegistered(snap.exists()),
      (err) => {
        console.error("[push] неуспешна проверка на регистрацията на устройството:", err);
        setRegistered(false);
      },
    );
  }, [user]);

  async function handleEnable() {
    if (!user) return;
    setBusy(true);
    setError(null);
    setStatusText(null);
    try {
      const result = await enablePushNotifications(user.uid, (step) => setStatusText(STEP_LABELS[step]));
      if (result === "unsupported") {
        setPermission("unsupported");
      } else {
        setPermission(Notification.permission);
        if (result === "denied") {
          setStatusText(null);
          setError("Разрешението за известия е отказано в браузъра.");
        } else {
          setStatusText("Известията са включени за това устройство.");
        }
      }
    } catch (err) {
      console.error("[push] неуспешно включване на известията:", err);
      setStatusText(null);
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // Permission already granted at the browser level but no confirmed
  // device doc for this account+device — most likely a silent failure
  // from an earlier attempt (wrong uid, a rules mismatch, a token-fetch
  // error, ...). Retry once automatically on load instead of requiring a
  // manual click the user has no reason to think is still needed.
  useEffect(() => {
    if (permission === "granted" && registered === false && !autoTriedRef.current) {
      autoTriedRef.current = true;
      void handleEnable();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permission, registered]);

  if (!user || permission === "unsupported") {
    return null;
  }

  if (isIosNonStandalone()) {
    return (
      <div className="bg-accent-soft px-4 py-2 text-center text-sm text-accent">
        На iPhone известията работят само след добавяне на приложението към
        началния екран: Споделяне → „Добавяне към началния екран“, след
        което отворете го оттам.
      </div>
    );
  }

  const confirmedRegistered = permission === "granted" && registered === true;
  const stillChecking = permission === "granted" && registered === null;

  if ((confirmedRegistered || stillChecking) && !busy && !error) {
    return null;
  }

  return (
    <div className="bg-accent-soft px-4 py-2 text-sm text-accent">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
        <span>{statusText ?? "Включете известията, за да получавате напомняния за крайни срокове."}</span>
        <button
          type="button"
          onClick={() => void handleEnable()}
          disabled={busy}
          className="shrink-0 rounded-full bg-accent px-3 py-1 font-semibold text-bg hover:bg-accent-strong disabled:opacity-60"
        >
          {busy ? "…" : "Включи"}
        </button>
      </div>
      {error && <p className="mx-auto mt-1 max-w-5xl text-xs text-rose">{error}</p>}
    </div>
  );
}
