FROM ghcr.io/astral-sh/uv:0.12.22@sha256:f513a91fc62fe7c17567eee97230dd198e43edb8a9fbecca843714a4358fe1bc AS uv

FROM docker.io/nvidia/cuda:12.8.1-base-ubuntu24.04@sha256:e711c99333fdfe8ae1e677b4972be6c5021f0128a1d31f775c7e58d88921b6a9

LABEL org.opencontainers.image.source="https://github.com/Robbie-Palmer/hq"
LABEL org.opencontainers.image.description="Bounded Pathologize cuCIM TIFF decode trial"

COPY --chmod=0555 ml-pipelines/pathologize-tiling-benchmark/container/install.sh /tmp/install.sh
COPY --from=uv /uv /usr/local/bin/uv
COPY packages/data-artifacts/pyproject.toml packages/data-artifacts/README.md /tmp/hq/packages/data-artifacts/
COPY packages/data-artifacts/src /tmp/hq/packages/data-artifacts/src
COPY packages/ml-evaluation/pyproject.toml packages/ml-evaluation/README.md /tmp/hq/packages/ml-evaluation/
COPY packages/ml-evaluation/src /tmp/hq/packages/ml-evaluation/src
COPY packages/pathologize-tiler/pyproject.toml packages/pathologize-tiler/README.md /tmp/hq/packages/pathologize-tiler/
COPY packages/pathologize-tiler/src /tmp/hq/packages/pathologize-tiler/src
COPY ml-pipelines/pathologize-benchmark-contracts/pyproject.toml ml-pipelines/pathologize-benchmark-contracts/README.md /tmp/hq/ml-pipelines/pathologize-benchmark-contracts/
COPY ml-pipelines/pathologize-benchmark-contracts/src /tmp/hq/ml-pipelines/pathologize-benchmark-contracts/src
COPY ml-pipelines/pathologize-tiling-benchmark/pyproject.toml ml-pipelines/pathologize-tiling-benchmark/uv.lock /tmp/hq/ml-pipelines/pathologize-tiling-benchmark/
COPY ml-pipelines/pathologize-tiling-benchmark/src /tmp/hq/ml-pipelines/pathologize-tiling-benchmark/src
COPY ml-pipelines/pathologize-tiling-benchmark/fixtures/tiff-gpu-manifest.json /opt/pathologize/fixtures/tiff-gpu-manifest.json
COPY --from=tiff_fixtures fixtures/ /opt/pathologize/fixtures/tiff-gpu/

RUN /tmp/install.sh cucim \
    && touch /opt/pathologize/fixtures/.tiff-gpu.lock \
    && chmod --recursive a=rX /opt/pathologize \
    && rm --recursive --force /tmp/hq /tmp/install.sh /root/.cache

ENV ENABLE_CUSLIDE2=1
ENV HOME=/tmp
ENV PATH=/opt/pathologize/venv/bin:${PATH}
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

USER 1000:1000
WORKDIR /tmp

ENTRYPOINT ["pathologize-tiff-gpu-decode-benchmark"]
CMD ["run", "--fixture-root=/opt/pathologize/fixtures/tiff-gpu", "--fixture-manifest=/opt/pathologize/fixtures/tiff-gpu-manifest.json"]
