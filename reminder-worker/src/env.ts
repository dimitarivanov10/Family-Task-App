export interface Env {
  FIREBASE_PROJECT_ID: string;
  // The full service account JSON key, as a string (set via
  // `wrangler secret put FIREBASE_SERVICE_ACCOUNT`). Never logged.
  FIREBASE_SERVICE_ACCOUNT: string;
}
