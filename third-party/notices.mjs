// Writes the third-party notices of each product (docs/conventions/release.md,
// "Third-party notices"). Plain JavaScript with no packages, so that a runner
// with only Node.js and cargo-about can run it.
//
//   node third-party/notices.mjs desktop [--target <triple>]
//   node third-party/notices.mjs android [--gradle <report> --libraries <list>]
//   node third-party/notices.mjs engine --target <triple>
//   node third-party/notices.mjs check
//   node third-party/notices.mjs install
//
// The desktop app and Android also need the web notices, which the build of
// their web bundle writes first (apps/desktop/scripts/notices.ts). The build
// of the APK runs `android` again with the Licensee report of its libraries
// and the file of each library (gen/android/buildSrc, ThirdPartyNotices.kt).
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptedLicenses } from "./accepted.mjs";
import { libraryNotices, refusedLibraries } from "./android-libraries.mjs";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..");
const desktop = join(repository, "apps/desktop");
const output = join(repository, "target/notices");
const config = join(repository, "third-party/about.toml");
const template = join(repository, "third-party/about.hbs");
const cargoAboutVersion = "0.9.3";
// The Tauri CLI puts this release of its GStreamer plugin in each Linux
// package (third-party/gst-plugin-tauri/README.md). A new CLI MUST name the
// release of its plugin here, and that folder MUST hold its manifest.
const gstPlugin = { cli: "2.13.0", release: "0.0.2" };
const gstManifest = "third-party/gst-plugin-tauri/Cargo.toml";

