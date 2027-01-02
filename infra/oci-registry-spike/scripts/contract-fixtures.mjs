import assert from "node:assert/strict";
import { randomUUID, createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const [, , directory, revision] = process.argv;
process.chdir(directory);
const oci = "application/vnd.oci.image.";
const pep = "application/vnd.pep.";
const ref = "org.opencontainers.image.ref.name";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const json = (data) => Buffer.from(JSON.stringify(data));
const path = (layout, digest) => layout + "/blobs/sha256/" + digest.slice(7);
const roots = [];
function blob(mediaType, data) {
  const bytes = Buffer.isBuffer(data) ? data : json(data);
  const digest = "sha256:" + sha(bytes);
  writeFileSync(path("source", digest), bytes);
  return { mediaType, digest, size: bytes.length };
}

const annotations = {
  "me.robbiepalmer.fixture": randomUUID(),
  "org.opencontainers.image.source": "https://github.com/Robbie-Palmer/hq",
  "org.opencontainers.image.revision": revision,
  "org.opencontainers.image.version": "0.1.0",
  "me.robbiepalmer.owner": "project:personal-engineering-platform",
  "me.robbiepalmer.contract": "1",
};
function bundle(type, files) {
  const layers = Object.entries(files).map(([title, descriptor]) => ({
    ...descriptor,
    annotations: { "org.opencontainers.image.title": title },
  }));
  return manifest(layers, pep + type + ".v1");
}

function manifest(layers, artifactType, subject, config = blob(oci + "empty.v1+json", {})) {
  const mediaType = oci + "manifest.v1+json";
  return blob(mediaType, {
    schemaVersion: 2,
    mediaType,
    config,
    layers,
    artifactType,
    subject,
    annotations,
  });
}

function archive(file, flags) {
  return execFileSync("/usr/bin/tar", [flags, "-", file], { env: { PATH: "/usr/bin:/bin" } });
}

function imageIndex() {
  const mediaType = oci + "index.v1+json";
  writeFileSync("marker", "fixture");
  const layer = blob(oci + "layer.v1.tar", archive("marker", "-cf"));
  const manifests = ["amd64", "arm64"].map((architecture) => {
    const platform = { os: "linux", architecture };
    const config = blob(oci + "config.v1+json", {
      ...platform,
      rootfs: { type: "layers", diff_ids: [layer.digest] },
    });
    return { ...manifest([layer], undefined, undefined, config), platform };
  });
  return blob(mediaType, { schemaVersion: 2, mediaType, manifests, annotations });
}

function build() {
  mkdirSync("source/blobs/sha256", { recursive: true });
  writeFileSync("source/oci-layout", json({ imageLayoutVersion: "1.0.0" }));
  const chart = readFileSync("oci-registry-spike-0.1.0.tgz");
  const weights = blob("application/octet-stream", Buffer.from("synthetic weights"));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  writeFileSync("trusted.pem", publicKey.export({ type: "spki", format: "pem" }));
  const releases = {
    image: imageIndex(),
    chart: manifest(
      [blob("application/vnd.cncf.helm.chart.content.v1.tar+gzip", chart)],
      undefined,
      undefined,
      blob("application/vnd.cncf.helm.config.v1+json", {
        name: "oci-registry-spike",
        version: "0.1.0",
        apiVersion: "v2",
        appVersion: "1.0.0",
        type: "application",
        description: "Bounded Helm OCI interoperability fixture",
      }),
    ),
    model: bundle("model", {
      "weights.bin": weights,
      "metadata.json": blob(pep + "model.metadata.v1+json", {
        format: "fixture",
        license: "CC0-1.0",
        dvc: { revision, path: "weights.bin", digest: weights.digest },
      }),
    }),
    worker: bundle("worker", {
      "index.js": blob("text/javascript", Buffer.from("export default {fetch(){return new Response('ok')}}")),
      "worker.json": blob("application/json", { main: "index.js", runtime: "workerd", assets: [] }),
    }),
    release: bundle("release", {
      "release.tar.gz": blob("application/gzip", archive("oci-registry-spike-0.1.0.tgz", "-czf")),
      "checksums.json": blob("application/json", {
        target: "any",
        files: { "oci-registry-spike-0.1.0.tgz": sha(chart) },
      }),
    }),
  };
  for (const [name, subject] of Object.entries(releases)) {
    roots.push({ ...subject, annotations: { [ref]: name } });
    const sbom = manifest(
      [
        blob("application/spdx+json", {
          spdxVersion: "SPDX-2.3",
          SPDXID: "SPDXRef-DOCUMENT",
          dataLicense: "CC0-1.0",
          name,
          documentNamespace: "https://robbiepalmer.me/fixtures/" + subject.digest,
          creationInfo: { creators: ["Tool: pep-fixture"], created: "2027-01-01T00:00:00Z" },
        }),
      ],
      "application/spdx+json",
      subject,
    );
    const statement = blob("application/vnd.in-toto+json", {
      _type: "https://in-toto.io/Statement/v1",
      subject: [{ name, digest: { sha256: subject.digest.slice(7) } }],
      predicateType: "https://robbiepalmer.me/fixtures/build/v1",
      predicate: { builder: "fixture", revision, sbom: sbom.digest },
    });
    const attestation = manifest([statement], statement.mediaType, subject);
    const signature = sign(null, readFileSync(path("source", statement.digest)), privateKey);
    roots.push(
      sbom,
      attestation,
      manifest([blob("application/octet-stream", signature)], pep + "signature.v1", subject),
    );
  }
  writeFileSync("source/index.json", json({ schemaVersion: 2, manifests: roots }));
}

function restored({ digest, size }) {
  const bytes = readFileSync(path("restored", digest));
  assert.equal(bytes.length, size);
  assert.equal("sha256:" + sha(bytes), digest);
  return bytes;
}

function check() {
  const expected = JSON.parse(readFileSync("source/index.json")).manifests;
  const inventory = JSON.parse(readFileSync("restored/index.json")).manifests;
  for (const descriptor of expected) {
    assert(
      inventory.some((entry) => entry.digest === descriptor.digest),
      descriptor.digest,
    );
    const root = JSON.parse(restored(descriptor));
    for (const child of root.manifests ?? [descriptor]) {
      const data = JSON.parse(restored(child));
      restored(data.config);
      data.layers.forEach(restored);
    }
  }
  const manifests = expected.map((entry) => JSON.parse(restored(entry)));
  for (const { digest } of expected.filter((entry) => entry.annotations?.[ref])) {
    const evidence = manifests.filter((entry) => entry.subject?.digest === digest);
    assert.equal(evidence.length, 3);
    const payload = (type) =>
      restored(evidence.find((entry) => entry.artifactType === type).layers[0]);
    const statement = payload("application/vnd.in-toto+json");
    assert(verify(null, statement, readFileSync("trusted.pem"), payload(pep + "signature.v1")));
    assert.equal(JSON.parse(statement).subject[0].digest.sha256, digest.slice(7));
    assert.equal(
      JSON.parse(statement).predicate.sbom,
      expected.find(
        (_, i) =>
          manifests[i].subject?.digest === digest &&
          manifests[i].artifactType === "application/spdx+json",
      ).digest,
    );
  }
  console.log("Verified five roots, both platforms and fifteen subject-bound evidence manifests.");
}
if (revision === "verify") check();
else build();
