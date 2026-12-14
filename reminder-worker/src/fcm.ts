export interface PushResult {
  ok: boolean;
  status: number;
  unregistered: boolean;
}

// Data-only message: no top-level "notification" field. If one were
// present, the FCM SW SDK would show its own notification for it on top
// of the one web/src/sw.ts's onBackgroundMessage shows — that's exactly
// what caused duplicate notifications on iOS (see README.md). Every
// field the client needs is under `data`, matching what sw.ts reads.
export async function sendPush(
  accessToken: string,
  projectId: string,
  token: string,
  data: Record<string, string>,
): Promise<PushResult> {
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: {
        token,
        data,
        webpush: {
          headers: {
            Urgency: "high",
            TTL: "3600",
          },
        },
      },
    }),
  });

  if (response.ok) {
    return { ok: true, status: response.status, unregistered: false };
  }

  const bodyText = await response.text();
  const unregistered = response.status === 404 || /UNREGISTERED/.test(bodyText);
  console.error(`[fcm] изпращането е неуспешно (${response.status})`);
  return { ok: false, status: response.status, unregistered };
}
