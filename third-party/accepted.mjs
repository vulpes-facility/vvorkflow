// The licenses that may ship (`accepted` in about.toml), which cargo-about
// reads, and which the gates of the web packages and of the Android
// libraries read through this function.
import { readFileSync } from "node:fs";

/** @returns {string[]} */
export function acceptedLicenses() {
  const toml = readFileSync(new URL("about.toml", import.meta.url), "utf8");
  const list = /^accepted\s*=\s*\[([\s\S]*?)^\]/m.exec(toml)?.[1] ?? "";
  return [...list.matchAll(/^\s*"([^"]+)"/gm)].map(([, id]) => id);
}
