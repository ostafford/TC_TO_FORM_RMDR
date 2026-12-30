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

/** Where the story reads the messages sent, from ./worker.ts. */
export const MESSAGES_PATH = "/sandbox/messages";

/** Mia's direct manager, and not an Admin. */
export const SAM = { userId: 30, firstName: "Sam", lastName: "Sample" };
export const MIA = { userId: 501, firstName: "Mia", lastName: "Example", directManager: SAM.userId };
