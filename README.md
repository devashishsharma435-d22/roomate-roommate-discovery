# ROOMATE

ROOMATE is a roommate discovery project for India. It includes a browser UI, a Node.js local API, login and admin controls, Indian state and union-territory search, and a booking-flow demo. The demo does not take money. A real Razorpay checkout is optional and only becomes available after the site owner configures provider credentials. The language selector offers English plus India's 22 scheduled languages. Interface translations cover the main navigation, landing copy, and search controls; listing details entered by users remain in their original language.

## Open in VS Code

1. Extract `ROOMATE-VSCode.zip` to a folder.
2. In VS Code, choose **File → Open Folder** and select the extracted `ROOMATE-VSCode` folder.
3. Install Node.js 22 or newer.
4. Open **Terminal → New Terminal** and run:

   ```bash
   npm install
   npm start
   ```

5. Open [http://127.0.0.1:8000](http://127.0.0.1:8000). You can also press **F5** and choose **ROOMATE — local Node.js server**; the included VS Code launch configuration starts the server and opens the page.

## Included in this ZIP

- Website source: HTML, CSS, JavaScript, translations, and design assets.
- Node.js backend and Netlify function/configuration.
- Indian state/UT data and clearly marked project seed listings.
- VS Code launch configuration and this guide.

The ZIP intentionally excludes installed packages, build output, local account/password data, booking records, deployment metadata, and secret keys. On first launch, the local backend creates its own `data/profiles.json`, `data/users.json`, and `data/bookings.json` files. Keep account and booking data private.

## Hosting

For a Netlify deployment, install dependencies and follow [DEPLOYMENT.md](DEPLOYMENT.md). Admin setup and payments require the appropriate private environment variables. Payments stay disabled unless the payment gateway is configured.
