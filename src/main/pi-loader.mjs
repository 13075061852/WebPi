import { pathToFileURL } from "node:url";
import { resolvePiEntry } from "./pi-runtime.mjs";

let pi = null;

/** Load the Pi SDK version bundled and tested with this app (cached singleton). */
export async function loadPi() {
  if (!pi) {
    pi = await import(pathToFileURL(resolvePiEntry()).href);
    pi.initTheme?.("dark", false);
  }
  return pi;
}

/** Return the already-loaded Pi SDK instance synchronously, or null if not yet loaded. */
export function getLoadedPi() {
  return pi;
}
