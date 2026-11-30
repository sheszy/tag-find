# Locatelly Client Update Guide

This guide describes where and how to add the four requested updates. The current app is a Next.js wrapper around one shared HTML app, not a set of separate React screens: most app UI and its JavaScript live in `public/Locatelly-prototype.html`. The files and features described as **new** below do not exist yet.

## 1. Paid membership, daily rewards, and pop-up ads

### What is already here

- The sign-in and guest welcome screen is `#welcome-screen`; its form is `#account-auth-form` and calls `handleAccountAuth()`.
- The account and appearance settings are in `#view-settings`. The cosmetic shop is `#view-shop`; it is rendered by `renderShop()`.
- Signed-in account state is loaded by `loadAccountProfile()` in `public/Locatelly-prototype.html`, through `app/api/account/profile/route.ts`.
- Supabase table `public.tag_profiles` already stores `user_id`, `coins`, `unlocked_items`, and `customizations`. The migration that creates it is `supabase/migrations/20261107000000_locatelly_accounts_rewards_cosmetics.sql`.
- A successful secure item return awards 100 coins to `tag_profiles.coins` in the `complete_tag_handoff` database function in that migration. Cosmetic purchases use the same balance through `purchase_tag_cosmetic`.
- There is no payment provider, membership status, daily check-in, advertisement component, advertisement settings table, or admin page in the current repository.

### Add membership and payment handling

1. Add a new migration at `supabase/migrations/20261201000000_membership_ads_daily_rewards.sql`. Add `is_member boolean not null default false` and `membership_expires_at timestamptz` to `public.tag_profiles`. Treat a user as a current member only when the paid status is valid and `membership_expires_at` is later than the server's current time.
2. In that migration, create a payment record table such as `public.tag_membership_payments` with a user ID, provider name, provider payment/subscription ID, status, paid-through date, and unique provider event ID. The unique event ID makes repeated payment notifications safe to process once.
3. Add `app/api/payments/checkout/route.ts` to start the payment with the chosen provider (PayMongo/GCash or Stripe). Add `app/api/payments/webhook/route.ts` to verify the provider's signature and update the payment record and the user's `tag_profiles` membership fields. Keep provider secrets in server-only environment variables. Never accept a client request as proof that a payment succeeded, and never put a Supabase service-role key or payment secret in browser code.
4. Update the `ProfileRow` type and `loadProfile()` query in `app/api/account/profile/route.ts` to include `is_member` and `membership_expires_at`. Update `accountProfile` handling in `public/Locatelly-prototype.html` so the UI refreshes after a payment return.
5. Add a membership offer and purchase-status area to `#view-shop` (or a new section in `#view-settings`) in `public/Locatelly-prototype.html`. Send the signed-in user to the new checkout route. Show a clear message when membership is active, expired, or awaiting payment confirmation.

### Add once-a-day check-ins and coin rewards

1. In the new migration, add `last_checkin_date date` and `checkin_streak integer not null default 0` to `public.tag_profiles`. Also create `public.tag_daily_checkins` with `user_id`, `checkin_date`, `coins_awarded`, and `created_at`; make `(user_id, checkin_date)` unique.
2. Add a database function that checks the current date on the server, locks the profile row, refuses a second claim for that date, updates the streak, adds the reward to `tag_profiles.coins`, and inserts the daily claim record in one transaction. Use the database's UTC date consistently; do not use the visitor's device clock to decide whether a claim is due.
3. Add `app/api/account/checkin/route.ts`. It should authenticate with the existing `requireSupabaseUser()` helper from `lib/Locatelly-backend.ts`, then call the database function for that authenticated user. Do not accept a user ID or a new coin balance from the browser.
4. Add a daily claim button and status text to `#view-shop` or `#view-settings` in `public/Locatelly-prototype.html`. On a successful response, refresh the profile with `loadAccountProfile()` so the existing `#coin-balance` and `#shop-coin-balance` displays update. Disable or explain the button after today's claim.

### Add centrally controlled pop-up ads

