import { PrototypeFrame } from "./prototype-frame";
import { redirect } from "next/navigation";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{
    scan_id?: string;
    scan_data?: string;
    lang?: string;
    code?: string;
    error?: string;
    error_description?: string;
    access_token?: string;
    refresh_token?: string;
    expires_in?: string;
  }>;
}) {
  const search = await searchParams;
  const {
    scan_id: scanId,
    scan_data: scanData,
    lang,
    code,
    error,
    error_description: errorDescription,
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: expiresIn,
  } = search;
  if (code || error || errorDescription || (accessToken && refreshToken)) {
    const callbackParams = new URLSearchParams();
    if (code) callbackParams.set("code", code);
    if (error) callbackParams.set("error", error);
    if (errorDescription) callbackParams.set("error_description", errorDescription);
    if (accessToken) callbackParams.set("access_token", accessToken);
    if (refreshToken) callbackParams.set("refresh_token", refreshToken);
    if (expiresIn) callbackParams.set("expires_in", expiresIn);
    redirect(`/auth/callback?${callbackParams.toString()}`);
  }

  const prototypeParams = new URLSearchParams();
  if (scanId) prototypeParams.set("scan_id", scanId);
  if (scanData) prototypeParams.set("scan_data", scanData);
  if (lang) prototypeParams.set("lang", lang);
  const prototypeUrl = `/Locatelly-prototype.html${prototypeParams.size ? `?${prototypeParams}` : ""}`;

  return (
    <main className="app-shell min-h-dvh w-full">
      <PrototypeFrame src={prototypeUrl} />
    </main>
  );
}
