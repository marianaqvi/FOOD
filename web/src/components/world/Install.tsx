"use client";
import { useEffect } from "react";

/** Registers the service worker where the browser allows it (HTTPS or localhost). */
export default function Install() {
  useEffect(() => {
    if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  return null;
}
