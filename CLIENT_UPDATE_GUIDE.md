# Locatelly Client Update Guide

The current app is a Next.js wrapper around one shared HTML app, not a set of separate React screens: most app UI and its JavaScript live in `public/Locatelly-prototype.html`.

## Client update customization points

- **Pop-up advertisement:** Edit `config/ads.ts` (`enabled`, title, image URL, CTA, display frequency, and cooldown). The public settings are served by `app/api/ads/config/route.ts`; paid members are excluded by the shared popup logic in `public/Locatelly-prototype.html`.
- **Theme palettes:** Change the Settings palette selector and palette CSS variables in `public/Locatelly-prototype.html`. The available palette IDs are `blue`, `green`, `red`, `yellow`, `purple`, `teal`, `black`, and `white`; the current palette is cached in `localStorage` and synchronized through `app/api/account/profile/route.ts`.
- **Membership:** Stripe configuration uses `STRIPE_SECRET_KEY`, `STRIPE_MEMBERSHIP_PRICE_ID`, and `STRIPE_WEBHOOK_SECRET`; manual server activation requires `MEMBERSHIP_ADMIN_KEY`. Add these to the deployment environment, not client-side code. The membership and daily check-in schema/RPCs are in `supabase/migrations/20261207000000_membership_themes_checkins.sql`.
- **Daily check-in reward:** The reward amount and 24-hour/streak logic are in the `claim_tag_daily_checkin` database function in that migration. Its authenticated API route is `app/api/account/checkin/route.ts`.

Apply the Supabase migration before deploying the related API updates.

## Membership check-ins and pop-up ads

### What is already here

- The sign-in and guest welcome screen is `#welcome-screen`; its form is `#account-auth-form` and calls `handleAccountAuth()`.
- The account and appearance settings are in `#view-settings`. The cosmetic shop is `#view-shop`; it is rendered by `renderShop()`.
- Signed-in account state is loaded by `loadAccountProfile()` in `public/Locatelly-prototype.html`, through `app/api/account/profile/route.ts`.
- Supabase table `public.tag_profiles` already stores `user_id`, `coins`, `unlocked_items`, and `customizations`. The migration that creates it is `supabase/migrations/20261107000000_locatelly_accounts_rewards_cosmetics.sql`.
- A successful secure item return awards 100 coins to `tag_profiles.coins` in the `complete_tag_handoff` database function in that migration. Cosmetic purchases use the same balance through `purchase_tag_cosmetic`.
- Membership fields and the server-owned daily check-in/payment-event functions are in `supabase/migrations/20261207000000_membership_themes_checkins.sql`.

### Membership and payment handling

1. The shop membership card lives in `#view-shop` in `public/Locatelly-prototype.html`; checkout is created by `app/api/membership/checkout/route.ts`.
2. Set `STRIPE_SECRET_KEY`, `STRIPE_MEMBERSHIP_PRICE_ID`, and `STRIPE_WEBHOOK_SECRET` in the server environment. Configure Stripe to send `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted` events to `/api/membership/webhook`.
3. The webhook verifies Stripe's signature and calls the idempotent `process_tag_membership_event` database function. A separately protected manual activation endpoint is available at `app/api/membership/activate/route.ts`; configure its server-only `MEMBERSHIP_ADMIN_KEY` and never expose that key to the browser.
4. The profile API reports only currently active memberships. Checkout return status is refreshed from that profile; a browser redirect alone never grants membership.

### Daily check-ins and coin rewards

1. The shop check-in panel uses the existing profile coin balance. `app/api/account/checkin/route.ts` authenticates the user and invokes `claim_tag_daily_checkin`.
2. The database function locks the profile, enforces a 24-hour interval using server time, calculates a consecutive UTC-date streak, and adds 25 coins atomically. Adjust the reward in the function's `v_reward` declaration.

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
- [ ] A signed-in member can claim 25 coins after each 24-hour interval; the database rejects early claims and updates streaks.
- [ ] `#00008B` is the default background; Blue, Green, Red, Yellow, Purple, and Teal palettes switch and persist independently of light/dark appearance settings.
- [ ] Updating `config/ads.ts` changes popup content, enablement, frequency, and cooldown.
- [ ] The new logo appears on the welcome screen, web header, browser/PWA icon, and installed home-screen icon.
- [ ] The new logo appears in the rebuilt Android debug APK launcher icon and in the rebuilt Windows installer/app icon.
