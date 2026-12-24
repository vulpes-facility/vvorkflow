// The notices of the Android libraries in the APK (docs/conventions/release.md,
// "Third-party notices"): the Licensee report of the runtime classpath of the
// app (app.cash.licensee), the license and notice files inside each library,
// and the standard text of each license. Plain JavaScript with no packages.
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/**
 * The entries of a zip archive, such as a JAR or an AAR, by name. It reads
 * stored and deflated entries, and no ZIP64 archive.
 *
 * @param {Buffer} bytes
 * @returns {Map<string, () => Buffer>}
 */
export function zipEntries(bytes) {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip archive");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50)
      throw new Error("bad central directory");
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const length = bytes.readUInt16LE(at + 28);
    const name = bytes.toString("utf8", at + 46, at + 46 + length);
    const local = bytes.readUInt32LE(at + 42);
    entries.set(name, () => {
      const start =
        local +
        30 +
        bytes.readUInt16LE(local + 26) +
        bytes.readUInt16LE(local + 28);
      const data = bytes.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data);
      throw new Error(`${name}: compression method ${method}`);
    });
    at +=
      46 + length + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return entries;
}

/** A license or notice file, such as `META-INF/NOTICE` or `META-INF/bigint-LICENSE`. */
const licenseFile = /^(.*[-_.])?(licen[cs]e|notice|copying)([-_.][^/]*)?$/i;

/**
 * The license and notice files of a library, also of the code that it
 * includes from other projects, and those of `classes.jar` in an AAR.
 *
 * @param {Buffer} bytes
 * @returns {{ name: string, text: string }[]}
 */
export function libraryFiles(bytes) {
  const files = [];
  for (const [name, read] of zipEntries(bytes)) {
    if (name === "classes.jar") files.push(...libraryFiles(read()));
    else if (
      !name.endsWith("/") &&
      !name.endsWith(".class") &&
      licenseFile.test(name.split("/").at(-1))
    )
      files.push({
        name,
        text: read().toString("utf8").replaceAll("\r\n", "\n").trim(),
      });
  }
  return files;
}

/**
 * @typedef {{ groupId: string, artifactId: string, version: string,
 *   spdxLicenses?: { identifier: string }[],
 *   unknownLicenses?: { name?: string, url?: string }[],
 *   scm?: { url: string } }} Artifact
 */

/** @param {Artifact} artifact */
const coordinate = (artifact) =>
  `${artifact.groupId}:${artifact.artifactId}:${artifact.version}`;

/** @param {Artifact} artifact */
const title = (artifact) =>
  `${artifact.groupId}:${artifact.artifactId} ${artifact.version}`;

/**
 * The libraries of a Licensee report with no accepted license: a library
 * MAY ship when one of its licenses is on the list.
 *
 * @param {Artifact[]} report
 * @param {string[]} accepted
 */
export function refusedLibraries(report, accepted) {
  return report
    .filter(
      (artifact) =>
        !(artifact.spdxLicenses ?? []).some((license) =>
          accepted.includes(license.identifier),
        ),
    )
    .map((artifact) => {
      const licenses = [
        ...(artifact.spdxLicenses ?? []).map((license) => license.identifier),
        ...(artifact.unknownLicenses ?? []).map(
          (license) => license.name ?? license.url ?? "unknown",
        ),
      ];
      return `${title(artifact)} (${licenses.join(", ") || "none"})`;
    });
}

/**
 * The notices of the libraries: each library with its license, the text of
 * each license once, and each license or notice file inside the libraries
 * once, with the libraries that carry it.
 *
 * @param {Artifact[]} report
 * @param {Map<string, string>} libraries the file of each coordinate
 * @param {string[]} accepted
 * @param {(id: string) => string} standardText
 */
export function libraryNotices(report, libraries, accepted, standardText) {
  const rule = "-".repeat(80);
  const artifacts = [...report].sort((a, b) =>
    coordinate(a).localeCompare(coordinate(b)),
  );
  const byLicense = new Map();
  const byFile = new Map();
  const lines = [];
  for (const artifact of artifacts) {
    const ids = (artifact.spdxLicenses ?? [])
      .map((license) => license.identifier)
      .filter((id) => accepted.includes(id));
    lines.push(
      rule,
      title(artifact),
      `License: ${ids.join(" OR ")}`,
      ...(artifact.scm ? [artifact.scm.url] : []),
      "",
    );
    const id = ids[0];
    byLicense.set(id, [...(byLicense.get(id) ?? []), title(artifact)]);
    const file = libraries.get(coordinate(artifact));
    if (!file) continue;
    for (const { name, text } of libraryFiles(readFileSync(file))) {
      const seen = byFile.get(text) ?? { names: new Set(), in: new Set() };
      seen.names.add(name);
      seen.in.add(title(artifact));
      byFile.set(text, seen);
    }
  }
  for (const [id, users] of byLicense)
    lines.push(
      rule,
      `${id}`,
      "",
      "Used by:",
      ...users.map((user) => `- ${user}`),
      "",
      standardText(id).trim(),
      "",
    );
  for (const [text, file] of byFile)
    lines.push(
      rule,
      [...file.names].join(", "),
      "",
      "In:",
      ...[...file.in].map((library) => `- ${library}`),
      "",
      text,
      "",
    );
  return lines.join("\n");
}
