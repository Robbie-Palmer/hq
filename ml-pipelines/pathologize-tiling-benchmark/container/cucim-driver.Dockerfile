ARG BASE_IMAGE=ghcr.io/robbie-palmer/pathologize-cucim-benchmark:0.2.0
FROM ${BASE_IMAGE}

USER root
COPY driver-libs/ /usr/local/nvidia/lib64/
ENV LD_LIBRARY_PATH=/usr/local/nvidia/lib64:/opt/pathologize/venv/lib/python3.12/site-packages/nvidia/nvimgcodec
USER 1000:1000
