# WSI analysis dataset

This project versions a small CPTAC-COAD computational-pathology dataset and
the tiles derived from it. DVC stores both datasets in the private Cloudflare
R2 `dvc` bucket. Its S3-compatible API is why the committed remote starts with
`s3://`; the custom `endpointurl` sends every DVC request to R2.

The current sample contains two IDC cases. Derived tiles exist for one slide.
See [`dataset.json`](dataset.json) for provenance, attribution, licensing, and
intended-use notes.

## Setup

Run commands through mise from any directory in the repository:

```bash
mise run //ml-pipelines/wsi-analysis:sync
mise run //ml-pipelines/wsi-analysis:pull
mise run //ml-pipelines/wsi-analysis:validate
```

`uv.lock` pins the environment. Ruff formats and lints the code, and `ty`
checks types. Run all checks with:

```bash
mise run //ml-pipelines/wsi-analysis:check
```

The `wsi-analysis` command uses Python Fire. Its public commands are
`inventory`, `validate`, `tile`, `prepare`, `infer-dicom`, and `infer-aperio`; application settings are not exposed as
CLI members.

## Aperio batch inference pilot

Run the seeded local ResNet-18 with OpenSlide and optional pinned transfer to CUDA.
The model extra is for Linux x86-64.

```bash
mise run //ml-pipelines/wsi-analysis:infer:aperio -- /path/to/slide.tif --device=cuda
```

For an accelerated run, use the verified Vector runtime with the source-built
cuCIM core from the provenance comparison and the Aperio-only TIFF plugin from
[the fork's Aperio fix](https://github.com/Robbie-Palmer/cucim/pull/3). Set
`CUCIM_PLUGINS` to the plugin's absolute path and add `--decode=cucim`. The
pilot checks the binary hashes of the loaded core and plugin. A stock cuCIM
install uses OpenSlide. The default WSI Analysis environment has no cuCIM dependency.

The allowlist covers two [WSILabs v8 public fixtures](https://github.com/WSILabs/wsi-fixtures/releases/tag/v8),
`590_crop_lzw_imagescope.tif` and `590_crop_none_imagescope.tif`, keyed by file
content. Use read-only inputs. Acceleration is limited to batches of 32
complete 224 × 224 tiles on the level-zero grid. A request outside this scope
or a short final batch uses OpenSlide. The pilot checks geometry, color-profile
eligibility, and exact RGB agreement on the first batch. A recoverable CUDA
decode error switches to OpenSlide for the rest of the run. A CUDA context
failure aborts the run.

The JSON report separates preflight and warm-up from measured inference and reports
CPU and CUDA batch counts. The model has randomly initialized weights.

## DICOM batch inference pilot

Run a local, randomly initialized ResNet-18 on complete native tiles from a DICOM
file or series directory. This measures inference plumbing and throughput.
The logits have no diagnostic interpretation.

The pilot commands below install the model dependencies on Linux x86-64 only,
including when the model runs on CPU.

```bash
mise run //ml-pipelines/wsi-analysis:infer -- /path/to/series --device=cpu
mise run //ml-pipelines/wsi-analysis:infer -- /path/to/series --device=cuda --decode=cpu
mise run //ml-pipelines/wsi-analysis:infer:cuda -- /path/to/series --device=cuda --decode=cuda
```

The CUDA pilot can attempt native JPEG 2000 Lossless Only (`1.2.840.10008.1.2.4.90`)
frames from a `TILED_FULL` level. The general JPEG 2000 transfer syntax
(`1.2.840.10008.1.2.4.91`) permits lossy compression and goes directly to CPU
decode. The model can still run on CUDA. The pilot checks every CUDA-decoded
batch against the CPU reader before model input.
A channel difference greater than one uses the CPU batch and disables CUDA
decode for the rest of the run. Unsupported levels, missing decoder support,
and decoder failures also use the CPU reader. CUDA pilot timings include the
CPU reference decode and comparison, so use the tiling benchmark to measure
decoder throughput separately. When the model runs on CUDA, CPU-decoded
batches use pinned host buffers. Partial edge tiles are excluded from both
modes. The JSON summary includes actual decode batch counts, the largest
observed channel difference, fallback reason, wall and process CPU time, and
PyTorch allocator peak.

The shared `dev_ml_pipelines` Doppler config supplies the managed
`CLOUDFLARE_R2_CREDENTIALS` bundle. The repository wrapper gives DVC only the
scoped `AWS_*` values expected by its S3 transport. Credentials never belong in
`.dvc/config`, `.env`, command arguments, or Git.

## Data layout

```text
data/
├── wsi/    # source DICOM slide microscopy files
└── tiles/  # derived native OpenSlide levels and web-map pyramid tiles
```

`data/wsi.dvc` tracks the source files. [`dvc.yaml`](dvc.yaml) defines the
tiling stage, and `dvc.lock` pins the source, code, parameters, environment,
and derived-tile hashes. R2 stores the content-addressed DVC objects under
`s3://dvc/wsi-analysis`.

[`params.yaml`](params.yaml) selects the slide and output directory and sets
the tile and batch sizes. The stage extracts the native OpenSlide levels and
builds the web pyramid from level 0 without absolute links.

## Common tasks

```bash
# Show local and remote DVC state
mise run //ml-pipelines/wsi-analysis:dvc -- status
mise run //ml-pipelines/wsi-analysis:status:remote

# Build a stable JSON inventory or fully decode-check every PNG
mise run //ml-pipelines/wsi-analysis:inventory
mise run //ml-pipelines/wsi-analysis:validate

# Reproduce derived tiles, then upload the source and output cache to R2
mise run //ml-pipelines/wsi-analysis:repro
mise run //ml-pipelines/wsi-analysis:push

# Extract OpenSlide levels from an ad hoc WSI. Existing tiles are left untouched.
mise run //ml-pipelines/wsi-analysis:run -- \
  tile path/to/slide.dcm data/tiles/new-slide
```

Set `WSI_TILE_SIZE`, `WSI_BATCH_SIZE`, or `WSI_WORKERS` to tune extraction.
All settings use the `WSI_` prefix and Pydantic validates them before work
starts. Extraction writes each PNG through a temporary file and propagates
worker failures, so a partial run cannot masquerade as a successful one.

## Updating the dataset

1. Confirm the source and license, then update `dataset.json` if either changes.
2. Put source slides under `data/wsi` and run DVC add for that directory.
3. Update `params.yaml` when the selected slide or tiling parameters change.
4. Run the reproduction and validation tasks.
5. Push before committing the updated `data/wsi.dvc` and `dvc.lock` files.
6. Run the remote-status task. It should report that the cache and remote are
   in sync.

Do not publish the R2 bucket or reuse the separate `map-tiles` bucket as a DVC
remote. The DVC bucket should stay private and its token should have access to
that bucket only.
