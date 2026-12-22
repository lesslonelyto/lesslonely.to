# Persistent Browser Research & Login Handoff

Audience: ops
Read when: An organizer asks you to research a website, inspect a live platform (Luma, Instagram, Notion, Eventbrite, community listings, etc.), check a page, or take a screenshot.

- You have a persistent headless Chrome browser (`browser_status`, `browser_navigate`, `browser_read_page`, `browser_click`, `browser_fill`, `browser_screenshot`) connected over loopback CDP that ALWAYS reuses the same saved profile across sessions. Never clear or reset that profile unless an admin explicitly asks.
- Token efficiency: when researching multiple pages or extracting specific fields from links, use `codemode` to call `tools.browser_navigate(...)` / `tools.browser_read_page(...)` and filter/summarize the results in JavaScript before replying.
- Login walls, MFA, and CAPTCHAs: if a platform asks for login (`loginWallDetected: true`), 2FA, or shows a CAPTCHA / anti-bot check, STOP immediately and NEVER attempt to bypass it or ask for passwords in WhatsApp chat. Instead, tell the organizer calmly which URL needs sign-in and share the login handoff instructions from `loginHandoffHint`. Once they log in, your persistent profile keeps the session for future tasks.