1. In the new migration, create `public.tag_ad_config` with a single active configuration row and fields such as `enabled`, `image_url`, `target_url`, `frequency_minutes`, and `updated_at`. Create `public.tag_ad_impressions` with user/browser identifier and last-shown time if frequency must be enforced across devices. Do not give ordinary signed-in users permission to edit these tables.
2. Add a server route such as `app/api/ads/config/route.ts` to return only the active public ad settings. Add an admin-only route such as `app/api/admin/ad-config/route.ts` to update them. Protect the admin route on the server with a real administrator allowlist or trusted role claim; hiding an admin button in HTML is not access control. No admin UI or role-management system currently exists.
3. In `public/Locatelly-prototype.html`, add one reusable pop-up element near the shared page shell and functions such as `loadAdConfig()` and `showPopupAd()`. Use the configured image, link, and frequency. Check membership from the loaded profile before showing any ad. When the member check is missing or fails, do not claim that a user is paid; handle the unavailable state deliberately.
4. Call the shared ad display logic after account initialization and when navigating between app views. Keep ads disabled when the central `enabled` value is false. Do not place separate ad markup in every screen.
5. Add the configuration editor to a new administrator-only section of `#view-settings` or a dedicated admin view in `public/Locatelly-prototype.html`. It should let an authorized administrator turn ads on/off, update the image and link, and change the frequency.

## 2. Deep blue default and soothing themes

### Where colors are currently set

- There is **no** root `tailwind.config.*` file. The Tailwind CDN configuration is embedded near the top of `public/Locatelly-prototype.html` in the `<script>` block that sets `tailwind.config`.
- Most app styling, theme CSS, and theme classes are in the `<style>` block in `public/Locatelly-prototype.html`. Its `:root` currently sets `--pixel-paper: #f7f0dd`; the page body uses that variable as its background.
- The same file has `.dark-theme` and `.light-theme` overrides, `DEFAULT_APP_SETTINGS`, the `#setting-theme` selector, `updateAppSetting()`, and `applyAppSettings()`. The appearance selector currently means System, Light, or Dark.
- The cosmetic theme list is the `SHOP_CATALOG` array in `public/Locatelly-prototype.html`. The existing account cosmetics are `theme-neon` and `theme-sunset`, seeded in `public.tag_cosmetic_catalog` by `supabase/migrations/20261107000000_locatelly_accounts_rewards_cosmetics.sql`. `applyAccountCustomizations()` currently recognizes those same two theme values.
- `app/globals.css` styles the Next.js frame and loading skeleton, not the main dashboard inside the iframe. There is no Tailwind config file to edit.

### Set the default and add theme choices

1. In `public/Locatelly-prototype.html`, set the default page background variable (`--pixel-paper`) to `#00008B`. Review the `body`, `#welcome-screen`, settings, shop, and light/dark override rules in the same file: any rule that paints over the page background must be updated so the default actually appears throughout the app.
2. Use white or another very light color for text on the deep-blue background. Keep cards and form fields light enough to read, and check links, button labels, borders, hover states, and keyboard focus rings. Do not assume the dark blue itself is a readable text color.
3. Preserve the existing System/Light/Dark control for device accessibility. Add a separate palette choice for the default and additional palettes, or extend the appearance UI intentionally. Avoid mapping a named soothing palette to the existing system light/dark behavior.
4. Add theme values and CSS classes in `public/Locatelly-prototype.html`, for example `skin-midnight-ocean`, `skin-soft-twilight`, and `skin-forest-calm`. Give each theme its own background, panel, accent, text, and border colors. Make sure `applyAccountCustomizations()` removes old theme classes and applies the selected class.
5. Add matching entries to the `SHOP_CATALOG` array and matching rows to `public.tag_cosmetic_catalog` in the new Supabase migration. The existing `category = 'theme'` and `customizations.theme` fields already support theme items; make the JavaScript list, SQL catalog, and CSS values agree exactly.
6. If the default should apply to users who have already saved a preference, update the stored/default settings deliberately. `DEFAULT_APP_SETTINGS` currently defaults to `theme: 'system'`; changing only the CSS may still leave previously saved light/dark preferences in place.

## 3. Replace the logo on web, PWA, Android, and Windows

### Current logo locations

