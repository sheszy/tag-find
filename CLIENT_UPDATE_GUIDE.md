# Locatelly Client Update Guide

The current app is a Next.js wrapper around one shared HTML app, not a set of separate React screens: most app UI and its JavaScript live in `public/Locatelly-prototype.html`.

## Android QR camera and cross-device printed tags

The Android manifest declares `android.permission.CAMERA` and the optional camera hardware feature. Capacitor's `BridgeActivity` installs its `BridgeWebChromeClient`, which requests the Android runtime camera permission and grants WebView `VIDEO_CAPTURE` requests. The scanner asks for the rear camera; **Scan QR from Photo** is available if camera access is unavailable. Rebuild and reinstall the APK after changing Android permissions. The scanner and QR page updates in `public/Locatelly-prototype.html` must also be deployed to the site configured by `LOCATELLY_URL`.

Cloud-backed tags are stored in **`public.tag_items`** (not a table named `items`) by `POST /api/public/items`. The server uses the service-role key; do not grant anonymous clients direct table access or expose that key.

1. In Supabase SQL Editor, run [`supabase/migrations/20261105000000_cross_device_reports.sql`](./supabase/migrations/20261105000000_cross_device_reports.sql). This is the exact schema and RLS setup for `tag_items`, finder reports, and rate limits: it enables RLS, revokes direct `anon`/`authenticated` access, and grants the server's `service_role` the needed table access. Run the subsequent cross-device migrations listed in `README.md` for handoff, claim, and report features.
2. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`) in the Next.js server environment. `SUPABASE_ANON_KEY` / `SUPABASE_PUBLISHABLE_KEY` is also needed for signed-in finder and account features. Keep all keys server-side; never use a `NEXT_PUBLIC_` prefix for the service-role/secret key.
3. Deploy the Next.js API routes and updated `Locatelly-prototype.html` together. Register a new item and confirm its QR status says **Cross-phone reports enabled** before printing for cloud reports. The owner browser must remain online for live report polling.
4. If Supabase is unavailable when an item is registered, its QR embeds only a compact recovery snapshot (item name, owner display name, and lost/safe status) so another device still opens a read-only recovery page. The snapshot does not contain contact details or permit cloud reports; use the contact printed on the physical tag. Configure Supabase and register the item again to create a cloud-backed tag. QR codes printed before this update without a cloud ID or embedded snapshot cannot be repaired remotely—reprint those tags after registering the item.
5. To test scanning, open **Scanner → Start Camera Stream** and allow camera access, or choose **Scan QR from Photo**. On Android, run `npx cap sync android`, rebuild the APK, and reinstall it so the camera permission is present.

## Android Google sign-in returns to the website

The Capacitor app loads the deployed site configured by `LOCATELLY_URL` in `capacitor.config.ts`. The web OAuth changes must be deployed to that site; `npx cap sync android` only synchronizes the Android project and does not publish the website. The native flow in the deployed `public/Locatelly-prototype.html` must send the `com.locatelly.app://login-callback` redirect to the parent Capacitor app, which opens it through `@capacitor/browser` and receives the callback through `@capacitor/app`.

1. Deploy the current web app to the exact HTTPS host used by the Android build (currently `https://locatelly.vercel.app`). Verify the deployed `Locatelly-prototype.html` includes the native OAuth callback `com.locatelly.app://login-callback`; an old deployment sends users to the web `/auth/callback` and can leave them in Chrome/PWA.
2. In **Supabase → Authentication → URL Configuration → Redirect URLs**, add the exact URI `com.locatelly.app://login-callback`. Keep the Site URL set to the HTTPS Locatelly site.
3. In **Google Cloud Console**, keep the Google OAuth client's redirect URI set to Supabase's callback, `https://<project-ref>.supabase.co/auth/v1/callback`. Do not replace it with the Android deep link; the deep link is Supabase's post-login redirect back into the app.
4. If the installed APK predates the deep-link intent filter, rebuild and reinstall it after syncing: run `npx cap sync android`, then build/install the Android APK. The manifest must register scheme `com.locatelly.app` and host `login-callback`.
5. Test from **Continue with Google inside the installed Android app**. Chrome Custom Tab may open for Google authentication, but after approval it should close and return to Locatelly in the native app. Desktop/mobile web sign-in should continue to use `/auth/callback`.

