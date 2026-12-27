# Local CodeQL analysis

The repository can run the same four CodeQL language lanes as `.github/workflows/codeql.yml`
without a GitHub-hosted runner:

```bash
mise //:security:codeql:actions
mise //:security:codeql:cpp
mise //:security:codeql:javascript-typescript
mise //:security:codeql:python
```

The default C++ lane traces the native build and compiles Uno and ESP32 firmware concurrently.
Use a narrower lane when the change cannot affect both firmware targets:

```bash
mise //:security:codeql:cpp:host
mise //:security:codeql:cpp:uno
mise //:security:codeql:cpp:esp32
```

Each firmware-specific lane still builds the shared native C++ targets. The host-only lane omits
Arduino compilation. The default `security:codeql:cpp` lane remains the full merge-signoff check.

Run all four sequentially with `mise //:security:codeql`. Each task creates a disposable CodeQL
database and writes its retained SARIF report under `build/codeql/`. Database creation and analysis
default to two threads and half of the machine's physical memory on macOS, or half of currently
available memory on Linux. Inside a Linux cgroup, the memory calculation uses the lower of
available host memory and the cgroup limit. These conservative defaults keep an agent laptop or
shared homelab node responsive. Set `CODEQL_THREADS=0` to use every core, or override either limit
with `CODEQL_THREADS` and `CODEQL_RAM_MB`.

`scripts/run-codeql-local.sh` pins CodeQL Bundle 2.27.1, the bundle selected by
`github/codeql-action` v4.38.2 in the repository workflow. The downloaded archive is verified
against its release SHA-256. The bundle contains the CLI and precompiled query packs from
`github/codeql@codeql-cli/v2.27.1`; analysis addresses the bundled `security-extended` suite by its
filesystem path, so it cannot resolve a newer pack from the network. The exact query-pack versions
are `codeql/actions-queries@0.6.36`, `codeql/cpp-queries@1.9.0`,
`codeql/javascript-queries@2.4.6`, and `codeql/python-queries@1.8.11`.

The verified bundle and CodeQL's reusable compilation cache live below
`${XDG_CACHE_HOME:-$HOME/.cache}/hq/codeql`. Override that location with `CODEQL_CACHE_DIR`. Use
`mise //:security:codeql:info` to inspect the active platform asset, checksum, and paths without
downloading anything.

Successful analysis means CodeQL completed and produced valid SARIF. Security findings do not make
the CLI exit unsuccessfully. GitHub code scanning applies the repository's new-alert policy after
SARIF upload; reproducing that policy locally requires a baseline comparison and is separate from
running the pinned analysis.
