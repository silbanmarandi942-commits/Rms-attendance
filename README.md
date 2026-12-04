# RMS Attendance

## Run on Replit
1. Create a Node.js app and upload these files (keep the `public` folder).
2. Open **Database** and create a PostgreSQL database (this sets `DATABASE_URL`).
3. Admin login is set in `server.js`. Keep the project private.
4. Press **Run**. Then **Publish**.

## First use
- Admin tab: sign in with your admin email and PIN.
- Employees use Register, then you tap Approve.
- Forgot password: tap "Reset OTP" beside the employee and give them the code.

## Android APK
1. Publish, and open the https link on your phone.
2. Paste that link into pwabuilder.com and package for Android.
3. To hide the address bar, put the contents of the `assetlinks.json` from the
   PWABuilder download into a secret named `ASSETLINKS`, then republish.
4. Keep the signing key from the download. You need it for updates.

## Notes
- Changing a rate affects new shifts only. Use "Edit rate" for an old shift.
- 5 wrong admin PIN attempts lock admin login for 15 minutes.
