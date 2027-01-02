import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { purgeAndVerifyObject } from "object-storage";
import { check, type Archive } from "./stores";

export type Remote = {
  account: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: Archive;
};

// The launcher supplies a rehearsal-bucket credential through a private pipe.
// No configurable endpoints, bucket names, prefixes or persistent credentials.
export function remoteCredentials() {
  const account = process.env.REHEARSAL_ACCOUNT_ID;
  check(account && /^[a-f0-9]{32}$/.test(account) && !process.stdin.isTTY, "DVC account");
  const { accessKeyId, secretAccessKey } = JSON.parse(readFileSync(0, "utf8"));
  check(
    typeof accessKeyId === "string" &&
      /^[a-f0-9]{32}$/.test(accessKeyId) &&
      typeof secretAccessKey === "string" &&
      /^[a-f0-9]{64}$/.test(secretAccessKey),
    "DVC credential",
  );
  return { account, accessKeyId, secretAccessKey };
}

// This repository, its cache, and its filesystem remote are disposable.
// Never inherit a workspace or operator's DVC configuration or cloud credentials.
export function sampleStore(cloud?: Remote) {
  const prefix = `dvc-rehearsal/${crypto.randomUUID()}/`;
  let uploaded: string | undefined;
  let attempted: Uint8Array | undefined;
  const binary = join(userInfo().homedir, ".local/bin/dvc");
  const root = mkdtempSync(join(tmpdir(), "inbox-signal-"));
  const repo = join(root, "repo");
  const remote = join(root, "remote");
  const cache = join(root, "cache");
  const reader = join(root, "reader");
  const file = join(repo, "sample.enc");
  const pointer = `${file}.dvc`;
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    XDG_CACHE_HOME: root,
    XDG_CONFIG_HOME: root,
    DVC_NO_ANALYTICS: "1",
    DVC_NO_UPDATE: "1",
    TMPDIR: root,
    ...(cloud && {
      AWS_ACCESS_KEY_ID: cloud.accessKeyId,
      AWS_SECRET_ACCESS_KEY: cloud.secretAccessKey,
      AWS_DEFAULT_REGION: "auto",
      AWS_EC2_METADATA_DISABLED: "true",
    }),
  };
  function dvc(...args: string[]) {
    execFileSync(binary, args, {
      cwd: repo,
      env,
      stdio: "pipe",
      timeout: 30000,
    });
  }
  function copies(store: string) {
    const files = join(store, "files", "md5");
    check(existsSync(files), "DVC store unavailable");
    return readdirSync(files, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  }
  return {
    async stage(bytes: Uint8Array) {
      mkdirSync(repo);
      dvc("init", "--no-scm");
      dvc("cache", "dir", cache);
      if (cloud) {
        const prior = await cloud.bucket.list({ prefix });
        check(!prior.truncated && !prior.objects.length, "nonempty DVC prefix");
        dvc("remote", "add", "-d", "fixture", `s3://inbox-signal-rehearsal/${prefix}`);
        dvc(
          "remote",
          "modify",
          "fixture",
          "endpointurl",
          `https://${cloud.account}.r2.cloudflarestorage.com`,
        );
      } else {
        dvc("remote", "add", "-d", "fixture", remote);
      }
      writeFileSync(file, bytes);
      dvc("add", "sample.enc");
      attempted = bytes;
      dvc("push", "-r", "fixture");
      if (cloud) {
        const list = await cloud.bucket.list({ prefix });
        const key = list.objects[0]?.key;
        check(
          !list.truncated &&
            list.objects.length === 1 &&
            typeof key === "string" &&
            key.startsWith(prefix) &&
            /^files\/md5\/[a-f0-9]{2}\/[a-f0-9]{30}$/.test(key.slice(prefix.length)),
          "DVC remote listing",
        );
        uploaded = key;
        const data = await cloud.bucket.get(key);
        check(data && Buffer.from(data).equals(bytes), "DVC remote ciphertext");
      }
      rmSync(file);
      dvc("cache", "dir", reader);
      dvc("pull", "-r", "fixture");
      check(readFileSync(file).equals(bytes), "DVC readback");
      for (const store of cloud ? [cache, reader] : [cache, reader, remote]) {
        const files = copies(store);
        check(
          files.length === 1 && files[0] && readFileSync(files[0]).equals(bytes),
          "DVC ciphertext",
        );
      }
    },
    async purge() {
      // A previous process may already have removed the pointer or
      // switched to the writer cache before losing its acknowledgement.
      rmSync(file, { force: true });
      rmSync(pointer, { force: true });
      dvc("cache", "dir", reader);
      dvc("gc", "-w", "-f");
      dvc("cache", "dir", cache);
      dvc("gc", "-w", "-c", "-r", "fixture", "-f");
      if (cloud) {
        const list = await cloud.bucket.list({ prefix });
        check(
          uploaded &&
            !list.truncated &&
            !list.objects.length &&
            (await cloud.bucket.get(uploaded)) === null,
          "DVC remote purge",
        );
      }
      check(
        !existsSync(pointer) &&
          !existsSync(file) &&
          copies(cache).length === 0 &&
          copies(reader).length === 0 &&
          (cloud || copies(remote).length === 0),
        "DVC purge",
      );
    },
    async dispose() {
      try {
        // Recover an interrupted upload only in this run's previously empty
        // prefix. Never use fallback cleanup as proof that DVC GC succeeded.
        if (cloud && attempted) {
          const remaining = await cloud.bucket.list({ prefix });
          check(!remaining.truncated && remaining.objects.length <= 1, "DVC orphan inventory");
          const key = remaining.objects[0]?.key;
          if (key) {
            check(
              key.startsWith(prefix) &&
                /^files\/md5\/[a-f0-9]{2}\/[a-f0-9]{30}$/.test(key.slice(prefix.length)),
              "DVC orphan scope",
            );
            const bytes = await cloud.bucket.get(key);
            check(bytes && Buffer.from(bytes).equals(attempted), "DVC orphan ownership");
            await purgeAndVerifyObject(cloud.bucket, key, prefix);
          }
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}
