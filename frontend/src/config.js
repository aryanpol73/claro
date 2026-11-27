/**
 * Centralized API configuration for Claro.
 * Dynamically resolves API base address for localhost, local network (mobile devices),
 * or production deployments.
 */

/**
 * Centralized API configuration for Claro.
 * Dynamically resolves API base address for localhost, local network (mobile devices),
 * Vite dev proxy, or production deployments.
 */

export function getApiBase() {
  if (typeof window === "undefined") {
    return "http://127.0.0.1:8000";
  }

  // Allow explicit override via environment variable if provided
  if (import.meta.env?.VITE_API_BASE) {
    return import.meta.env.VITE_API_BASE.replace(/\/+$/, "");
  }

  // Same origin when served through backend directly
  if (window.location.port === "8000") {
    return "";
  }

  // Any Vite development server or preview port (5173, 5174, 5175, 4173, etc.)
  // Vite dev server proxy handles forwarding /health, /documents, /upload, etc. to backend.
  // Returning "" avoids cross-origin CORS errors, IPv4/IPv6 mismatches, and Private Network Access blocks.
  if (
    import.meta.env?.DEV ||
    ["5173", "5174", "5175", "5176", "4173", "3000"].includes(window.location.port)
  ) {
    return "";
  }

  // Localhost fallback when not on port 8000
  if (
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1"
  ) {
    return "";
  }

  // If accessing from a mobile device on local Wi-Fi (e.g. 192.168.x.x)
  if (
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1" &&
    window.location.hostname !== ""
  ) {
    // If not on backend port, point to host on port 8000
    if (window.location.port !== "" && window.location.port !== "8000") {
      return `${window.location.protocol}//${window.location.hostname}:8000`;
    }
    return "";
  }

  return "http://127.0.0.1:8000";
}

export const API_BASE = getApiBase();
