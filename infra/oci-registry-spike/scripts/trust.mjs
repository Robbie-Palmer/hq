import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { kind, port, revision } = JSON.parse(readFileSync("fixture.json"));
assert(["image", "chart", "worker", "npm", "model"].includes(kind));
assert.match(port, /^[1-9][0-9]{0,4}$/);
assert(Number(port) <= 65535);
assert.match(revision, /^[a-f0-9]{40}$/);
const repository = "127.0.0.1:" + Number(port) + "/spike/" + (kind === "model" ? "modelpack" : "trust");
function pin(value) {
  assert.match(value, /^sha256:[a-f0-9]{64}$/);
  return repository + "@" + value;
}
// Build the registry pin from the producer's exact manifest bytes.
const hash = (data) => createHash("sha256").update(data).digest("hex");
const expected = readFileSync("expected.json");
const digest = "sha256:" + hash(expected);
const reference = pin(digest);
const oras = fileURLToPath(new URL("../.cache/bin/oras", import.meta.url));
const cosign = fileURLToPath(new URL("../.cache/bin/cosign", import.meta.url));
const env = { PATH: "/usr/bin:/bin", HOME: process.env.HOME, COSIGN_PASSWORD: "" };
const ca = "../server.crt";
const json = (value) => Buffer.from(JSON.stringify(value));
function fetchManifest(value) {
  return execFileSync(oras, ["manifest", "fetch", "--ca-file", ca, "--", pin(value)], { env });
}
function fetchBlob(value) {
  return execFileSync(oras, ["blob", "fetch", "--ca-file", ca, "-o", "-", "--", pin(value)], { env });
}
const evidenceType = "application/vnd.pep.trust.fixture.v1";
const bundle = "application/vnd.dev.sigstore.bundle.v0.3+json";
const types = {
  sbom: "application/spdx+json",
  tests: "application/json",
  provenance: "application/vnd.in-toto+json",
  signature: bundle,
  receipt: "application/vnd.in-toto+json",
  approval: bundle,
};
const source = "https://github.com/Robbie-Palmer/hq";
const subject = [{ name: repository, digest: { sha256: digest.slice(7) } }];
const statement = (predicateType, predicate) => ({
  _type: "https://in-toto.io/Statement/v1", subject, predicateType, predicate,
});
const root = fetchManifest(digest);
assert.deepEqual(root, expected);
const manifest = JSON.parse(root);
const created = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const sbom = json({
  spdxVersion: "SPDX-2.3", dataLicense: "CC0-1.0", SPDXID: "SPDXRef-DOCUMENT",
  name: kind, documentNamespace: source + "/spdx/" + digest.slice(7),
  creationInfo: { created, creators: ["Tool: pep-trust-fixture"] },
  packages: [{
    name: kind, SPDXID: "SPDXRef-root", downloadLocation: "NOASSERTION",
    filesAnalyzed: false, checksums: [{ algorithm: "SHA256", checksumValue: digest.slice(7) }],
  }],
  documentDescribes: ["SPDXRef-root"],
});
const tests = json({ check: "registry-manifest-sha256", digest, passed: true });
const resource = (name, bytes) => ({ name, digest: { sha256: hash(bytes) } });
const provenance = json(statement("https://slsa.dev/provenance/v1", {
  buildDefinition: {
    buildType: source + "/tree/" + revision + "/infra/oci-registry-spike",
    externalParameters: { kind, repository },
    resolvedDependencies: [{ uri: "git+" + source, digest: { gitCommit: revision } }],
  },
  runDetails: {
    builder: { id: source + "/infra/oci-registry-spike/scripts/trust-test.sh" },
    byproducts: [resource("sbom", sbom), resource("tests", tests)],
  },
}));
const receipt = json(statement("https://robbiepalmer.me/pep/promotion/v1", {
  channel: "candidate", created, provenance: resource("provenance", provenance),
}));
function sign(name, output, key) {
  // Disposable keys only. No private inventory or hashes go to a public log.
  execFileSync(cosign, ["sign-blob", "--key", "../" + key + ".key",
    "--use-signing-config=false", "--tlog-upload=false", "--bundle", output, "-y", "--", name], { env });
}
for (const [name, data] of Object.entries({ sbom, tests, provenance, receipt })) writeFileSync(name, data);
sign("provenance", "signature", "cosign");
sign("receipt", "approval", "promotion");
execFileSync(oras, ["attach", "--ca-file", ca, "--artifact-type", evidenceType, "--", reference,
  ...Object.entries(types).map(([name, type]) => name + ":" + type)], { env });

