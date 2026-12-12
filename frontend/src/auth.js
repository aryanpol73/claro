/**
 * Google sign-in through Supabase, and the fetch wrapper every API call goes through.
 *
 * Accounts are on when VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are set at build
 * time. Without them Claro runs in single-user local mode and nothing here changes requests.
 */
import { createClient } from "@supabase/supabase-js";

const url = import.meta.env?.VITE_SUPABASE_URL?.trim();
const anonKey = import.meta.env?.VITE_SUPABASE_ANON_KEY?.trim();

export const authEnabled = Boolean(url && anonKey);
export const supabase = authEnabled
  ? createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  : null;

let accessToken = null;
const signedOutListeners = new Set();

if (supabase) {
  supabase.auth.getSession().then(({ data }) => { accessToken = data.session?.access_token ?? null; });
  supabase.auth.onAuthStateChange((_event, session) => { accessToken = session?.access_token ?? null; });
}

export function signInWithGoogle() {
  return supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${window.location.origin}${window.location.pathname}` },
  });
}

/** Sign out everywhere (revokes the refresh token). */
export function signOut() {
  return supabase?.auth.signOut();
}

/** Forget the session in this browser only; needs no network, so it works when the session is already dead. */
export function endLocalSession() {
  return supabase?.auth.signOut({ scope: "local" });
}

/** Called when the server says the session is no longer valid. */
export function onSignedOut(listener) {
  signedOutListeners.add(listener);
  return () => signedOutListeners.delete(listener);
}

async function currentToken() {
  if (!supabase) return null;
  if (accessToken) return accessToken;
  const { data } = await supabase.auth.getSession();
  accessToken = data.session?.access_token ?? null;
  return accessToken;
}

/** fetch() with the signed-in user's token attached. */
export async function apiFetch(input, init = {}) {
  const token = await currentToken();
  if (!token) return fetch(input, init);
  const headers = new Headers(init.headers || {});
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401) signedOutListeners.forEach((listener) => listener(token));
  return response;
}

/**
 * Open a stored file in a new tab. With accounts on, a plain link cannot carry the
 * sign-in token, so the file is fetched with it and shown from a local blob URL.
 */
export async function openFile(fileUrl, hash = "") {
  if (!authEnabled) {
    window.open(`${fileUrl}${hash}`, "_blank", "noopener");
    return;
  }
  const tab = window.open("", "_blank");
  try {
    const response = await apiFetch(fileUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blobUrl = URL.createObjectURL(await response.blob());
    if (tab) tab.location.href = `${blobUrl}${hash}`;
    else window.location.assign(`${blobUrl}${hash}`);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  } catch {
    tab?.close();
    alert("Could not open this file. Try again.");
  }
}
