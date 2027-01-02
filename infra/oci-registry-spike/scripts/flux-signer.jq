# Each pod has its own signing key. The promotion verifier runs before key creation.
def client($name; $args):
  {
    name: $name, image: $image, args: $args,
    workingDir: "/keys",
    env: [{name: "COSIGN_PASSWORD", value: ""}, {name: "HOME", value: "/keys"}],
    securityContext: {
      allowPrivilegeEscalation: false, readOnlyRootFilesystem: true,
      capabilities: {drop: ["ALL"]}
    },
    volumeMounts: [
      {name: "keys", mountPath: "/keys"},
      {name: "public", mountPath: "/trust", readOnly: true}
    ]
  };

def registry: ["--registry-cacert", "/trust/ca.crt"];
def pin($digest): "zot.default.svc:5000/pep/config@" + $digest;
def verify: client("verify-builder"; ["verify"] + registry +
  ["--key", "/trust/builder.pub", "-a", "authority=builder", "-a", "audience=recovery", "--insecure-ignore-tlog", pin($digests[0])]);
def sign($index): client("sign-\($index)"; ["sign"] + registry +
  ["--key", "cosign.key", "--yes", "-a", ("authority=" + $role), "-a", "audience=recovery", "--tlog-upload=false", "--use-signing-config=false",
   "--new-bundle-format=false", "--registry-referrers-mode=legacy", pin($digests[$index])]);

if ($digests | length) != (if $role == "builder" then 2 else 1 end)
   or any($digests[]; test("^sha256:[a-f0-9]{64}$") | not)
then error("invalid signer inputs") else
{
  apiVersion: "v1", kind: "Pod", metadata: {name: $role},
  spec: {
    restartPolicy: "Never", activeDeadlineSeconds: 180,
    automountServiceAccountToken: false, enableServiceLinks: false,
    securityContext: {
      runAsNonRoot: true, runAsUser: 65532, runAsGroup: 65532, fsGroup: 65532,
      seccompProfile: {type: "RuntimeDefault"}
    },
    volumes: [
      {name: "keys", emptyDir: {medium: "Memory", sizeLimit: "16Mi"}},
      {name: "public", configMap: {name: (if $role == "builder" then "registry-ca" else "builder-trust" end)}}
    ],
    initContainers: (
      (if $role == "builder" then [] else [verify] end) +
      [client("generate"; ["generate-key-pair"])] +
      [range($digests | length) as $i | sign($i)]
    ),
    containers: [client("public-key"; ["public-key", "--key", "cosign.key"])]
  }
}
end
