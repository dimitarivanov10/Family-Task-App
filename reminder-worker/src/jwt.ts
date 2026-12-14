// Google OAuth2 service-account ("JWT bearer") token exchange, built
// entirely on fetch + Web Crypto — no googleapis/google-auth-library/
// firebase-admin, per the no-SDK constraint.

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

// Module-scope: survives across invocations within the same warm
// Cloudflare isolate, which a once-a-minute cron keeps warm in practice.
// Not guaranteed forever, but that's fine — a cold isolate just re-mints
// one, well within the free plan's request budget.
let cached: CachedToken | null = null;

// Real Google tokens live 1h; caching for 50 min leaves margin so we
// never hand out one that expires mid-run.
const CACHE_TTL_MS = 50 * 60 * 1000;
const SCOPES = "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging";

function base64urlFromBytes(bytes: ArrayBuffer | Uint8Array): string {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const byte of buf) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlFromString(s: string): string {
  return base64urlFromBytes(new TextEncoder().encode(s));
}

function pemPrivateKeyToArrayBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function signJwt(serviceAccount: ServiceAccount): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: serviceAccount.client_email,
    scope: SCOPES,
    aud: "https://oauth2.googleapis.com/token",
    iat: nowSec,
    exp: nowSec + 3600,
  };
  const signingInput = `${base64urlFromString(JSON.stringify(header))}.${base64urlFromString(JSON.stringify(claims))}`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemPrivateKeyToArrayBuffer(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64urlFromBytes(signature)}`;
}

// Returns a cached access token if it's still fresh, otherwise signs a
// fresh JWT and exchanges it at Google's token endpoint. Never logs the
// service account, the JWT, or the returned token.
export async function getAccessToken(serviceAccountJson: string): Promise<string> {
  if (cached && Date.now() < cached.expiresAt) {
    return cached.accessToken;
  }

  const serviceAccount = JSON.parse(serviceAccountJson) as ServiceAccount;
  const jwt = await signJwt(serviceAccount);

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  if (!response.ok) {
    throw new Error(`OAuth2 token заявката е неуспешна (${response.status})`);
  }

  const body = (await response.json()) as { access_token: string };
  cached = { accessToken: body.access_token, expiresAt: Date.now() + CACHE_TTL_MS };
  return cached.accessToken;
}
