# Do archived forms list, do anonymous forms name the submitter, and does entityId filter form webhooks?

Research for #126 (Spec #19, "Check at build", Forms), against the demo account.

- **2026-11-22:** the anonymous-form answer and a first look at the other two, with the research key through `int_MCP/scripts/ct.sh`.
- **2026-12-28:** archived forms and `entityId`. Every API call was a read; the one form used was made, archived and deleted by hand in the app.

## Answers

| Question | Answer | How verified |
| :-- | :-- | :-- |
| Do archived forms appear in the forms list? | **Yes, and nothing marks them.** An archived form stays in `GET /forms/v1/forms`, and `GET /forms/v1/forms/{formId}` still answers 200. Draft forms are listed the same way. | **Tested live (2026-12-28)** on one form, below. |
| Does an anonymous form still return `submittingUserId`? | **Yes, but as `-1`**, a placeholder, not the person. The submission also says `isAnonymous: true`. | **Tested live (2026-11-22)**: the one submission to the demo account's anonymous form ("Anonymous Form Test"). `GET /users/v1/users?userIds=-1` is refused (400, "greater than or equal to 1"), so it names nobody. |
| Does `entityId = formId` limit the `form_submission` webhook to that form? | **Yes.** Every submission to the form it names was delivered, and none to other forms. | **Tested live (2026-12-28)**, from the demo Deployment's own delivery log since 2026-10-24, below. |

## Archived forms: the evidence

One form, "[research] Archive test" (id 21904619), read at each stage of its life on 2026-12-28:

| Stage | In the list? | By id | Changed since the stage before |
| :-- | :-- | :-- | :-- |
| Draft, never published | Yes | 200 | (first read) |
| Published, assigned to one user | Yes | 200 | Nothing, `lastUpdatedAt` included |
| Archived (three reads over about 3 minutes) | Yes | 200 | Nothing, `lastUpdatedAt` included |
| Deleted | No | 404, `the requested form id - 21904619 doesn't exist` | Gone |

While it was archived, the user it was assigned to no longer saw it in the app (reported by the person running the test, not visible through the API).

A form has only `formId`, `formName`, `createdAt`, `lastUpdatedAt`, `questions` and `settings`, and the list's only filters are `name`, `startDate`, `endDate`, `limit` and `offset`. So the API can't tell a draft, a published and an archived form apart.

**Limits:** one form, with no submissions, read within minutes of each change. A field that updates much later would have been missed.

## entityId: the evidence

The demo Deployment's forms webhook (31528, created 2026-10-24 08:36 UTC) has `entityId` 20432589, its Compliance Form. The submissions made from then to 2026-12-28 (`GET .../form-submissions`, every form), against the Worker's `webhook_deliveries` table (the submission id is the last part of `dedupe_key`):

| Form | Submissions | Delivered |
| :-- | :-- | :-- |
| 20432589 (the Compliance Form) | 6, from 2026-10-25 to 2026-12-28 | 6, each within about a second |
| 20018998 | 3: two on 2026-11-06, one on 2026-11-12 | 0 |
| 20885242 | 1, on 2026-11-13 | 0 |

A missing row does mean no accepted delivery:

- The Worker records a form delivery whichever form it's for: the form is only looked at later, when crediting (`src/index.ts`, `src/crediting/choose.ts`). The code of 2026-10-26 (`ac23fc0`) did the same.
- It was up at the time. One deployed version ran from 2026-10-26 to 2026-12-23, and recorded Compliance Form submissions on 2026-11-02 and 2026-11-23, either side of the other forms' four.
- Recorded deliveries are kept for 90 days, so none of these had been cleaned up.

**Limits:** one account and four submissions to other forms. The log holds only what the Worker accepted, so a delivery it rejected, or one that never arrived, wouldn't show. The deployed version was matched to `ac23fc0` by date, not by comparing the code.

## What it means for the Worker

- **Archived and draft forms: differs from what the code assumes.**
  - The setup wizard's form list (`scripts/wizard-helper.ts`, `forms`) offers them like any other form, with no warning, and staff can't see an archived one to submit it.
  - If the Compliance Form is archived after setup, the Worker doesn't notice. Its form block only catches a form that's gone (404), and an archived one still answers 200, so there's no "FORM NOT FOUND" alert and Reminders and Escalations carry on.
  - The API gives nothing to detect this with, so the wizard and the runbook can only tell people.
- **Deleted forms:** a deleted form gives the 404 the form block relies on.
- **Anonymous forms:** a submission credits to no one. `creditSubmission` looks up Shifts for user `-1`, finds none, and does nothing. The wizard's warning that an anonymous form "can't tell who submitted it" is right and stays.
- **entityId:** as the code assumes. The wizard scopes the forms webhook to the Compliance Form (`scripts/lib/wizard-turn-on.ts`), so a Deployment gets no traffic from other forms.

## Sources

- Live, 2026-11-22: `GET /forms/v1/forms?limit=100`, `GET /forms/v1/forms/{anonymous form}/form-submissions?limit=100`, `GET /users/v1/users?userIds=-1&userStatus=all`.
- Live, 2026-12-28: `GET /forms/v1/forms?limit=100`, `GET /forms/v1/forms/{formId}`, `GET /forms/v1/forms/{formId}/form-submissions?limit=100` (every form), `GET /settings/v1/webhooks`; `SELECT` only on the demo Deployment's D1 database; its Worker's deployment list.
- Get forms (reference): https://developer.connecteam.com/reference/get_forms_forms_v1_forms_get.md (query parameters; no archive filter, and no mention of archived forms).
- Setting up a webhook via API: https://developer.connecteam.com/docs/setting-up-webhook-via-api.md (`entityId` is the "Preferred scope ID"; its only worked example is a time clock).
- Form submission webhook: https://developer.connecteam.com/docs/forms-webhook.md (nothing on scoping).

## Demo-account changes

- **2026-11-22:** none.
- **2026-12-28:** one form, "[research] Archive test", created in the app, published to one user, archived, then deleted. Confirmed gone: the list is back to the same 27 forms.
