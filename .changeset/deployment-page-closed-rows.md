---
'@bevel-software/platform-shared': minor
'@bevel-software/platform-core-frontend': minor
---

The Deployment page opens as closed rows: Knowledge, skills & tools; Single sign-on; Audit log; Marketplace; App registrations. Each row shows its title and one status ("Connected to github.com/acme/kb", "Okta, verified", "Records kept 365 days", "Optional, off" and so on), with a dot on the one that waits on the admin. One row is open at a time, and `/deployment#marketplace` arrives with Marketplace open. Each of the three form rows ends with its own Save bar, which sends that row's edits only: it says what is not saved, then "Saving…", "Saved", "Saved. Restart this deployment to apply it." or "Could not save. Your change is still here.". While it has something to say it stays at the bottom of the window. An edit in another row stays in its field, and its closed row says "Unsaved changes". An Audit log the environment sets is a row without a Save bar that says what is in force. The first-run setup screen keeps its open sections; only the introduction of each section now runs the full width of its card, as on the Deployment page.

`@bevel-software/platform-shared` exports `parseRetentionWindow`, the Audit log's retention rule, which moved there from the backend's audit module so the server and the Deployment page read retention by the same rule.
