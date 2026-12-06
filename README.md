# Family Budget

A shared spending tracker. Each member's username is a spending category, plus a shared **Family** category. Spending is tracked by year, with an optional **Holiday mode** that tracks a trip separately (holiday spending also counts towards the yearly totals).

- Hosting: GitHub Pages (plain HTML/CSS/JS, no build step)
- Accounts and data: Firebase Authentication and Cloud Firestore (project `budget-d7bfb`)
- Exchange rates: [open.er-api.com](https://www.exchangerate-api.com) (free, no key)

## Files

| File | What it is |
|---|---|
| `index.html` | The page |
| `css/style.css` | Styling, light and dark themes |
| `js/app.js` | All five tabs, accounts, groups, permissions |
| `js/currencies.js` | Currency list, search, exchange rates |
| `js/firebase.js` | Firebase connection settings |
| `firestore.rules` | Database security rules (paste into the Firebase console) |

## Updating the security rules

Firebase console → Firestore Database → **Rules** → paste the contents of `firestore.rules` → **Publish**.

## Low data mode

The 📶 button in the top bar turns on low data mode on that device. Only Home, Add and Settings are available. Nothing is sent to or received from the database: added spending is saved on the device, and Home shows how much hasn't synced yet. Pressing **Sync now** sends it (low data mode stays on), and turning low data mode off syncs automatically.

## How accounts work

- Users sign up with a username, a password and, optionally, a group code.
- Whoever sets up a code (Settings → Admin → Set up code) becomes that group's admin.
- Admins control Family access and admin rights, start and end holidays, and set the main currency and timezone.
- Admins can reset (delete) today's or this month's spending, for all categories or just one (Settings → Admin → Reset spending).
- Forgotten password: an admin creates a one-time reset code (Settings → Admin → Members → Reset), and the member uses it under "Forgot password?" on the login screen.
