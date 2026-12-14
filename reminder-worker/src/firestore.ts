// Minimal Firestore REST client — no firebase-admin, per the no-SDK
// constraint. Only the handful of calls this worker actually needs.

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreDocument {
  name: string;
  fields?: Record<string, FirestoreValue>;
}

function decodeValue(value: FirestoreValue | undefined): unknown {
  if (!value) return undefined;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return new Date(value.timestampValue).getTime();
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values ?? []).map(decodeValue);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields ?? {});
  return undefined;
}

function decodeFields(fields: Record<string, FirestoreValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] = decodeValue(value);
  }
  return out;
}

function documentsBase(projectId: string): string {
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
}

function authHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}` };
}

// There is no `familyId` field stored on a task document — tasks live at
// families/{familyId}/tasks/{taskId}, so familyId only exists as a path
// segment. A collection-group query only gives us the full document
// path (`document.name`), so we recover it from there.
function parseTaskPath(name: string): { familyId: string; taskId: string } {
  const parts = name.split("/");
  const familiesIdx = parts.lastIndexOf("families");
  const tasksIdx = parts.lastIndexOf("tasks");
  return { familyId: parts[familiesIdx + 1], taskId: parts[tasksIdx + 1] };
}

export interface TaskDoc {
  familyId: string;
  taskId: string;
  task: {
    title: string;
    deadline: number;
    nextReminderAt: number | null;
    assignees: string[];
    status: string;
  };
}

// Collection-group query over every family's `tasks` subcollection.
// Filters to the three "in progress" statuses and nextReminderAt <= now,
// ordered by nextReminderAt, capped at 40 — matches the deployed
// composite index (status ASC, nextReminderAt ASC) in
// firestore.indexes.json, so no new index is needed.
//
// Deliberately broader than "skip only done": verified/archived/
// cancelled/declined tasks are excluded too, not just done ones. Once a
// task leaves pending/seen/accepted there's nothing left to remind
// anyone about, and nextReminderAt can no longer be cleared by the
// browser client (firestore.rules locks it after creation) — without
// this, a long-finished task would otherwise get "reminded" forever.
export const ACTIVE_STATUSES = ["pending", "seen", "accepted"];

// Keep in sync by hand with web/src/types.ts's TaskStatus union — that's
// the authority on which statuses exist. Together, ACTIVE_STATUSES and
// FINISHED_STATUSES must cover every value in that union; any status
// that's in neither (e.g. a new one added to the app but not yet taught
// to this worker) is treated as unknown and only skipped+logged in
// index.ts, never cleaned up — see the comment there for why.
export const FINISHED_STATUSES = ["done", "declined", "verified", "archived", "cancelled"];

export async function runTasksQuery(
  accessToken: string,
  projectId: string,
  nowMs: number,
): Promise<TaskDoc[]> {
  const response = await fetch(`${documentsBase(projectId)}:runQuery`, {
    method: "POST",
    headers: { ...authHeaders(accessToken), "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "tasks", allDescendants: true }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: "status" },
                  op: "IN",
                  value: { arrayValue: { values: ACTIVE_STATUSES.map((s) => ({ stringValue: s })) } },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: "nextReminderAt" },
                  op: "LESS_THAN_OR_EQUAL",
                  value: { timestampValue: new Date(nowMs).toISOString() },
                },
              },
            ],
          },
        },
        orderBy: [{ field: { fieldPath: "nextReminderAt" }, direction: "ASCENDING" }],
        limit: 40,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`runQuery неуспешен (${response.status}): ${(await response.text()).slice(0, 300)}`);
  }

  const rows = (await response.json()) as { document?: FirestoreDocument }[];
  const out: TaskDoc[] = [];
  for (const row of rows) {
    if (!row.document) continue;
    const { familyId, taskId } = parseTaskPath(row.document.name);
    const fields = decodeFields(row.document.fields ?? {});
    const status = typeof fields.status === "string" ? fields.status : "";
    // Finished-status rows aren't dropped here even though the query
    // above already filters them out server-side — they're returned
    // with their real status so the caller can clean up nextReminderAt
    // on them (see index.ts) instead of silently skipping them, as a
    // defense-in-depth measure in case that server-side filter is ever
    // looser than intended.

    out.push({
      familyId,
      taskId,
      task: {
        title: typeof fields.title === "string" ? fields.title : "",
        deadline: typeof fields.deadline === "number" ? fields.deadline : 0,
        nextReminderAt: typeof fields.nextReminderAt === "number" ? fields.nextReminderAt : null,
        assignees: Array.isArray(fields.assignees) ? (fields.assignees as string[]) : [],
        status,
      },
    });
  }
  return out;
}

export interface DeviceDoc {
  deviceId: string;
  token: string;
}

export async function listDevices(accessToken: string, projectId: string, uid: string): Promise<DeviceDoc[]> {
  const response = await fetch(`${documentsBase(projectId)}/users/${uid}/devices`, {
    headers: authHeaders(accessToken),
  });
  if (!response.ok) {
    throw new Error(`listDevices неуспешен (${response.status}): ${(await response.text()).slice(0, 300)}`);
  }
  const body = (await response.json()) as { documents?: FirestoreDocument[] };
  const out: DeviceDoc[] = [];
  for (const docu of body.documents ?? []) {
    const fields = decodeFields(docu.fields ?? {});
    const token = fields.fcmToken;
    if (typeof token === "string") {
      out.push({ deviceId: docu.name.split("/").pop()!, token });
    }
  }
  return out;
}

// Surgical by design: only ever touches the single nextReminderAt field,
// via an explicit update mask, exactly as asked — this worker never
// writes anything else back to a task.
export async function patchNextReminderAt(
  accessToken: string,
  projectId: string,
  familyId: string,
  taskId: string,
  nextReminderAtMs: number | null,
): Promise<void> {
  const value: FirestoreValue =
    nextReminderAtMs == null ? { nullValue: null } : { timestampValue: new Date(nextReminderAtMs).toISOString() };

  const response = await fetch(
    `${documentsBase(projectId)}/families/${familyId}/tasks/${taskId}?updateMask.fieldPaths=nextReminderAt`,
    {
      method: "PATCH",
      headers: { ...authHeaders(accessToken), "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { nextReminderAt: value } }),
    },
  );
  if (!response.ok) {
    throw new Error(`PATCH неуспешен (${response.status}): ${(await response.text()).slice(0, 300)}`);
  }
}

export async function deleteDevice(
  accessToken: string,
  projectId: string,
  uid: string,
  deviceId: string,
): Promise<void> {
  const response = await fetch(`${documentsBase(projectId)}/users/${uid}/devices/${deviceId}`, {
    method: "DELETE",
    headers: authHeaders(accessToken),
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`DELETE неуспешен (${response.status}): ${(await response.text()).slice(0, 300)}`);
  }
}
