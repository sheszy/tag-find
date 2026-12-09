"use client";

import { useEffect, useRef, useState } from "react";

export default function AuthCallback() {
  const started = useRef(false);
  const [message, setMessage] = useState("Completing Google sign-in…");
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    async function completeSignIn() {
      try {
        const callbackUrl = new URL(window.location.href);
        const callbackHash = new URLSearchParams(callbackUrl.hash.slice(1));
        const providerError =
          callbackUrl.searchParams.get("error_description") ||
          callbackUrl.searchParams.get("error") ||
          callbackHash.get("error_description") ||
          callbackHash.get("error");
        const code = callbackUrl.searchParams.get("code");
        const codeVerifier =
          localStorage.getItem("locatelly_google_code_verifier") ||
          sessionStorage.getItem("locatelly_google_code_verifier");
        window.history.replaceState(null, "", "/auth/callback");
        localStorage.removeItem("locatelly_google_code_verifier");
        sessionStorage.removeItem("locatelly_google_code_verifier");
        if (providerError) throw new Error(providerError);

        let session: { accessToken: string; refreshToken: string; expiresIn: number };
        let user: { id?: string; email?: string } | null = null;
        if (code) {
          if (!codeVerifier) {
            throw new Error("The Google sign-in session expired. Please try again.");
          }
          const response = await fetch("/api/account/auth", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "oauth-exchange", code, codeVerifier }),
            cache: "no-store",
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok || !result.session?.accessToken || !result.session?.refreshToken) {
            throw new Error(result.error || "Could not finish Google sign-in.");
          }
          session = result.session;
          user = result.user || null;
        } else {
          const accessToken = callbackHash.get("access_token") || callbackUrl.searchParams.get("access_token");
          const refreshToken = callbackHash.get("refresh_token") || callbackUrl.searchParams.get("refresh_token");
          if (!accessToken || !refreshToken) {
            throw new Error("The Google sign-in response did not include a session.");
          }
          session = {
            accessToken,
            refreshToken,
            expiresIn: Number(callbackHash.get("expires_in") || callbackUrl.searchParams.get("expires_in") || 3600),
          };
        }

        const expiresIn = Number(session.expiresIn || 3600);
        if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
          throw new Error("The Google sign-in session had an invalid expiry.");
        }
        localStorage.setItem("locatelly_account_session", JSON.stringify({
          ...session,
          ...(user ? { user } : {}),
          expiresAt: Date.now() + expiresIn * 1000,
        }));
        window.location.replace("/");
      } catch (error) {
        localStorage.removeItem("locatelly_google_code_verifier");
        sessionStorage.removeItem("locatelly_google_code_verifier");
        localStorage.removeItem("locatelly_google_onboarding_pending");
        setHasError(true);
        setMessage(error instanceof Error ? error.message : "Could not finish Google sign-in.");
      }
    }

    void completeSignIn();
  }, []);

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "24px", background: "#f7f0dd", color: "#1e293b" }}>
      <section style={{ width: "min(100%, 440px)", border: "3px solid #1e293b", background: "#fffaf0", padding: "28px", boxShadow: "8px 8px 0 #1e293b" }}>
        <h1 style={{ margin: 0, fontSize: "24px" }}>Locatelly sign-in</h1>
        <p role={hasError ? "alert" : "status"} style={{ lineHeight: 1.6 }}>{message}</p>
        {hasError && <a href="/" style={{ color: "#047857", fontWeight: 700 }}>Return to Locatelly</a>}
      </section>
    </main>
  );
}
