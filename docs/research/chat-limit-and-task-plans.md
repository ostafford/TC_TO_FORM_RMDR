# What do chat and Quick Tasks show the employee, and which plans have Quick Tasks?

Research for #127 (Spec #19, "Check at build", Chat and Quick Tasks), 2026-11-22, from the docs only. The questions about what the employee sees were then tested live on the demo account on 2026-12-26 and 2026-12-27, by an account owner looking at an iPhone and the web app. It builds on the earlier research for #4, [chat-and-quick-tasks.md](chat-and-quick-tasks.md) (2026-10-18).

## Answers

| Question | Answer | How verified |
| :-- | :-- | :-- |
| The real chat limit: 500 or 1,000 characters | **The docs disagree.** The Private Messages and Chat overview guides say 1,000 ("max 1000 chars"; "Max message length: 1000 characters"), and the OpenAPI schema has `maxLength: 1000`, but the same schema's description says "less than 500 characters" (found in the #4 research). The Worker writes to 500 (`MAX_MESSAGE`, and the client clamps at 500), which fits either reading. | **Per docs, not tested.** A live test (DMs of 500, 501 and 1,000 characters to a `[research]` user) was judged not worth the writes: the Worker already stays at 500, so no answer changes the code. |
| Which plans include Quick Tasks | **Every plan this integration can run on.** Quick Tasks are in the Operations Hub, on every paid tier (Basic, Advanced, Expert, Enterprise) and on the free Small Business plan. API access, which the integration needs, starts at Expert, and the wizard already refuses anything below it. Some task features are capped on lower tiers (tags, sub-tasks); the integration uses neither. | **Per docs, not tested**: Connecteam's pricing page (no date shown, read 2026-11-22). The Quick Tasks help article doesn't mention plans. |
| Whether a URL in a DM or a task description shows as a link | **Not needed.** Messages never carry a link: the Spec's fixed wording says "where to find it, never a link". (The #4 research found the API is plain text only, with no link field.) | Dropped. |
| Whether line breaks show in a Quick Task description | **No, they're lost.** The Reminder Task's real layout showed as one run-on paragraph on both iPhone and web: "Shift" and "Where" on the same line, and no blank line before the closing note. The API returns the description as one `<div>` with the plain `\n` still inside it, and no `<br>` or paragraph tags. | **Tested live (2026-12-27)**, iPhone and web. The read-back was on 2026-12-26. |
| Whether `description.content` accepts HTML (#142) | **Yes, `<br>` and escaped characters.** With `<br>` in place of each `\n`, the same layout showed "Shift" and "Where" on separate lines and a blank line before the closing note, with no visible tags, on both iPhone and web. `A &amp; B &lt;test&gt;` showed as "A & B <test>". The API returned the HTML exactly as sent, inside one `<div>`. | **Tested live (2026-12-27)**, one task, iPhone and web, from the tester's screenshots. |
| Whether emoji show in a Quick Task description | **Yes.** 👋 ✅ ⏰ all showed on both iPhone and web. | **Tested live (2026-12-27)**, iPhone and web. |
| Whether line breaks and emoji show in a DM | **Yes.** The tick DM (`tickDm`) kept every line break and blank line, and its 👋 showed, on both iPhone and web. | **Tested live (2026-12-27)**, iPhone and web. |
| Whether an API-created published task sends the employee a push notification | **Partly answered.** None arrived when the task's assignee was also its creator: Connecteam records a task created with the API key as created by a user, here the same owner it was assigned to. It may not notify people about their own tasks, so what an employee gets is still unknown. Reopening a task through the API did push one (#28), but that note doesn't say who had created the task. | **Tested live (2026-12-26)**, one task, one iPhone. The tester reported being signed in to the app beforehand; whether iOS notifications were allowed for it wasn't confirmed. **Not tested:** an assignee who isn't the creator. |

## What it means for the Worker

- **No code change for the limit or plans.** Every chat message stays at or under 500 characters, which fits both readings of the limit. (A task description isn't a chat message, and escaping can lengthen it.) Every account the wizard accepts (Expert or above) has Quick Tasks, so the Reminder Task step needs no plan warning.
- **The Reminder Task's description is HTML (#142).** `reminderTaskDescription` separated its lines with `\n`, which Connecteam's task view doesn't show. It now uses `<br>`, and escapes the "where to find it" text. The title is still sent as plain text. Tasks created before the fix is deployed keep their old description.
- **DMs need no change.** Their line breaks and emoji show as written.
- **Don't count on a push for a new Reminder Task** until it's tested with an assignee who isn't the creator. The Reminder DM is what alerts the employee.

## Not tested

- Android, and the iPad app.
- A push notification for a new task assigned to someone other than its creator.
- Any HTML in a task description other than `<br>`, `&amp;`, `&lt;` and `&gt;`.
- Completing or reopening a task whose description has `<br>` in it. The Worker sends the same stored text as it does on create.
- HTML or special characters in a task's title.
- A limit on the length of a task description.

## Sources

- Private Messages: https://developer.connecteam.com/docs/chat-private-messages.md
- Chat overview: https://developer.connecteam.com/docs/chat-overview.md
- The #4 research (OpenAPI `ConversationPostMessageRequest.text`, line breaks, task description shape): [chat-and-quick-tasks.md](chat-and-quick-tasks.md).
- Pricing: https://connecteam.com/pricing/ (Operations Hub, "includes ... Quick Tasks"; "API access" listed at Expert).
- Quick Tasks starting guide: https://help.connecteam.com/en/articles/6690969-quick-tasks-starting-guide (no plan information).

## Demo-account changes

- **Created:** one published task, "[research] Sample Safety Checklist – Mon 21 Dec", with made-up details, assigned only to the tester (2026-12-26).
- **Created (#142):** one published task, "[research] Sample Safety Checklist – Mon 21 Dec", with made-up details and `<br>` line breaks, assigned only to the tester (2026-12-27).
- **Sent:** one `[research]` DM with made-up details, to the tester only, from an existing custom publisher (2026-12-27).
- **Deleted:** the task (2026-12-27). Reading it back by id returned nothing, and no `[research]` task was left on the board.
- **Deleted (#142):** that task too (2026-12-27). Afterwards its id was no longer in the board's task list, and no `[research]` task was left.
- **Left behind:** the DM. The API docs list no way to delete a chat message, so it can only be removed in the app, if at all.
