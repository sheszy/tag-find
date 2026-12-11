"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import "@capacitor/geolocation";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

export function PrototypeFrame({ src }: { src: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const installPromptRef = useRef<InstallPromptEvent | null>(null);
  const pendingOAuthCallbackRef = useRef<string | null>(null);

  const fallbackShareImages = async (
    images: Array<{ fileName: string; dataUrl: string }>,
    title: string,
    postShareStatus: (status: { message?: string; error?: string }) => void,
  ) => {
    const files = images.map(({ fileName, dataUrl }) => {
      const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      return new File([new Blob([bytes], { type: "image/png" })], fileName, { type: "image/png" });
    });

    if (typeof navigator.share === "function" && navigator.canShare?.({ files })) {
      try {
        await navigator.share({
          title,
          text: "Choose Print, Save, or another app to use this Locatelly PNG.",
          files,
        });
        postShareStatus({ message: "Locatelly images shared successfully." });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          postShareStatus({ message: "Image sharing was canceled." });
          return;
        }
      }
    }

    files.forEach((file, index) => {
      const objectUrl = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = file.name;
      link.style.display = "none";
      document.body.appendChild(link);
      window.setTimeout(() => {
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      }, index * 250);
    });
    postShareStatus({
      message: files.length === 1
        ? "Native file sharing is unavailable; the PNG download has started."
        : `Native file sharing is unavailable; ${files.length} PNG downloads have started.`,
    });
  };

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const syncThemeBackground = () => {
      const color = localStorage.getItem("locatelly_custom_background");
      document.documentElement.style.setProperty(
        "--app-background",
        color && /^#[0-9a-f]{6}$/i.test(color) ? color : "#00008B",
      );
    };

    const syncAccountSession = () => {
      const frameWindow = frame.contentWindow;
      if (!frameWindow) return;
      const storedSession = localStorage.getItem("locatelly_account_session");
      if (!storedSession) return;
      try {
        const session: unknown = JSON.parse(storedSession);
        if (
          !session
          || typeof session !== "object"
          || !("accessToken" in session)
          || typeof session.accessToken !== "string"
          || !("refreshToken" in session)
          || typeof session.refreshToken !== "string"
        ) {
          return;
        }
        frameWindow.postMessage(
          { type: "locatelly-account-session", session },
          window.location.origin,
        );
      } catch (error) {
        console.error("Could not read the saved Locatelly account session:", error);
      }
    };

    const handleAccountSessionStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === "locatelly_account_session") {
        syncAccountSession();
      }
    };

    const handleLoad = () => {
      setLoading(false);
      syncThemeBackground();
      frame.contentWindow?.postMessage(
        {
          type: "locatelly-install-state",
          outcome: window.matchMedia("(display-mode: standalone)").matches
            ? "installed"
            : installPromptRef.current
              ? "available"
              : "unavailable",
        },
        window.location.origin,
      );
      frame.contentWindow?.postMessage(
        {
          type: "locatelly-native-state",
          isNative: Capacitor.isNativePlatform(),
        },
        window.location.origin,
      );
      syncAccountSession();
      const pendingOAuthCallback = pendingOAuthCallbackRef.current;
      if (pendingOAuthCallback) {
        frame.contentWindow?.postMessage(
          { type: "locatelly-oauth-callback", url: pendingOAuthCallback },
          window.location.origin,
        );
        pendingOAuthCallbackRef.current = null;
      }
    };

    frame.addEventListener("load", handleLoad);
    window.addEventListener("storage", syncThemeBackground);
    window.addEventListener("storage", handleAccountSessionStorage);
    if (frame.contentDocument?.readyState === "complete") handleLoad();
    return () => {
      frame.removeEventListener("load", handleLoad);
      window.removeEventListener("storage", syncThemeBackground);
      window.removeEventListener("storage", handleAccountSessionStorage);
    };
  }, [src]);

  useEffect(() => {
    const postState = (outcome: string) => {
      frameRef.current?.contentWindow?.postMessage(
        { type: "locatelly-install-state", outcome },
        window.location.origin,
      );
    };

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      installPromptRef.current = event as InstallPromptEvent;
      postState("available");
    };

    const handleInstalled = () => {
      installPromptRef.current = null;
      postState("installed");
    };

    const handledOAuthCallbacks = new Set<string>();
    const handleOAuthCallback = async (url: string) => {
      if (!Capacitor.isNativePlatform()) return;

      let callbackUrl: URL;
      try {
        callbackUrl = new URL(url);
      } catch {
        return;
      }
      if (
        callbackUrl.protocol !== "com.locatelly.app:"
        || callbackUrl.hostname !== "login-callback"
        || handledOAuthCallbacks.has(url)
      ) {
        return;
      }

      handledOAuthCallbacks.add(url);
      try {
        await Browser.close();
      } catch (error) {
        console.error("Could not close the Google sign-in browser:", error);
      }
      const frameWindow = frameRef.current?.contentWindow;
      if (frameWindow && frameRef.current?.contentDocument?.readyState === "complete") {
        frameWindow.postMessage(
          { type: "locatelly-oauth-callback", url },
          window.location.origin,
        );
      } else {
        pendingOAuthCallbackRef.current = url;
      }
    };

    const appUrlListener = Capacitor.isNativePlatform()
      ? App.addListener("appUrlOpen", ({ url }) => {
          void handleOAuthCallback(url);
        })
      : null;

    if (appUrlListener) {
      void appUrlListener
        .then(async () => {
          const launchUrl = await App.getLaunchUrl();
          if (launchUrl?.url) await handleOAuthCallback(launchUrl.url);
        })
        .catch((error) => {
          console.error("Could not register the Locatelly sign-in callback:", error);
        });
    }

    const handleMessage = async (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin
        || event.source !== frameRef.current?.contentWindow
      ) {
        return;
      }

      if (event.data?.type === "locatelly-qr-scan") {
        const scanId = event.data.scanId;
        const scanData = event.data.scanData;
        const language = event.data.language;
        if (
          typeof scanId !== "string"
          || scanId.length < 1
          || scanId.length > 120
          || (scanData !== undefined && (typeof scanData !== "string" || scanData.length > 1800))
          || (language !== undefined && (typeof language !== "string" || !/^(en|es|zh|ja|ko)$/.test(language)))
        ) {
          return;
        }
        const params = new URLSearchParams({ scan_id: scanId });
        if (typeof scanData === "string" && scanData) params.set("scan_data", scanData);
        if (typeof language === "string") params.set("lang", language);
        router.push(`/?${params.toString()}`);
        return;
      }

      if (event.data?.type === "locatelly-native-share-images") {
        const postShareStatus = (status: { message?: string; error?: string }) => {
          frameRef.current?.contentWindow?.postMessage(
            { type: "locatelly-native-share-status", ...status },
            window.location.origin,
          );
        };
        const images = event.data.images;
        if (!Array.isArray(images) || images.length < 1 || images.length > 12) {
          postShareStatus({ error: "The image export contains an invalid number of pages." });
          return;
        }

        const parsedImages: Array<{ fileName: string; dataUrl: string; base64: string }> = [];
        let totalBase64Length = 0;
        for (let index = 0; index < images.length; index += 1) {
          const image: unknown = images[index];
          if (!image || typeof image !== "object") {
            postShareStatus({ error: "The image export is invalid." });
            return;
          }
          const dataUrl = "dataUrl" in image && typeof image.dataUrl === "string" ? image.dataUrl : "";
          const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
          if (!match || match[1].length > 12_000_000) {
            postShareStatus({ error: "The PNG image is invalid or too large to share." });
            return;
          }
          totalBase64Length += match[1].length;
          if (totalBase64Length > 24_000_000) {
            postShareStatus({ error: "The sticker export is too large to share at once." });
            return;
          }
          const fileName = "fileName" in image && typeof image.fileName === "string"
            ? image.fileName.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 100)
            : `locatelly-export-${index + 1}.png`;
          const safeFileName = fileName.endsWith(".png") ? fileName : `${fileName}.png`;
          parsedImages.push({ fileName: safeFileName, dataUrl, base64: match[1] });
        }

        const title = typeof event.data.title === "string"
          ? event.data.title.slice(0, 100)
          : "Locatelly print export";
        const nativeCapacitor = (window as Window & { Capacitor?: typeof Capacitor }).Capacitor;
        const isNativePlatform = nativeCapacitor !== undefined && Capacitor.isNativePlatform();
        const canUseFilesystem = isNativePlatform && Capacitor.isPluginAvailable("Filesystem");
        const canUseNativeShare = isNativePlatform && Capacitor.isPluginAvailable("Share");
        if (!canUseFilesystem || !canUseNativeShare) {
          try {
            await fallbackShareImages(
              parsedImages.map(({ fileName, dataUrl }) => ({ fileName, dataUrl })),
              title,
              postShareStatus,
            );
          } catch (error) {
            postShareStatus({
              error: error instanceof Error ? error.message : "Could not download or share this image.",
            });
          }
          return;
        }

        try {
          const fileUris: string[] = [];
          for (let index = 0; index < parsedImages.length; index += 1) {
            const image = parsedImages[index];
            const file = await Filesystem.writeFile({
              path: `${Date.now()}-${index + 1}-${image.fileName}`,
              data: image.base64,
              directory: Directory.Cache,
            });
            fileUris.push(file.uri);
          }
          await Share.share({
            title,
            text: "Choose Print, Save, or another app to use this Locatelly PNG.",
            files: fileUris,
            dialogTitle: "Print or share Locatelly PNG",
          });
          postShareStatus({ message: "Choose Print, Save, or another app from the Android share sheet." });
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") {
            postShareStatus({ message: "Image sharing was canceled." });
            return;
          }
          console.warn("Native Locatelly image sharing failed; using browser download fallback.", error);
          try {
            await fallbackShareImages(
              parsedImages.map(({ fileName, dataUrl }) => ({ fileName, dataUrl })),
              title,
              postShareStatus,
            );
          } catch (fallbackError) {
            postShareStatus({
              error: fallbackError instanceof Error
                ? fallbackError.message
                : "Could not download or share this image.",
            });
          }
        }
        return;
      }

      if (
        event.data?.type === "locatelly-oauth-open"
        || event.data?.type === "locatelly-external-open"
      ) {
        if (!Capacitor.isNativePlatform() || typeof event.data.url !== "string") return;
        const isOAuth = event.data.type === "locatelly-oauth-open";
        try {
          const externalUrl = new URL(event.data.url);
          if (
            externalUrl.protocol !== "https:"
            || (isOAuth && externalUrl.pathname !== "/auth/v1/authorize")
          ) {
            throw new Error(isOAuth ? "The Google sign-in URL is invalid." : "The checkout URL is invalid.");
          }
          await Browser.open({ url: externalUrl.toString() });
        } catch (error) {
          frameRef.current?.contentWindow?.postMessage(
            {
              type: isOAuth ? "locatelly-oauth-status" : "locatelly-external-status",
              error: error instanceof Error
                ? error.message
                : isOAuth ? "Could not open Google sign-in." : "Could not open the checkout.",
            },
            window.location.origin,
          );
        }
        return;
      }

      if (event.data?.type === "locatelly-theme-background") {
        const color = event.data.color;
        if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) {
          document.documentElement.style.setProperty("--app-background", color);
        }
        return;
      }

      if (event.data?.type === "locatelly-pull-refresh") {
        router.refresh();
        frameRef.current?.contentWindow?.postMessage(
          { type: "locatelly-pull-refresh-complete" },
          window.location.origin,
        );
        return;
      }

      if (event.data?.type !== "locatelly-install-request") return;

      const prompt = installPromptRef.current;
      if (!prompt) {
        postState("unavailable");
        return;
      }

      installPromptRef.current = null;
      try {
        await prompt.prompt();
        const choice = await prompt.userChoice;
        postState(choice.outcome);
      } catch (error) {
        console.error("Could not open the Locatelly install prompt:", error);
        postState("error");
      }
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleInstalled);
    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleInstalled);
      window.removeEventListener("message", handleMessage);
      if (appUrlListener) {
        void appUrlListener
          .then((listener) => listener.remove())
          .catch((error) => {
            console.error("Could not remove the Locatelly sign-in callback listener:", error);
          });
      }
    };
  }, [router]);

  return (
    <div className="frame-shell" aria-busy={loading}>
      {loading && (
        <div className="frame-skeleton" role="status" aria-label="Loading Locatelly">
          <div className="frame-skeleton-header skeleton-block" />
          <div className="frame-skeleton-grid">
            <div className="skeleton-block" />
            <div className="skeleton-block" />
            <div className="skeleton-block" />
          </div>
          <div className="skeleton-block frame-skeleton-content" />
          <span className="sr-only">Loading your saved Locatelly dashboard…</span>
        </div>
      )}
      <iframe
        ref={frameRef}
        className="app-frame"
        src={src}
        title="Locatelly dashboard"
        allow="camera; geolocation; accelerometer; gyroscope"
        onLoad={() => setLoading(false)}
      />
    </div>
  );
}