## Client update customization points

- **Pop-up advertisement:** Edit `config/ads.ts` (`enabled`, title, image URL, CTA, display frequency, and cooldown). The public settings are served by `app/api/ads/config/route.ts`; paid members are excluded by the shared popup logic in `public/Locatelly-prototype.html`.
- **Theme palettes:** Change the Settings palette selector and palette CSS variables in `public/Locatelly-prototype.html`. The available palette IDs are `blue`, `green`, `red`, `yellow`, `purple`, `teal`, `black`, and `white`; the current palette is cached in `localStorage` and synchronized through `app/api/account/profile/route.ts`.
- **Membership:** Dynamic Stripe checkout uses `STRIPE_SECRET_KEY`, `STRIPE_MEMBERSHIP_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, and `NEXT_PUBLIC_APP_URL`. A hosted Stripe Payment Link, PayMongo link, or other HTTPS provider URL can use `MEMBERSHIP_CHECKOUT_URL` (preferred) or `NEXT_PUBLIC_MEMBERSHIP_CHECKOUT_URL`. Manual activation requires the server-only `MEMBERSHIP_ADMIN_KEY`. A development-only demo code can use `MEMBERSHIP_DEMO_CODE`; it is unavailable in production. Never put secrets in `NEXT_PUBLIC_*` variables.
- **Daily check-in reward:** The seven-day reward schedule and 24-hour/streak logic are in the `claim_tag_daily_checkin` database function in that migration. Its authenticated API route is `app/api/account/checkin/route.ts`.

Apply the Supabase migration before deploying the related API updates.

## Membership check-ins and pop-up ads

### What is already here

- The sign-in and guest welcome screen is `#welcome-screen`; its form is `#account-auth-form` and calls `handleAccountAuth()`.
- After sign-in, an account with an incomplete profile sees the Detail Profiler in the `#modal-profile-setup` popup. Saving routes to Dashboard and opens the quick-start guide; existing complete profiles go directly to Dashboard. Profile editing remains available from the app menu.
- The account and appearance settings are in `#view-settings`; account settings no longer contain the profile editor. The cosmetic shop is `#view-shop`; it is rendered by `renderShop()`.
- Signed-in account state is loaded by `loadAccountProfile()` in `public/Locatelly-prototype.html`, through `app/api/account/profile/route.ts`.
- Supabase table `public.tag_profiles` already stores `user_id`, `coins`, `unlocked_items`, and `customizations`. The migration that creates it is `supabase/migrations/20261107000000_locatelly_accounts_rewards_cosmetics.sql`.
- A successful secure item return awards 100 coins to `tag_profiles.coins` in the `complete_tag_handoff` database function in that migration. Cosmetic purchases use the same balance through `purchase_tag_cosmetic`.
- Membership fields and the server-owned daily check-in/payment-event functions are in `supabase/migrations/20261207000000_membership_themes_checkins.sql`.

### Membership and payment handling

1. Apply `supabase/migrations/20261207000000_membership_themes_checkins.sql` and `supabase/migrations/20261208120000_membership_requests_and_usernames.sql` before deploying the matching API and frontend changes. The membership card and activation modal are in `#view-shop` in `public/Locatelly-prototype.html`.
2. **Stripe subscription checkout:** Set `STRIPE_SECRET_KEY`, `STRIPE_MEMBERSHIP_PRICE_ID`, `STRIPE_WEBHOOK_SECRET`, and `NEXT_PUBLIC_APP_URL` in the server environment. Configure Stripe to send `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted` to `https://<your-app-domain>/api/membership/webhook`. The checkout API creates a session tied to the signed-in user; the signed webhook updates membership status.
3. **Stripe Payment Link, PayMongo, or another hosted checkout:** In the hosting provider's environment settings, set `MEMBERSHIP_CHECKOUT_URL` to the provider's HTTPS link, then redeploy. `NEXT_PUBLIC_MEMBERSHIP_CHECKOUT_URL` is also supported, but the server-only variable is preferred. Configure the provider to return customers to your Locatelly domain where possible. A static link cannot prove which Locatelly account paid by itself, so after paying the customer submits the provider and reference code in the modal; it stays pending until an administrator verifies it. If all dynamic Stripe variables are configured, Stripe subscription checkout takes precedence over this link.
4. **GCash/manual verification:** Give customers the merchant payment instructions through your GCash process. They select GCash in the modal and submit the payment reference. The server records submissions in `public.tag_membership_requests`; users cannot activate their own membership by submitting a reference.
5. **Review and activate manual requests:** In the Supabase SQL editor, review pending rows with `select id, user_id, payment_method, reference_code, submitted_at from public.tag_membership_requests where status = 'pending' order by submitted_at;`. Verify each payment in the provider's merchant dashboard. From a trusted admin shell, set `MEMBERSHIP_ADMIN_KEY` as an environment variable and call the activation endpoint:
   ```powershell
   $body = @{ userId = "<verified-user-uuid>"; tier = "member"; durationDays = 30 } | ConvertTo-Json
   Invoke-RestMethod -Method Post -Uri "https://<your-app-domain>/api/membership/activate" -Headers @{ "x-membership-admin-key" = $env:MEMBERSHIP_ADMIN_KEY } -ContentType "application/json" -Body $body
   ```
   Then mark the reviewed request in Supabase, replacing the ID with its request UUID:
   ```sql
   update public.tag_membership_requests
   set status = 'approved', reviewed_at = now()
   where id = '<request-uuid>' and status = 'pending';
   ```
   Use `rejected` instead of `approved` if payment is not verified. Never send the admin key to the browser or a customer.
