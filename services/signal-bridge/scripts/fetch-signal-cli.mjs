// Build-time helper (run by the Dockerfile, never at run time): downloads exactly the signal-cli file named in
// signal-cli.version and refuses to go on unless its SHA-256 equals the one written there.
// usage: node fetch-signal-cli.mjs <version file> <output file>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [versionFile, out] = process.argv.slice(2);
if (!versionFile || !out) throw new Error("usage: fetch-signal-cli.mjs <version file> <output file>");
const fields = Object.fromEntries(
  readFileSync(versionFile, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "" && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]),
);
const { sha256, url, version, file } = fields;
if (!/^[0-9a-f]{64}$/.test(sha256 ?? "")) throw new Error("signal-cli.version: sha256 is missing or malformed");
if (!url?.startsWith("https://github.com/AsamK/signal-cli/releases/download/")) throw new Error("signal-cli.version: url is not an upstream release");
if (file !== `signal-cli-${version}.tar.gz` || !url.endsWith(`/v${version}/${file}`)) throw new Error("signal-cli.version: version, file and url disagree");

const res = await fetch(url, { redirect: "follow" });
if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
const body = Buffer.from(await res.arrayBuffer());
const got = createHash("sha256").update(body).digest("hex");
if (got !== sha256) throw new Error("download refused: the SHA-256 does not match signal-cli.version");
writeFileSync(out, body);
process.stdout.write(`signal-cli ${version}: ${body.length} bytes, SHA-256 checked\n`);