function download() {
  const refs = JSON.parse(execFileSync(oras, [
    "discover", "--ca-file", ca, "--format", "json", "--depth", "1", "--", reference,
  ], { env }));
  const matches = refs.referrers.filter((item) => item.artifactType === evidenceType);
  assert.equal(matches.length, 1);
  const [descriptor] = matches;
  const bytes = fetchManifest(descriptor.digest);
  assert.equal("sha256:" + hash(bytes), descriptor.digest);
  const proof = JSON.parse(bytes);
  assert.equal(proof.artifactType, evidenceType);
  assert.equal(proof.subject.digest, digest);
  assert.equal(proof.subject.size, root.length);
  assert.equal(proof.subject.mediaType, manifest.mediaType);
  assert.equal(proof.layers.length, Object.keys(types).length);
  return Object.fromEntries(Object.entries(types).map(([name, type], index) => {
    const layer = proof.layers[index];
    assert.equal(layer.mediaType, type);
    const data = fetchBlob(layer.digest);
    assert.equal(data.length, layer.size);
    assert.equal("sha256:" + hash(data), layer.digest);
    return [name, data];
  }));
}

function verify(data, signature, key) {
  writeFileSync("received", data);
  writeFileSync("bundle", signature);
  execFileSync(cosign, ["verify-blob", "--key", "../" + key + ".pub", "--offline",
    "--insecure-ignore-tlog", "--bundle", "bundle", "--", "received"], { env, stdio: "pipe" });
}

// Compare against independent build-side expectations, never registry annotations.
function admit(pin, evidence, now, withdrawn) {
  assert.equal(pin, reference);
  assert(!withdrawn.has(digest));
  verify(evidence.provenance, evidence.signature, "cosign");
  verify(evidence.receipt, evidence.approval, "promotion");
  assert.deepEqual(evidence.provenance, provenance);
  assert.deepEqual(evidence.receipt, receipt);
  assert.deepEqual(evidence.sbom, sbom);
  assert.deepEqual(evidence.tests, tests);
  const age = now - Date.parse(JSON.parse(evidence.receipt).predicate.created);
  assert(age >= 0 && age < 86400000);
}
const proof = download();
const now = Date.now();
const revoked = new Set([digest]);
const active = new Set();
admit(reference, proof, now, active);
for (const name of Object.keys(types)) {
  assert.throws(() => admit(reference, { ...proof, [name]: Buffer.from("{}") }, now, active));
}
assert.throws(() => admit(reference, proof, now + 86400000, active));
assert.throws(() => admit(reference, proof, now, revoked));
assert.throws(() => admit(repository + ":latest", proof, now, active));
assert.throws(() => admit(reference, { ...proof, signature: proof.approval }, now, active));

// Exercise a valid signature from the wrong authority over the exact bytes.
sign("provenance", "wrong-role", "promotion");
assert.throws(() => admit(reference, { ...proof, signature: readFileSync("wrong-role") }, now, active));
const forged = JSON.parse(provenance);
forged.predicate.runDetails.builder.id = "https://example.invalid/unapproved";
writeFileSync("unexpected", json(forged));
sign("unexpected", "unexpected-signature", "cosign");
assert.throws(() => admit(reference, {
  ...proof, provenance: json(forged), signature: readFileSync("unexpected-signature"),
}, now, active));
assert.throws(() => admit(reference, proof, 0, active));
for (const name of Object.keys(types)) {
  const incomplete = { ...proof };
  delete incomplete[name];
  assert.throws(() => admit(reference, incomplete, now, active));
}

// Preflight the complete source spec before handing it to a Flux reconciler.
if (kind === "chart") {
  const sourceSpec = { url: "oci://" + repository, ref: { digest } };
  function reconcile(spec, evidence) {
    assert.deepEqual(spec, sourceSpec);
    admit(spec.url.slice(6) + "@" + spec.ref.digest, evidence, now, active);
  }
  reconcile(structuredClone(sourceSpec), proof);
  assert.throws(() => reconcile({ ...sourceSpec, ref: { tag: "latest" } }, proof));
  assert.throws(() => reconcile(sourceSpec, { ...proof, tests: Buffer.alloc(0) }));
}
if (kind === "worker") {
  function stageWorker(evidence) {
    admit(reference, evidence, Date.now(), active);
    const module = manifest.layers.find((layer) => layer.mediaType === "text/javascript");
    const bytes = fetchBlob(module.digest);
    assert.equal("sha256:" + hash(bytes), module.digest);
    writeFileSync("staged.js", bytes);
  }
  assert.throws(() => stageWorker({ ...proof, approval: Buffer.alloc(0) }));
  assert(!existsSync("staged.js"));
  stageWorker(proof);
  assert(existsSync("staged.js"));
}
console.log("Verified " + kind + " and rejected substituted, expired, withdrawn and mutable inputs.");
