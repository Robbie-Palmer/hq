FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN groupadd --gid 10001 app \
    && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /app app

WORKDIR /app
COPY requirements.txt ./
RUN python -m pip install \
    --no-cache-dir \
    --only-binary :all: \
    --require-hashes \
    --requirement requirements.txt

COPY app.py schedule.py schedule.json settings.py token_store.py index.html app.js style.css ./

EXPOSE 8080

FROM base AS test
COPY requirements-test.txt ./
RUN python -m pip install \
    --no-cache-dir \
    --only-binary :all: \
    --require-hashes \
    --requirement requirements-test.txt
COPY run-tests.sh ./
COPY tests ./tests
USER 10001:10001
CMD ["sh", "run-tests.sh"]

FROM base AS runtime
USER 10001:10001
CMD ["python", "app.py"]
