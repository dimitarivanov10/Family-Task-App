import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../lib/firebase";
import type { HistoryEvent, Task } from "../types";

// For the notification bell: the most recent history event of each task,
// kept live. Reads a single fixed doc per task (task.lastHistoryEventId),
// never a list query, so it's covered by the same isTaskViewer rule that
// already allows reading any history doc of a task the caller can see —
// no new Firestore rules needed.
export function useLatestTaskEvents(
  familyId: string | undefined,
  tasks: Task[],
): Record<string, HistoryEvent> {
  const [events, setEvents] = useState<Record<string, HistoryEvent>>({});

  // Keyed by `${taskId}:${lastHistoryEventId}` so this only re-subscribes
  // when a task's latest event actually changes, not on every unrelated
  // task-list update.
  const key = tasks.map((t) => `${t.id}:${t.lastHistoryEventId}`).join(",");

  useEffect(() => {
    if (!familyId || tasks.length === 0) {
      setEvents({});
      return;
    }

    const unsubscribes = tasks.map((task) =>
      onSnapshot(
        doc(db, "families", familyId, "tasks", task.id, "history", task.lastHistoryEventId),
        (snap) => {
          if (!snap.exists()) return;
          setEvents((prev) => ({
            ...prev,
            [task.id]: { id: snap.id, ...snap.data() } as HistoryEvent,
          }));
        },
        (err) => {
          console.error("Грешка при зареждане на известие за задача:", task.id, err);
        },
      ),
    );

    return () => unsubscribes.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [familyId, key]);

  return events;
}
