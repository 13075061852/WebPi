import { pathToFileURL } from "node:url";
import { resolvePiSdkEntry } from "./pi-runtime.mjs";

let pi = null;
let loading;

/** Load the Pi SDK version bundled and tested with this app (cached singleton). */
export async function loadPi() {
  if (pi) return pi;
  loading ??= import(pathToFileURL(resolvePiSdkEntry()).href).then(sdk => {
    sdk.initTheme?.("dark", false);
    pi = sdk;
    return sdk;
  }).finally(() => { loading = undefined; });
  return loading;
}

/** Return the already-loaded Pi SDK instance synchronously, or null if not yet loaded. */
export function getLoadedPi() {
  return pi;
}
