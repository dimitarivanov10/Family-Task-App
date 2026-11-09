import { useMemo, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useFamily } from "../context/FamilyContext";
import { useTasks } from "../context/TaskContext";
import { useLatestTaskEvents } from "../hooks/useLatestTaskEvents";
import { formatDateTime } from "../lib/format";
import type { HistoryEvent } from "../types";

// "seen" is auto-triggered and not worth a notification; "archived" is a
// mechanical cleanup step that may even be triggered by the viewer's own
// client (see TaskContext's lazy archive sweep), not another person's
// action.
const SKIP_TYPES = new Set(["seen", "archived"]);

function notificationText(event: HistoryEvent, actorName: string): string {
  switch (event.type) {
    case "created":
      return `${actorName} ви зададе нова задача`;
    case "accepted":
      return `${actorName} прие задачата`;
    case "status_changed": {
      const to = (event.meta as { to?: string } | undefined)?.to;
      if (to === "done") return `${actorName} завърши задачата`;
      if (to === "accepted") return `${actorName} отвори отново задачата`;
      return `${actorName} промени статуса на задачата`;
    }
    case "declined":
      return `${actorName} отказа задачата`;
    case "deadline_proposed":
      return `${actorName} предложи нов срок`;
    case "deadline_accepted":
      return `${actorName} прие новия срок`;
    case "deadline_rejected":
      return `${actorName} отхвърли предложения срок`;
    case "verified":
      return `${actorName} провери задачата`;
    case "cancelled":
      return `${actorName} отмени задачата`;
    default:
      return `${actorName} направи промяна по задачата`;
  }
}

function BellIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4">
      <path
        d="M10 3.5c-2.2 0-4 1.8-4 4v2.3c0 .5-.2 1-.5 1.4l-.8 1a1 1 0 0 0 .8 1.6h9c.8 0 1.2-.9.8-1.6l-.8-1a2.2 2.2 0 0 1-.5-1.4V7.5c0-2.2-1.8-4-4-4Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M8.5 16a1.5 1.5 0 0 0 3 0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

interface NotificationItem {
  taskId: string;
  taskTitle: string;
  text: string;
  atMs: number;
  atLabel: string;
}

// A personal feed of recent events on tasks the user is involved with,
// built from each task's already-public lastHistoryEventId doc (see
// useLatestTaskEvents) — no new Firestore rules needed. "Read" state is
// a per-device localStorage cursor, not synced to Firestore: this is an
// in-app convenience, not another tamper-proof record.
export default function NotificationsBell({ onOpenTask }: { onOpenTask: (taskId: string) => void }) {
  const { user } = useAuth();
  const { activeFamily } = useFamily();
  const { tasks } = useTasks();
  const events = useLatestTaskEvents(activeFamily?.id, tasks);

  const storageKey = `familyTaskApp.notificationsSeenAt.${activeFamily?.id ?? "none"}.${user?.uid ?? "anon"}`;
  const [lastSeenAt, setLastSeenAt] = useState<number>(() => Number(localStorage.getItem(storageKey)) || 0);
  const [open, setOpen] = useState(false);
  const openedAtRef = useRef(lastSeenAt);

  const notifications: NotificationItem[] = useMemo(() => {
    if (!user) return [];
    const items: NotificationItem[] = [];
    for (const task of tasks) {
      const event = events[task.id];
      if (!event || event.byUid === user.uid || SKIP_TYPES.has(event.type)) continue;
      const actorName = activeFamily?.memberNames[event.byUid] ?? event.byUid;
      items.push({
        taskId: task.id,
        taskTitle: task.title,
        text: notificationText(event, actorName),
        atMs: event.at.toMillis(),
        atLabel: formatDateTime(event.at),
      });
    }
    return items.sort((a, b) => b.atMs - a.atMs).slice(0, 20);
  }, [tasks, events, user, activeFamily]);

  const unreadCount = notifications.filter((n) => n.atMs > lastSeenAt).length;

  function close() {
    setOpen(false);
    const now = Date.now();
    localStorage.setItem(storageKey, String(now));
    setLastSeenAt(now);
  }

  function toggle() {
    if (open) {
      close();
    } else {
      openedAtRef.current = lastSeenAt;
      setOpen(true);
    }
  }

  if (!activeFamily) return null;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggle}
        className="relative inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-ink-dim ring-1 ring-edge transition hover:text-ink"
      >
        <BellIcon />
        Известия
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose px-1 text-[10px] font-semibold text-bg">
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={close} />
          <div className="absolute left-1/2 z-20 mt-2 w-72 -translate-x-1/2 rounded-2xl bg-surface p-3 text-left shadow-xl shadow-black/30 ring-1 ring-edge/60">
            <h3 className="px-1 text-xs font-semibold uppercase tracking-wide text-ink-faint">Известия</h3>
            {notifications.length === 0 ? (
              <p className="mt-2 px-1 text-sm text-ink-dim">Няма нови известия.</p>
            ) : (
              <ul className="mt-2 max-h-80 space-y-1 overflow-y-auto">
                {notifications.map((n, i) => {
                  const isNew = n.atMs > openedAtRef.current;
                  return (
                    <li key={`${n.taskId}-${n.atMs}-${i}`}>
                      <button
                        type="button"
                        onClick={() => {
                          close();
                          onOpenTask(n.taskId);
                        }}
                        className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left hover:bg-surface-2"
                      >
                        <span
                          className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${isNew ? "bg-accent" : "bg-transparent"}`}
                        />
                        <span className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-ink">{n.text}</p>
                          <p className="truncate text-xs text-ink-faint">
                            {n.taskTitle} · {n.atLabel}
                          </p>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
