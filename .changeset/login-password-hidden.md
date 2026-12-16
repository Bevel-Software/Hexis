---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-core-frontend': minor
---

`LOGIN_PASSWORD=hidden` leads the login screen with single sign-on: password sign-in keeps working, but its form shows only at `?signin=password`, so an admin still has a way in while the identity provider is down. The form shows anyway when no single sign-on is offered or the check for it fails. In a tenants file the same is `"loginPassword": "hidden"`. `true` and `false` mean what they did. The login screen now waits for `GET /api/auth/providers` before it shows the form, so a hidden form never flashes.