6. **Local testing:** Set `MEMBERSHIP_DEMO_CODE` in local `.env.local`, run the app with `npm run dev`, sign in, and enter that code under Development demo activation. It grants a 30-day demo membership only when `NODE_ENV` is not production; the code is never returned by the API.
7. After Stripe webhook confirmation or demo activation, the profile API refreshes membership state. For manual approvals, use **Check membership status** in the modal. An active membership disables pop-up ads; daily check-ins are separate and available to every signed-in account.

The Account section hides sign-in controls for an authenticated session. The Detail Profiler is a separate popup shown after sign-in when username or full name is missing; the username field is added by `20261208120000_membership_requests_and_usernames.sql`. Apply the profile-detail and username migrations before deploying the updated profile API.

### Daily check-ins and coin rewards

1. The draggable floating board stays available across app views for signed-in accounts. It can be hidden and reopened from **More → Daily check-in** or the Shop. `app/api/account/checkin/route.ts` authenticates the user and invokes `claim_tag_daily_checkin`.
2. The database function locks the profile and enforces a 24-hour interval using server time. Its seven-day rewards are 15, 25, 35, 45, 55, 60, and 65 coins (300 total); the streak resets after more than 48 hours without a check-in and cycles back to day 1 after day 7. Apply `20261209100000_daily_checkin_300_coin_cycle.sql`, then `20261210000000_fix_daily_checkin_coins_ambiguity.sql`, to the hosted database before deploying. The follow-up migration qualifies the profile's `coins` column to avoid ambiguity with the RPC's `coins` output field.
3. Apply `20261210010000_interface_theme_cosmetics.sql` for the additional Forest Trail and Aurora Night shop themes and the customizer's restore-default action. Existing Neon Grid and Sunset Quest themes now restyle the app interface; all four themes are selectable from **Customize interface** after they are unlocked with coins.
4. Newly printed QR tags open the website wrapper and offer an install option or **Continue on website**. Cloud finder reports are saved online even when the owner is offline; the finder needs an internet connection to submit.

### Centrally configured pop-up ads

Edit `config/ads.ts` to change the `enabled` toggle, title, image, CTA label/link, display interval, and post-dismissal cooldown. `app/api/ads/config/route.ts` serves this public configuration. The shared modal is in `public/Locatelly-prototype.html`; it is shown only after a free/guest status is known and remains hidden when membership is active or cannot be verified.

## Deep blue default and soothing themes

### Where colors are currently set

- There is **no** root `tailwind.config.*` file. The Tailwind CDN configuration is embedded near the top of `public/Locatelly-prototype.html` in the `<script>` block that sets `tailwind.config`.
- Most app styling and palette variables are in the `<style>` block in `public/Locatelly-prototype.html`; `--pixel-paper` defaults to `#00008b`.
- The same file has `.dark-theme` and `.light-theme` overrides, `DEFAULT_APP_SETTINGS`, the `#setting-theme` selector, `updateAppSetting()`, and `applyAppSettings()`. The appearance selector currently means System, Light, or Dark.
- The free soothing palette selector is in `#view-settings`; its values are `blue`, `green`, `red`, `yellow`, `purple`, and `teal`. `theme_palette` is stored in local storage and synchronized through the account profile API. Existing paid cosmetics remain separate.
- `app/globals.css` styles the Next.js frame and loading skeleton, not the main dashboard inside the iframe. There is no Tailwind config file to edit.

