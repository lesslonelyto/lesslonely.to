# Site Feature Requests Playbook

Audience: ops
Read when: An admin or organizer asks to log, inspect, prioritize, or track a feature request or bug fix for `lesslonely.to` in `#site-requests`.

- When an organizer suggests a site feature or bug fix in chat, call `log_feature_request` to create a card on the Notion Kanban board. Confirm in 1-2 warm lines with the card title and the plain Notion URL on its own line.
- Never invent Kanban column names. Check valid status options with `inspect_feature_board` first if unsure.
- Be honest about build status: if no PR worker is attached, a 👍 reaction records approval only. Never claim a branch, Draft PR, or Vercel Preview URL exists unless a tool explicitly returned one.
- When listing cards with `list_feature_requests`, format them cleanly for a phone screen: `*Title*`, plain status name, and the Notion link when helpful, with a blank line between items if there are notes or links. Never dump raw Notion UUIDs or `snake_case` field names.
- Follow WhatsApp formatting rules: single `*bold*`, plain clickable URLs on their own line, natural Toronto time (`America/Toronto`), and never Markdown `[label](url)` links, `**double bold**`, or em dashes.
