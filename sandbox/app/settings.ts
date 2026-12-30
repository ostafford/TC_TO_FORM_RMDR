/** The sandbox's made-up Deployment: every setting the app gets, and nobody's real one. */
export const SETTINGS = {
  CT_API_KEY: "sandbox-api-key",
  CT_WEBHOOK_SECRET: "sandbox-webhook-secret",
  COMPLIANCE_FORM_ID: "9001",
  SHIFT_DATE_QUESTION_ID: "",
  WHERE_TO_FIND: "the Forms tab in the Connecteam app",
  GRACE_PERIOD_MINUTES: "30",
  ESCALATION_DELAY_MINUTES: "240",
  QUIET_HOURS_ENABLED: "true",
  TIME_ZONE: "Australia/Brisbane",
  EXCLUDED_ADMIN_IDS: "",
  REMINDER_TASK_ENABLED: "false",
  TASK_BOARD_ID: "",
  CT_PUBLISHER_ID: "4242",
  CT_PUBLISHER_NAME: "Sandbox",
  ALERTS_CHANNEL_ID: "sandbox-alerts",
};

/** Each database binding and its id in ./wrangler.jsonc. */
export const DATABASES = { DB: "sandbox-only" };

/** What the pretend Connecteam in ./worker.ts holds: the messages sent and the Compliance Form submissions. GET reads it, and PUT adds it to a new one. */
export const CONNECTEAM_PATH = "/sandbox/connecteam";

/** Where the story has someone send the Compliance Form to the pretend Connecteam, in ./worker.ts. */
export const SUBMIT_PATH = "/sandbox/submit";