/** Runs a command and gives its result, with its output as text. */
function run(command, args) {
  return spawnSync(command, args, {
    cwd: repository,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
}

function fail(message) {
  console.error(`notices: ${message}`);
  process.exit(1);
}

/** Whether the pinned cargo-about can run. */
function cargoAbout() {
  const version = run("cargo", ["about", "--version"]);
  return (
    version.status === 0 && version.stdout.trim().endsWith(cargoAboutVersion)
  );
}

function hostTarget() {
  return (
    /^host: (\S+)$/m.exec(run("rustc", ["-vV"]).stdout)?.[1] ??
    fail("rustc gives no host target")
  );
}

/**
 * Fails when a lock file has a crate from another source than crates.io.
 * The notices give the page of each crate on crates.io as the place of its
 * source, which MPL-2.0 asks to tell (sections 3.1 to 3.3), and the root
 * package of a manifest of its own gives its repository (`about.hbs`).
 */
function cratesFromRegistry(lockfile) {
  const registry =
    'source = "registry+https://github.com/rust-lang/crates.io-index"';
  const others = readFileSync(join(repository, lockfile), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("source = ") && line !== registry);
  if (others.length > 0)
    fail(
      `${lockfile} has a crate from another source than crates.io (${others[0]}): give the place of its source in third-party/about.hbs`,
    );
}

/**
 * The notices of the crates that `manifest` ships for `target`. cargo-about
 * fails on a license outside the accepted list, with the crate and the line.
 */
function rustNotices(manifest, target) {
  cratesFromRegistry(
    manifest === gstManifest
      ? "third-party/gst-plugin-tauri/Cargo.lock"
      : "Cargo.lock",
  );
  const file = join(
    output,
    "rust",
    `${manifest.replaceAll("/", "_")}-${target}.txt`,
  );
  mkdirSync(dirname(file), { recursive: true });
  const result = run("cargo", [
    "about",
    "generate",
    "--manifest-path",
    manifest,
    "--target",
    target,
    "--locked",
    "--offline",
    "--fail",
    "--config",
    config,
    template,
    "--output-file",
    file,
  ]);
  if (result.status !== 0)
    fail(`cargo-about refused ${manifest} for ${target}:\n${result.stderr}`);
  return readFileSync(file, "utf8").trim();
}

/**
 * The GStreamer plugin of the Tauri CLI in the Linux packages: the plugin
 * and the crates that it includes, from its manifest and its lock file.
 */
function gstPluginNotices(target) {
  const cli = JSON.parse(
    readFileSync(
      join(desktop, "node_modules/@tauri-apps/cli/package.json"),
      "utf8",
    ),
  ).version;
  const manifest = readFileSync(join(repository, gstManifest), "utf8");
  if (
    cli !== gstPlugin.cli ||
    !manifest.includes(`\nversion = "${gstPlugin.release}"\n`)
  )
    fail(
      `the Tauri CLI ${cli} needs the notices of its GStreamer plugin: see third-party/gst-plugin-tauri/README.md`,
    );
  return [
    "-".repeat(80),
    `GStreamer plugin of Tauri (usr/lib/vvorkflow/gstreamer-1.0/libgsttauriasset.so), gst-plugin-tauri ${gstPlugin.release}, with the crates that it includes`,
    "",
    rustNotices(gstManifest, target),
  ].join("\n");
}

/**
 * The components that a product ships outside its Rust graph: the ConPTY
 * binaries of Windows come from a build dependency of the desktop app, and
 * the Tauri CLI adds its GStreamer plugin to the Linux packages.
 */
function otherNotices(product, target) {
  if (product === "desktop" && target.includes("linux"))
    return gstPluginNotices(target);
  if (product !== "desktop" || !target.includes("windows")) return "";
  const metadata = JSON.parse(
    run("cargo", [
      "metadata",
      "--format-version",
      "1",
      "--locked",
      "--offline",
      "--filter-platform",
      target,
    ]).stdout,
  );
  const crate = metadata.packages.find((p) => p.name === "conpty-bin-vendored");
  if (!crate) fail("no conpty-bin-vendored in the graph of Windows");
  return [
    "-".repeat(80),
    `ConPTY (conpty.dll and OpenConsole.exe) of Windows Terminal, from conpty-bin-vendored ${crate.version}`,
    "",
    readFileSync(
      join(dirname(crate.manifest_path), "LICENSE-MICROSOFT"),
      "utf8",
    ).trim(),
  ].join("\n");
}

const products = {
  desktop: {
    label: "desktop app, with its engine",
    manifest: "apps/desktop/src-tauri/Cargo.toml",
    web: "desktop",
    license: true,
    copies: ["apps/desktop/dist/third-party-notices.txt"],
  },
  android: {
    label: "Android app",
    manifest: "apps/desktop/src-tauri/Cargo.toml",
    web: "android",
    target: "aarch64-linux-android",
    license: true,
    copies: [
      "apps/desktop/dist-android/third-party-notices.txt",
      "apps/desktop/src-tauri/gen/android/app/src/main/assets/third-party-notices.txt",
    ],
  },
  // The packages of the engine put LICENSE before these notices
  // (.github/scripts/engine_packages.py), so the notices do not repeat it.
  engine: {
    label: "Linux engine",
    manifest: "crates/vvorkflow-server/Cargo.toml",
    license: false,
    copies: [],
  },
};

/**
 * The text of LICENSE, which the notices of the desktop app and of Android
 * end with: each package carries a copy of the license of vvorkflow.
 */
function projectLicense() {
  return readFileSync(join(repository, "LICENSE"), "utf8")
    .replaceAll("\r\n", "\n")
    .trimEnd();
}

/**
 * The copyright line of vvorkflow, from the "License" section of README.md,
 * and the short statement of its license, which each package carries at the
 * start of its notices.
 */
function projectNotice() {
  const readme = readFileSync(join(repository, "README.md"), "utf8");
  const copyright = (
    readme.replaceAll("\r\n", "\n").split("\n## License\n")[1] ?? ""
  )
    .split("\n")
    .find((line) => line.startsWith("Copyright (C) "));
  if (!copyright)
    fail("README.md has no copyright line in its License section");
  return [
    copyright,
    "",
    "vvorkflow is free software: you can redistribute it and/or modify it",
    "under the terms of the GNU Affero General Public License, version 3 only,",
    "as published by the Free Software Foundation. It is distributed WITHOUT",
    "ANY WARRANTY; see the license for more details.",
  ];
}

function section(title, body) {
  return body
    ? ["=".repeat(80), title, "=".repeat(80), "", body, ""].join("\n")
    : "";
}

/** The standard text of an SPDX license, from the pinned spdx-license-list. */
function standardText(id) {
  return JSON.parse(
    readFileSync(
      join(desktop, "node_modules/spdx-license-list/licenses", `${id}.json`),
      "utf8",
    ),
  ).licenseText;
}

/**
 * The Licensee report of the Android libraries and the file of each one,
 * from `--gradle` and `--libraries`, after the license gate; none for the
 * build of the web bundle, which comes before Gradle.
 */
function androidLibraries(report, list, accepted) {
  if (!report) return undefined;
  const artifacts = JSON.parse(readFileSync(report, "utf8"));
  const refused = refusedLibraries(artifacts, accepted);
  if (refused.length > 0)
    fail(
      `these Android libraries have a license outside third-party/about.toml: ${refused.join(", ")}`,
    );
  const libraries = new Map(
    readFileSync(list, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t")),
  );
  // Each library in the APK has the license data of the report.
  const known = new Set(
    artifacts.map((a) => `${a.groupId}:${a.artifactId}:${a.version}`),
  );
  const missing = [...libraries.keys()].filter((id) => !known.has(id));
  if (missing.length > 0)
    fail(`the Licensee report has no license of ${missing.join(", ")}`);
  return { artifacts, libraries };
}

/** The notices of one product for one target, as one text. */
function notices(name, target, android) {
  const product = products[name];
  const version = JSON.parse(
    readFileSync(join(desktop, "src-tauri/tauri.conf.json"), "utf8"),
  ).version;
  let web = "";
  if (product.web) {
    const file = join(output, product.web, "web.txt");
    if (!existsSync(file))
      fail(
        `${file} is missing: build the web bundle of the ${product.web} app first`,
      );
    web = readFileSync(file, "utf8").trim();
  }
  return [
    `Third-party software in vvorkflow ${version}, ${product.label}`,
    "",
    ...projectNotice(),
    "",
    "This file lists the third-party software that this product includes,",
    product.license
      ? "with the license of each, and ends with the license of vvorkflow."
      : "with the license of each.",
    "",
    section("Web interface", web),
    section("Rust crates", rustNotices(product.manifest, target)),
    section(
      "Android libraries",
      android &&
        libraryNotices(
          android.artifacts,
          android.libraries,
          acceptedLicenses(),
          standardText,
        ),
    ),
    section("Other components", otherNotices(name, target)),
    section("The license of vvorkflow", product.license && projectLicense()),
  ]
    .join("\n")
    .replaceAll("\r\n", "\n");
}

/** Writes the notices file of a product, and its copies in the build. */
function save(name, text) {
  const file = join(output, name, "third-party-notices.txt");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  for (const copy of products[name].copies) {
    mkdirSync(dirname(join(repository, copy)), { recursive: true });
    copyFileSync(file, join(repository, copy));
  }
  console.log(`notices: ${file} (${Math.round(text.length / 1024)} KiB)`);
}

/**
 * Proves the generation of each product and target, with entries that each
 * one must or must not have, and that the gate refuses a license outside the
 * list (third-party/fixtures/gpl-gate).
 */
function check() {
  // Each third-party file in the source of the app has its license beside it.
  const licenses = readdirSync(join(desktop, "src"), {
    recursive: true,
  }).filter((file) => file.endsWith(".LICENSE"));
  const embedded = (files) =>
    files.map((file) =>
      readFileSync(join(desktop, "src", file), "utf8")
        .replaceAll("\r\n", "\n")
        .trim(),
    );
  // PDF.js includes core-js, and only the desktop app has PDF.js.
  const ofPdf = (file) => basename(file) === "core-js.LICENSE";
  const pdf = ["pdfjs-dist ", ...embedded(licenses.filter(ofPdf))];
  const web = [
    "react 19",
    "lucide-react ",
    "@tauri-apps/api ",
    "@fontsource-variable/geist ",
    "@fontsource-variable/geist-mono ",
    "tailwindcss ",
    "The shapes of material-icon-theme ",
    ...embedded(licenses.filter((file) => !ofPdf(file))),
  ];
  const rust = ["- tauri ", "- tokio "];
  const cases = [
    [
      "desktop",
      "x86_64-pc-windows-msvc",
      [...web, ...pdf, ...rust, "ConPTY"],
      ["gst-plugin-tauri"],
    ],
    [
      "desktop",
      "aarch64-apple-darwin",
      [...web, ...pdf, ...rust],
      ["ConPTY", "gst-plugin-tauri"],
    ],
    [
      "desktop",
      "x86_64-apple-darwin",
      [...web, ...pdf, ...rust],
      ["ConPTY", "gst-plugin-tauri"],
    ],
    [
      "desktop",
      "x86_64-unknown-linux-gnu",
      [...web, ...pdf, ...rust, "- gst-plugin-tauri 0.0.2", "- gstreamer 0.25"],
      ["ConPTY"],
    ],
    [
      "android",
      "aarch64-linux-android",
      [...web, ...rust],
      ["ConPTY", "gst-plugin-tauri", ...pdf],
    ],
    [
      "engine",
      "x86_64-unknown-linux-musl",
      ["- tokio "],
      ["- tauri ", "react "],
    ],
    [
      "engine",
      "aarch64-unknown-linux-musl",
      ["- tokio "],
      ["- tauri ", "react "],
    ],
  ];
  // Each package carries the copyright line and the license of vvorkflow:
  // the desktop app and Android in their notices, and the engine in the
  // LICENSE of its packages, before the notices.
  const project = projectNotice().filter(Boolean);
  const license = projectLicense();
  for (const [name, target, wanted, unwanted] of cases) {
    const text = notices(name, target);
    if (text.includes(license) !== products[name].license)
      fail(
        `the ${name} notices for ${target} ${products[name].license ? "have no" : "repeat the"} text of LICENSE`,
      );
    for (const entry of [...project, ...wanted])
      if (!text.includes(entry))
        fail(`the ${name} notices for ${target} have no ${entry}`);
    for (const entry of unwanted)
      if (text.includes(entry))
        fail(`the ${name} notices for ${target} have ${entry}`);
    console.log(
      `notices: ${name} ${target}: ${Math.round(text.length / 1024)} KiB`,
    );
  }
  const gate = run("cargo", [
    "about",
    "generate",
    "--manifest-path",
    "third-party/fixtures/gpl-gate/Cargo.toml",
    "--locked",
    "--offline",
    "--fail",
    "--config",
    config,
    template,
    "--output-file",
    join(output, "gate.txt"),
  ]);
  if (gate.status === 0 || !gate.stderr.includes("gpl-part"))
    fail(`the gate did not refuse the GPL fixture:\n${gate.stderr}`);
  console.log("notices: the gate refuses the GPL fixture");
  // The gate of the Android libraries, on a Licensee report with a library
  // of each kind: an accepted license, a refused one, and an unknown one.
  const refused = refusedLibraries(
    JSON.parse(
      readFileSync(
        join(repository, "third-party/fixtures/gradle-gate/artifacts.json"),
        "utf8",
      ),
    ),
    acceptedLicenses(),
  );
  if (
    refused.join("\n") !==
    "org.example:gpl-part 1.0 (GPL-3.0-only)\norg.example:unknown-part 1.0 (Example License)"
  )
    fail(`the gate of the Android libraries refused: ${refused.join(", ")}`);
  console.log(
    "notices: the gate refuses the GPL and unknown Android libraries",
  );
}

const [name, ...rest] = process.argv.slice(2);
const option = (flag) =>
  rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined;
const target = option("--target");
const install = [
  "install",
  "--locked",
  "--features",
  "cli",
  `cargo-about@${cargoAboutVersion}`,
];
if (name === "install") {
  const result = spawnSync("cargo", install, {
    cwd: repository,
    stdio: "inherit",
  });
  process.exit(result.status ?? 1);
}
if (name !== "check" && !products[name])
  fail(
    "usage: notices.mjs desktop|android|engine|check|install [--target <triple>]",
  );
if (name === "engine" && !target) fail("the engine needs --target <triple>");
// The gate of the Android libraries needs no cargo-about.
const android = androidLibraries(
  option("--gradle"),
  option("--libraries"),
  acceptedLicenses(),
);
if (!cargoAbout()) {
  const message = `cargo-about ${cargoAboutVersion} is not installed (cargo ${install.join(" ")})`;
  // A development build has a short note in place of the notices. A release
  // sets VVORKFLOW_NOTICES=required, and the engine always needs them.
  if (
    name !== "check" &&
    name !== "engine" &&
    process.env.VVORKFLOW_NOTICES !== "required"
  ) {
    console.warn(`notices: ${message}; this build has a note in their place`);
    save(
      name,
      `This development build of vvorkflow has no third-party notices: cargo-about ${cargoAboutVersion} was not installed when it was built.\n`,
    );
    process.exit(0);
  }
  fail(message);
}
// --offline needs the crates of every target, also those of another system.
const triple =
  name === "check"
    ? undefined
    : (target ?? products[name].target ?? hostTarget());
const manifests =
  name === "check" || (name === "desktop" && triple.includes("linux"))
    ? ["Cargo.toml", gstManifest]
    : ["Cargo.toml"];
for (const manifest of manifests)
  if (
    run("cargo", ["fetch", "--locked", "--manifest-path", manifest]).status !==
    0
  )
    fail(`cargo fetch failed for ${manifest}`);
if (name === "check") check();
else save(name, notices(name, triple, android));
