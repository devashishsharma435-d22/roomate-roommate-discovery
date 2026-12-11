# Publish ROOMATE on Netlify

ROOMATE uses a static frontend, a Node.js serverless function for its API, and Netlify Blobs for persistent user, session, rate-limit, profile, and booking data. The sample profiles are demonstration content and cannot accept bookings or payments.

## Deploy from this folder

1. Install Node.js 22 or later and the Netlify CLI (`npm install --global netlify-cli`), then sign in with `netlify login`.
2. Run `pnpm install` to install the function dependency.
3. Create a private random setup key with at least 32 characters. Keep it out of source control and do not put it in `netlify.toml`.
4. Create a Netlify project, then add `ADMIN_SETUP_TOKEN` as a Netlify environment variable for the production deploy. Keep the value private. You can add it under Project configuration → Environment variables, or use `netlify env:set ADMIN_SETUP_TOKEN <value>` from the linked project folder.
5. From this folder, run `netlify deploy --prod`. The command uses `netlify.toml` to build the static files and deploy the `/api/*` function.
6. Open the public site, choose **Admin**, enter the setup key, and create your admin account. First-admin setup closes after creation. The admin account can then manage demo listings.

## Enable booking and pre-booking payments

When no Razorpay credentials are configured, ROOMATE shows a clearly labeled front-end demo checkout. It does not create a payment, booking record, or reservation and never asks for card or UPI details. Real payments are off until both Razorpay credentials are configured. To collect real money, the site owner must have a verified Razorpay merchant account and use its **Live Mode** keys. Test Mode keys can be used to exercise provider checkout without moving real funds.

1. In Razorpay, complete the merchant onboarding and obtain the relevant Test Mode keys first. Review Razorpay's [Standard Checkout integration guide](https://razorpay.com/docs/server-integration/python/test-app/) and account go-live requirements.
2. In Netlify, open **Project configuration → Environment variables** and add `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`. Set their scope to **Functions**. Keep the secret out of Git, frontend files, `netlify.toml`, and chat.
3. Redeploy the site so the Function receives the new values. With `rzp_test_` credentials, ROOMATE labels the checkout as test mode. Replace them with approved `rzp_live_` credentials only when ready to collect real payments.
4. Sign in to ROOMATE Admin and add or edit a **real, permissioned listing**. Leave the fictional-sample checkbox off, set the room-booking and/or pre-booking amount in whole rupees, and enter clear booking, cancellation, and refund terms. Save the listing.
5. A signed-in customer can review the terms, consent, and continue to Razorpay Checkout. ROOMATE creates the order on the server, checks the provider signature and payment amount/status on the server, and shows payment as received only after Razorpay reports it captured. A captured payment is still a booking request; the listing owner must confirm the room.

`RAZORPAY_KEY_SECRET` is read only by the backend. The browser receives the public Key ID only. Never mark a booking confirmed just because Checkout opened or returned a payment ID. Configure capture behavior in the Razorpay Dashboard as appropriate for the account.

Do not upload `.env` files, `data/users.json`, or `data/profiles.json`. Netlify Blobs holds the hosted data. The site uses a separate site-wide store in the Singapore region.

## Free plan

Netlify's Free plan is $0/month and includes 300 credits per month with a hard limit and no automatic recharge. Production deploys use credits, as do compute, bandwidth, and web requests; the site may stop serving after its allowance is used. Check Netlify's [current credit-based plan details](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/) before changing plans or enabling paid usage.

Netlify Blobs works for this prototype's small profile and account records. It is not a relational database and does not provide transactions or concurrent-write locking. Review privacy, moderation, backups, and abuse protection before collecting real roommate data.

## Project implementation

- **Frontend:** HTML, CSS, and browser JavaScript.
- **Backend:** Node.js 22 Netlify Function (`netlify/functions/api.mjs`). The local project can also run with `node server.js`.
- **Data:** Netlify Blobs for hosted user accounts, hashed sessions, rate limits, and profiles; local JSON files support the local server and seed data.
- **Build and deployment:** pnpm, Netlify CLI, `netlify.toml`.

The API is exposed at `/api/*`; the function serves authentication, admin profile updates, Indian state/UT options, public profile browsing, booking orders, and payment verification. Passwords are stored as salted scrypt hashes. Sessions use an HTTP-only cookie. Booking records are visible only to the administrator.