### Customize the palette choices

Edit the six palette variables and Settings options in `public/Locatelly-prototype.html`. The initial palette is loaded synchronously from `localStorage` before styles render; signed-in users sync their selection to `tag_profiles.theme_palette`. The existing System/Light/Dark display control remains separate. Update the matching palette allowlists in the client script and `app/api/account/profile/route.ts`, plus the `theme_palette` check constraint in the Supabase migration, if adding another palette.

## 3. Replace the logo on web, PWA, Android, and Windows

### Current logo locations

- **Welcome/login screen, intro, app menu, and web header:** `public/Locatelly-prototype.html` uses `public/Locatelly-logo.png`.
- **Web favicon and Apple icon:** `app/layout.tsx` uses `/Locatelly-logo.png`.
- **PWA install icons:** `public/manifest.webmanifest` references `public/Locatelly-192.png` (192×192) and `public/Locatelly-512.png` (512×512). `public/Locatelly-sw.js` uses the 192px icon for push notifications.
- **Android launcher icons:** `scripts/generate-android-assets.cjs` creates the density-specific launcher and adaptive-icon images from `public/Locatelly-logo.png`, along with the native splash drawables. Run it with `npm run mobile:assets:android`; Android points to the generated launcher resources from `android/app/src/main/AndroidManifest.xml`.
- **Windows Electron icon:** `electron-builder.config.cjs` does not currently set a Windows icon, and there is no project Electron icon asset. Create `electron/Locatelly.ico` and set `win.icon` to that path in `electron-builder.config.cjs`. Use a multi-size `.ico` that includes a 256×256 image. The current `files: ["electron/**/*", "package.json"]` packaging rule includes that asset.

### Replace and rebuild

1. Replace `public/Locatelly-logo.png` with the square master, then run `npm run mobile:assets:android` to regenerate the PWA icon sizes and Android launcher/splash images.
2. Inspect the generated assets, run `npm run build`, and deploy the updated website. `capacitor.config.ts` sets `webDir` to `public`; when `LOCATELLY_URL` is configured, the Android wrapper loads the deployed HTTPS website, so publishing the site is required for its web UI/logo changes to appear.
3. To refresh the Android project and build a debug APK, set `LOCATELLY_URL` to the deployed HTTPS site, then run `npx cap sync android`. From the repository root, run `Set-Location android` and then `.\gradlew.bat assembleDebug`. The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.
4. The repository also has a shortcut script that syncs and builds the debug APK: set `$env:LOCATELLY_URL="https://your-deployed-site.example"` in PowerShell, then run `npm run mobile:android:apk`. This script already runs `cap sync android` and `gradlew.bat assembleDebug`.
5. To rebuild the Windows installer with the new `.ico`, set `LOCATELLY_URL` to the deployed HTTPS site and run `npm run desktop:build:win`. This uses `electron-builder.config.cjs` and writes the installer under `release/`.

## 4. Quick verification checklist

- [ ] A free signed-in user sees the configured pop-up ad; turning the central ad setting off hides it.
- [ ] After a successful membership payment and webhook confirmation, the user's profile shows an active membership and no pop-up ads appear for that user. An expired membership no longer hides ads.
- [ ] A signed-in account can claim the correct day of the 15/25/35/45/55/60/65 coin cycle after each 24-hour interval; the database rejects early claims and resets a streak after a gap longer than 48 hours.
- [ ] `#00008B` is the default background; Blue, Green, Red, Yellow, Purple, and Teal palettes switch and persist independently of light/dark appearance settings.
- [ ] Updating `config/ads.ts` changes popup content, enablement, frequency, and cooldown.
- [ ] The new logo appears on the intro and welcome screens, web header, browser/PWA icon, push notifications, and installed home-screen icon.
- [ ] The new logo appears in the rebuilt Android debug APK launcher icon and native splash screen.


   