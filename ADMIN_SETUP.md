# Deploying the admin panel

The Express API creates the admin collections and seeds missing roles and permission definitions at startup. Existing blog, customer, order, and package records stay in their current collections. Legacy posts retain their existing published or draft status.

## Seed administrative accounts

1. In the backend environment, set `MONGODB_URI` to the database used by the site. Configure `ADMIN_SITE_URL` as the canonical Next.js origin and set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `ADMIN_SMTP_USER`, and `ADMIN_SMTP_PASS` for invitations and recovery. Production recovery requires an HTTPS origin.
2. In `backend/.env`, set `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD`. To add an operational Admin, set both `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Use distinct emails and passwords. When migrating existing accounts, copy their values from the old frontend environment into `backend/.env` before running the command from `backend`.

   ```powershell
   npm.cmd run seed:admin
   ```

   Use one entry per seed variable in `backend/.env`. When a key appears twice, the last entry takes precedence. The seed hashes passwords when it creates accounts and skips existing accounts on reruns. To update an existing password, sign in with the current password and use **Account settings**. New passwords must have at least 15 characters. `npm.cmd run migrate:admin` runs the same seed.
3. Deploy the updated API and frontend together. Set the frontend’s `API_URL` to the backend API base, such as `https://api.example.com/api`. Sign in at `/admin/login` with the migrated Super Admin account and verify account recovery using a mailbox you control.
4. After verifying sign-in, you can remove the seed credentials from `backend/.env`. Retire the legacy frontend admin credentials, API keys, and `ADMIN_SESSION_SECRET`. Existing admin cookies require a fresh sign-in.

The migrated Super Admin is the protected primary account. Its role and activation cannot be changed from the panel. Other administrative accounts can be assigned operational roles as delegated. Super Admin controls role defaults and individual overrides. An individual Allow or Deny replaces the role default for that permission, and updates take effect on the next request.

## Operational behavior

- Blog authors can create an unsubmitted post, save it as a draft, or submit it for review as permitted. A pending post must be approved before publishing. Editing pending or approved content returns it to unsubmitted. Changing live content requires publish access.
- Built-in permission keys map to application checks. Super Admin can edit their display labels and remove them from role defaults or deny them per user. Custom permission definitions can be created, edited, and retired. A code check must use a custom key for it to control a new feature.
- Payment permissions control access to transaction details and editing internal order notes. Checkout, gateway status, refunds, subscriptions, and webhook processing continue through the existing billing integration.
- Login statistics cover administrative accounts. Payment customers remain in the checkout customer collection.
- By default the API records its direct peer IP. Set `ADMIN_TRUST_PROXY_HOPS` only for a fixed network path where every request goes through trusted proxies that control forwarding headers.
- Recovery follows the OWASP guidance for random, expiring, single-use links. [OWASP Forgot Password Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
- Passwords use scrypt with unique salts. [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

## Verification

Run `npm.cmd test` in `backend`. To include the database integration test, set `ADMIN_TEST_MONGODB_URI` to a local MongoDB test instance. The test uses an isolated, randomly named database and a local SMTP stand-in.

Run `node --test tests/adminAccess.test.mjs` in `frontend` to check permission-aware navigation and redirect behavior.

