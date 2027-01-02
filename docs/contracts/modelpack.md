# Model releases

DVC owns the pipeline, working storage and reproducibility. Publish a deployable
output by digest under the [OCI contract](oci-artifacts-v1.md). Keep the
existing ModelPack manifest as the source of checkpoint revisions, file hashes,
licence and usage restrictions. An evaluation-only input stays evaluation-only.

Use [ModelPack v0.0.7](https://github.com/modelpack/model-spec/tree/v0.0.7)
and KitOps 1.16.0 with `--use-model-pack --layer-format raw`. Check ordered
`modelfs.diffIds` against uncompressed bytes and preserve each
`org.cncf.model.filepath`. Reject absent or mismatched files.

| Kitfile field | Contents |
| --- | --- |
| `model` | Weights, framework, format and licence |
| `model.parts` | Configuration and tokenizer files with type `config` |
| `code` | Inference entry point |
| `docs` | Model card, upstream manifest, DVC lock with output hashes, environment lock and evaluation report tied to the source revision |
| `datasets` | Access-controlled dataset reference and immutable revision only. Exclude private samples, credentials and signed URLs. |

Run `mise //infra/oci-registry-spike:install` followed by
`mise //infra/oci-registry-spike:modelpack:test`. The upstream config schema
checks the writing models and the synthetic package. KitOps and ORAS test
selective retrieval, full restoration and promotion without repacking.
The R2 canary uses the same package test with an ephemeral registry login.
Its disposable key proves signature transport only.

Treat the original `application/vnd.pep.model.v1` fixture as a transport
example. Publish new models in ModelPack. Before changing either pin,
validate old and new fixtures, diff layer paths and hashes, and test both
consumer versions. Repack incompatible releases under new digests, sign
again and retain the originals until all consumers migrate.