- **Welcome/login screen and web header:** Both currently draw a QR-code icon, not an image. Replace the `.welcome-orb` icon inside `#welcome-screen` and the QR icon inside the navigation header in `public/Locatelly-prototype.html` with an image using the new logo. The visible header wordmark is also in this file.
- **Web favicon and Apple icon:** `app/layout.tsx` points both metadata icons to `/Locatelly.svg`.
- **PWA install icons:** `public/manifest.webmanifest` references `public/Locatelly-192.png` (192×192), `public/Locatelly-512.png` (512×512), and `public/Locatelly.svg`. Replace the PNG files with same-size square PNGs and update the SVG if you keep it.
- **Push notification icon and badge:** `public/Locatelly-sw.js` uses `/Locatelly.svg` for both. Update it if the new logo uses a different asset or path.
- **Android launcher icons:** The current generated files are `android/app/src/main/res/mipmap-mdpi/ic_launcher.png`, `ic_launcher_round.png`, and `ic_launcher_foreground.png`, with the same three names under `mipmap-hdpi`, `mipmap-xhdpi`, `mipmap-xxhdpi`, and `mipmap-xxxhdpi`. The adaptive-icon XML files are `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml` and `ic_launcher_round.xml`. Android currently points to these launcher resources from `android/app/src/main/AndroidManifest.xml`.
- **Windows Electron icon:** `electron-builder.config.cjs` does not currently set a Windows icon, and there is no project Electron icon asset. Create `electron/Locatelly.ico` and set `win.icon` to that path in `electron-builder.config.cjs`. Use a multi-size `.ico` that includes a 256×256 image. The current `files: ["electron/**/*", "package.json"]` packaging rule includes that asset.

### Replace and rebuild

1. Prepare a clean, square, transparent PNG master at 1024×1024 pixels. Keep the mark centered with padding so it is not clipped by circular Android masks. Export `public/Locatelly-192.png` at exactly 192×192 and `public/Locatelly-512.png` at exactly 512×512; update `public/Locatelly.svg` and the browser UI references if appropriate.
2. For Android, either replace every listed `mipmap-*` launcher image carefully, or use the Capacitor asset generator. For the generator, add a 1024×1024 `resources/icon.png`, then run `npx @capacitor/assets generate --android`; inspect the generated launcher files before building. This generator package is not currently listed in `package.json`.
3. After changing the web assets, run `npm run build` and deploy the updated website. `capacitor.config.ts` sets `webDir` to `public`; when `LOCATELLY_URL` is configured, the Android wrapper loads the deployed HTTPS website, so publishing the site is required for its web UI/logo changes to appear.
4. To refresh the Android project and build a debug APK, set `LOCATELLY_URL` to the deployed HTTPS site, then run `npx cap sync android`. From the repository root, run `Set-Location android` and then `.\gradlew.bat assembleDebug`. The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.
5. The repository also has a shortcut script that syncs and builds the debug APK: set `$env:LOCATELLY_URL="https://your-deployed-site.example"` in PowerShell, then run `npm run mobile:android:apk`. This script already runs `cap sync android` and `gradlew.bat assembleDebug`.
6. To rebuild the Windows installer with the new `.ico`, set `LOCATELLY_URL` to the deployed HTTPS site and run `npm run desktop:build:win`. This uses `electron-builder.config.cjs` and writes the installer under `release/`.

## 4. Quick verification checklist

- [ ] A free signed-in user sees the configured pop-up ad; turning the central ad setting off hides it.
- [ ] After a successful membership payment and webhook confirmation, the user's profile shows an active membership and no pop-up ads appear for that user. An expired membership no longer hides ads.
- [ ] A signed-in user can claim the daily check-in once; the coin balance increases by the configured reward, a second same-day claim is rejected, and the next UTC day is claimable.
- [ ] `#00008B` is the default background, readable text and controls have sufficient contrast, and Midnight Ocean, Soft Twilight, and Forest Calm switch cleanly and persist as intended.
- [ ] The new logo appears on the welcome screen, web header, browser/PWA icon, and installed home-screen icon.
- [ ] The new logo appears in the rebuilt Android debug APK launcher icon and in the rebuilt Windows installer/app icon.
