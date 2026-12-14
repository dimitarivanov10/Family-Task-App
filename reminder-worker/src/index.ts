import type { Env } from "./env";
import { getAccessToken } from "./jwt";
import {
  runTasksQuery,
  listDevices,
  patchNextReminderAt,
  deleteDevice,
  ACTIVE_STATUSES,
  FINISHED_STATUSES,
  type DeviceDoc,
} from "./firestore";
import { sendPush } from "./fcm";
import { REMINDER_OFFSETS, findOffsetIndex, nextOffsetAfter } from "./offsets";

// Free plan: 50 subrequests per invocation. Stop starting new work once
// we're within a handful of that ceiling, leaving room for the PATCH
// that still needs to land for whatever task is mid-flight, and leave
// anything unprocessed for the next run (one minute later — the task is
// still due, so it isn't lost, just deferred).
const SAFE_REQUEST_BUDGET = 40;

function titleFor(taskTitle: string): string {
  return `Напомняне: ${taskTitle}`;
}

function bodyFor(label: string): string {
  switch (label) {
    case "5h":
      return "Остават 5 часа до крайния срок.";
    case "1h":
      return "Остава 1 час до крайния срок.";
    case "30m":
      return "Остават 30 минути до крайния срок.";
    case "10m":
      return "Остават 10 минути до крайния срок.";
    default:
      return "Наближава крайният срок.";
  }
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(run(env));
  },

  // Lets `wrangler dev --test-scheduled` trigger a run over HTTP for
  // local testing (see README.md) — not used in production, where only
  // the cron trigger invokes this worker.
  async fetch(_request: Request, env: Env): Promise<Response> {
    return new Response("reminder-worker: use the scheduled handler (see README.md)", { status: 200 });
  },
};

async function run(env: Env): Promise<void> {
  let requestCount = 0;
  const budgetExhausted = () => requestCount >= SAFE_REQUEST_BUDGET;

  let accessToken: string;
  try {
    accessToken = await getAccessToken(env.FIREBASE_SERVICE_ACCOUNT);
  } catch (err) {
    console.error("[worker] неуспешно получаване на Google access token:", err);
    return;
  }

  const now = Date.now();
  let docs;
  try {
    docs = await runTasksQuery(accessToken, env.FIREBASE_PROJECT_ID, now);
    requestCount++;
  } catch (err) {
    console.error("[worker] неуспешна Firestore заявка:", err);
    return;
  }

  console.log(`[worker] намерени ${docs.length} задачи с настъпил срок за напомняне`);

  // Avoid listing the same uid's devices twice if they're assignee on
  // more than one due task in the same run.
  const deviceCache = new Map<string, DeviceDoc[]>();

  for (const { familyId, taskId, task } of docs) {
    if (budgetExhausted()) {
      console.warn("[worker] лимитът на заявки за това изпълнение е достигнат — останалите задачи ще се обработят при следващото.");
      break;
    }

    if (task.nextReminderAt == null) continue;

    if (ACTIVE_STATUSES.includes(task.status)) {
      // Normal case — falls through to the reminder logic below.
    } else if (FINISHED_STATUSES.includes(task.status)) {
      // Defense-in-depth: the Firestore query already filters to
      // pending/seen/accepted server-side (see firestore.ts), so this
      // should never actually trigger. If it ever does — a race with a
      // status change, or the server-side filter behaving unexpectedly
      // — clean the task up instead of just skipping it: nextReminderAt
      // can't be cleared by the browser client anymore (firestore.rules
      // locks it after creation), so without this a finished task could
      // otherwise sit there occupying a slot in every future run's
      // 40-task limit forever.
      try {
        await patchNextReminderAt(accessToken, env.FIREBASE_PROJECT_ID, familyId, taskId, null);
        requestCount++;
        console.warn(`[worker] задача ${taskId}: статус "${task.status}" е завършен, nextReminderAt изчистен`);
      } catch (err) {
        console.error(`[worker] неуспешно изчистване на nextReminderAt за завършена задача ${taskId}:`, err);
      }
      continue;
    } else {
      // A status this worker doesn't recognize at all — e.g. the app
      // added a new one that ACTIVE_STATUSES/FINISHED_STATUSES haven't
      // been updated for yet. Never guess: just skip and log, so an
      // unrecognized state can't accidentally get its nextReminderAt
      // wiped (or, just as bad, get reminders sent for it).
      console.warn(`[worker] задача ${taskId}: непознат статус "${task.status}", пропуска се без промяна`);
      continue;
    }

    const firedIndex = findOffsetIndex(task.deadline, task.nextReminderAt);
    if (firedIndex === -1) {
      console.warn(`[worker] задача ${taskId}: nextReminderAt не отговаря на познат интервал, пропуска се`);
      continue;
    }
    const label = REMINDER_OFFSETS[firedIndex].label;

    for (const uid of task.assignees) {
      if (budgetExhausted()) break;

      let devices = deviceCache.get(uid);
      if (!devices) {
        try {
          devices = await listDevices(accessToken, env.FIREBASE_PROJECT_ID, uid);
        } catch (err) {
          console.error(`[worker] неуспешно четене на устройства за потребител:`, err);
          devices = [];
        }
        requestCount++;
        deviceCache.set(uid, devices);
      }

      for (const device of devices) {
        if (budgetExhausted()) break;

        const result = await sendPush(accessToken, env.FIREBASE_PROJECT_ID, device.token, {
          title: titleFor(task.title),
          body: bodyFor(label),
          taskId,
          familyId,
          reminder: label,
        });
        requestCount++;

        if (!result.ok && result.unregistered) {
          try {
            await deleteDevice(accessToken, env.FIREBASE_PROJECT_ID, uid, device.deviceId);
            requestCount++;
            console.log(`[worker] изтрито невалидно устройство (token не е регистриран)`);
          } catch (err) {
            console.error(`[worker] неуспешно изтриване на невалидно устройство:`, err);
          }
        }
      }
    }

    if (budgetExhausted()) break;

    const next = nextOffsetAfter(task.deadline, now, firedIndex);
    try {
      await patchNextReminderAt(accessToken, env.FIREBASE_PROJECT_ID, familyId, taskId, next ? next.atMs : null);
      requestCount++;
      console.log(`[worker] задача ${taskId}: изпратено напомняне "${label}", следващо: ${next ? next.label : "няма"}`);
    } catch (err) {
      console.error(`[worker] неуспешно обновяване на nextReminderAt за задача ${taskId}:`, err);
    }
  }

  console.log(`[worker] завършено — заявки, използвани в това изпълнение: ${requestCount}`);
}
