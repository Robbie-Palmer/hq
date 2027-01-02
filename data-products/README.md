# Data products

Each project in this directory is a vertical data product owned by one bounded
context. The project keeps its contracts, acquisition or transformation code,
DVC graph, quality checks, and published artifacts together.

Source products use the publisher's ubiquitous language. They preserve source
identities, native labels, rights, checksums, physical metadata, and declared
roles. Derived products pin upstream interfaces and own their adapters, target
ontologies, exclusions, annotations, and partitions. Every derived record
retains source lineage.

## Python workspace

All products share the repository's uv lock and Python 3.12 environment with
`data-artifacts` and `pathologize-data-products`. Run a member's mise tasks
from the repository root. For example, `mise //data-products/camelyon/roi:check`
runs that product's checks. Its `lock` task updates the workspace lock.

Each member declares its runtime dependencies and entry points. Shared mise
tasks cover development, DVC reproduction and R2 transfers. Products opt into
the task files they use and define their own acquisition and publication steps.
Keep source contracts and small offline test fixtures in Git. Store dataset
records and published outputs in DVC. Products with R2 storage document the
pull command needed before reproduction.

## Current products

- `gtex/histology`: source-native GTEx histology, preanalytic metadata, original
  AnVIL SVS inventory, and IDC-harmonized DICOM inventory.
- `grandqc/mpp20`: source-native GrandQC MPP20 patch pairs and masks.
- `nucls/corrected-single-rater`: source-native NuCLS fields of view,
  annotations, ontology, and official fold roles.
- `monusac/challenge-2020`: source-native MoNuSAC organs, challenge image
  records, instance annotations, cell classes, annotator roles, and publisher
  split roles.
- `pannuke/published-folds`: source-native PanNuke images, six-channel
  instance masks, tissue identities, and three publisher folds.
- `panda/challenge-2020`: source-native PANDA prostate-biopsy slides, grades,
  provider-specific masks, rights, checksums, and gated access contract.
- `airaqc/tcga-public-pilot`: source-native AIRAQc annotations and referenced
  TCGA slides for the fixed 24-slide pilot.
- `ega/matched-ffpe-frozen-single-cell`: controlled EGA identities and
  publisher evidence for matched FFPE and frozen single-cell profiling.
- `bcss/semantic-segmentation`: source-native Breast Cancer Semantic
  Segmentation regions, masks, annotations, and TCGA slide references.
- `cptac/lscc-public`: source-native CPTAC-LSCC participant, specimen, TCIA
  slide, PDC proteomic-study, and GDC genomic-file linkage metadata.
- `nci/bpv-v1`: source-native NCI BPV public metadata, native preparation
  variables, aggregate missingness, and authorized-record identity contracts.
- `colorectal/multistain-epithelium`: source-native colorectal TMA core images,
  epithelium masks, H&E, IHC markers, and ISH probes and controls.
- `camelyon/roi`: source-native CAMELYON16 slides and compatible annotated
  CAMELYON17 slides, XML lesion ROIs, rights, checksums, and challenge roles.
- `gdc/tcga-image-genomics`: source-native GDC metadata linking TCGA diagnostic
  slides, cases, biospecimens, annotations, and open molecular evidence.
- `sicapv2/mendeley-v2`: source-native SICAPv2 patients, slides, patches,
  Gleason-pattern masks, global scores, and publisher partitions.
- `cryonuseg/frozen-he`: source-native CryoNuSeg frozen-section H&E patches,
  manual annotation rounds, auxiliary masks, and exact GDC slide lineage.
- `proteomexchange/pxd064700`: source-native PRIDE and ProteomeXchange metadata,
  run identities, pairings, checksums, and remote artifact references for the
  PXD064700 brain fixation proteomics study.
- `paip2019/liver-roi`: source-native PAIP 2019 liver whole-slide images,
  tumour masks, XML regions, challenge roles, and gated access contract.
- `segpath/registered-if-masks`: source-native SegPath H&E patches and
  registered IF-derived binary masks across eight antigen tasks.
- `pathologize/slide-quality`: the reconciled Pathologize artifact-spatial
  product built from GrandQC and AIRAQc.
- `pathologize/nucleus-analysis`: the source-preserving NuCLS task product
  with frozen patient- and slide-disjoint roles.
- `pathologize/roi-segmentation`: the multi-source slide-coordinate ROI
  composition contract, adapters, group-safe roles, and reconciliation reports.
- `pathologize/stain-assay-provenance`: metadata-only contracts for stain,
  assay, pairing, source artifact references, derived artifact lineage, and
  annotation provenance.
- `pathologize/tissue-segmentation`: the assay-aware, multi-source semantic
  tissue-segmentation product for BCSS, SegPath, and colorectal epithelium
  records.

Projects under `ml-pipelines/` consume these products for training and
evaluation. Shared packages and orchestration do not own product semantics.

The Pathologize-specific boundary contract lives in
`packages/pathologize-data-products`. It validates source ownership, stable
artifact references, composed records, new derived artifacts, and recursive
lineage through derived products. It also holds bounded migration plans for
the products listed above. Derived products can consume segmentation masks,
measurements, embeddings, bags, instances, label evidence, features, and model
inputs by reference without making this layer responsible for model training.
