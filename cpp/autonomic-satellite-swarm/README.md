# Autonomic Satellite Swarm

A revived research prototype for coordinating small satellite swarms and exploring fail-safe
behavior. The portable C++ core can run in a host simulation, in a browser through WebAssembly, or
behind Arduino hardware adapters.

The original prototype was called *Apoptotic Temporal Satellite Swarms*. This project accompanies
the 2019 paper [*Autonomic Providing Pre-Programmed Death of Cubesats
for Avoiding Space JUNK*](https://doi.org/10.1109/SMC-IT.2019.00015), by Robbie Palmer and Roy
Sterritt. It preserves the paper's proof-of-concept ideas while making their assumptions and limits
explicit.

> [!IMPORTANT]
> This is research and demonstration software, not flight software. "Apoptosis" means entering a
> safe-disabled software state that is latched until the controller resets. It does not physically
> destroy or deorbit a spacecraft. The included orbital score is a historical heuristic, not
> validated astrodynamics.

## What it demonstrates

- A temporary leader broadcasts a mission objective.
- Available nodes calculate a replaceable candidacy score.
- The leader acknowledges responses and deterministically assigns the strongest candidate.
- Equal top scores rotate across the stable responder set using the mission key, without allocation
  history or another wire field.
- A separate transmitter exports fixed telemetry frames at a bounded rate and retains a record when
  its sink rejects the write.
- A busy node does not accept more work.
- Health policy can place a node into reversible quiescence or a safe-disabled state latched for
  the controller lifetime.
- Entering safe-disabled can make one idempotent platform request. The controller records whether
  the platform accepts it, polls accepted work until success or failure, and stays latched for every
  outcome.
- Repeated failure to receive acknowledgements can trigger the historical "death by default" rule.
- Deterministic trace inputs can drop, delay, duplicate, or reorder packets, change directed links,
  and reset a node so protocol failures can be replayed exactly. The network laboratory serializes
  the real 18-byte wire format through bounded transmit queues, a bitrate-limited shared medium,
  and optional static multi-hop routes.
- Missions use `{origin node, boot epoch, mission sequence}` keys, so messages from different nodes
  cannot alias the same mission. Preventing aliases across leader resets also requires each node to
  durably advance its boot epoch before restarting its mission sequence.
- Each controller records typed mission, state, health, and send-failure evidence in a fixed
  16-record queue. Priorities protect mission outcomes and safe-disable transitions from routine
  records, while sequence gaps and drop counts expose lost evidence.

## Quick start

[mise](https://mise.jdx.dev/) pins the developer tools and exposes the supported commands:

- On Linux, install Git and a C++20 build toolchain. On Debian or Ubuntu, install the `git` and
  `build-essential` packages.
- On macOS, install Git and the Xcode Command Line Tools with `xcode-select --install`.

Then run these commands from this directory:

```shell
mise trust
mise install
mise run doctor
mise run test
mise run test:invariants
mise run simulate
mise run simulate:json
mise run simulate:fairness
mise run simulate:laboratory
mise run simulate:batch
```

The simulation should assign the southern-latitude mission to one propagated node:

```text
Mission 0:1:1 assigned to node 0
node 0: active
node 1: idle
node 2: idle
```

The [browser demonstration](https://robbiepalmer.me/satellite-swarm) runs the portable controller
as WebAssembly in a module worker and draws the result on a self-hosted CesiumJS globe.

`simulate:json` prints the versioned state, SGP4 position and velocity, GCRF maneuver trajectories,
burn events, message, controller-telemetry, transition, and network-fault record consumed by the
browser. Fixed checked-in TLEs and a fixed epoch make the full-orbit replay independent of the wall
clock and network. A dropped winning assignment has no burn, transfer, or target-orbit record.

`simulate:fairness` runs six missions where all three nodes score 100. It prints assignment evidence
derived from the leader's bounded telemetry. The expected order is `0, 1, 2, 0, 1, 2`, with two
missions per node and no dropped records.

`simulate:laboratory` runs the controller against one seeded network scenario. Its versioned JSON
records the source revision, configuration, seed, delivery choices, planned and observed contacts,
node lifecycle, transmit and receive pressure, packet forwarding, radio airtime, resource samples,
and raw safety, liveness, delivery, byte, and energy measures. Reusing the seed reproduces the same
delivery schedule. Pass a retained failure's seed with `mise run simulate:laboratory 17`.

`simulate:batch` compares controller configurations with the same 32 seeds. It emits every raw run,
95% confidence intervals, and the worst replayable trace for each configuration. The energy values
are estimates derived from documented per-byte coefficients.

Build the browser module and compare its default output with the native fixture:

```shell
mise run browser:parity
```

The task pins Emscripten, writes the untracked deployable `.mjs` and `.wasm` files under `ui/public`,
checks a custom objective, compares the equal-score evidence byte for byte, and verifies
invalid-input handling. The UI build runs the same task so
deployments compile the browser module from source. The worker API is versioned separately from the
simulation trace and display schema.

Run every host, firmware, formatting, lint, and spelling check with:

```shell
mise run check
```

The project also has a locked Nix package for the deterministic host build and tests:

```shell
mise run nix-flake-check
mise run nix-build
mise run nix-develop
```

The project owns its `flake.lock`. Mise remains the command interface, while Nix supplies the
compiler, CMake, Ninja, Catch2 source, and isolated build environment. Firmware stays in the
Arduino CLI tasks because the board packages are not part of the Nix derivation.

Nix hosts reuse their machine-wide store across worktrees. The Docker fallback uses the persistent
`personal-site-nix-store` volume for the same reason. This avoids operating a network cache while
there is only one Linux build host; a signed HTTPS cache becomes useful when a second Linux host
needs the same outputs.

`mise run coverage` uses the pinned GNU toolchain on Linux and Apple Clang with `llvm-cov` on macOS.
It writes SonarQube's generic coverage report and rejects line coverage below 80% or branch coverage
below 70%. The monorepo's SonarQube workflow imports that report alongside its JavaScript and Python
coverage.

The static-analysis tasks cover separate failure modes:

```shell
mise run lint
mise run analyze:safe-buffers
mise run analyze:ctu
```

`lint` runs clang-tidy, including unused include detection. Missing direct includes are not gated
until the existing transitive-include backlog has been reduced. `analyze:safe-buffers`
builds the maintained host targets with a pinned Clang and reports raw buffer operations without
rejecting the build. `analyze:ctu` runs Clang Static Analyzer through CodeChecker across translation
units and writes `build/codechecker.sarif`. Findings remain advisory during the initial trial, while
analyzer failures still fail the task. CI publishes the SARIF report to GitHub code scanning.

The repository's advanced CodeQL workflow traces the native and firmware builds and runs the
`security-extended` query suite. GitHub does not permit default and advanced CodeQL uploads at the
same time. After `.github/workflows/codeql.yml` reaches the default branch, an administrator must
set the repository variable `CODEQL_ADVANCED_ENABLED` to `true`, disable CodeQL default setup, and
dispatch the CodeQL workflow once. Keep default setup enabled until those first two steps are ready
to avoid a scanning gap.

The local CodeQL C++ task builds the Uno and ESP32 sketches concurrently. Narrow tasks avoid work
when a change only affects one target:

```shell
mise //:security:codeql:cpp:host
mise //:security:codeql:cpp:uno
mise //:security:codeql:cpp:esp32
```

## Architecture

```text
src/satellite_swarm/       portable state machine, policies, types, and wire codec
simulation/                 deterministic trace runner and observable simulation state
third_party/sgp4/            pinned CelesTrak SGP4 reference source used by simulation only
browser/                    C ABI, Emscripten entry point, and native/WASM parity test
examples/simulation/       deterministic host-side three-node demonstration
examples/resource_profile/ repeatable host controller timing probe
firmware/uno_ir/           legacy Arduino Uno + infrared reference adapter
firmware/esp32_espnow/     modern ESP32 + ESP-NOW reference adapter
tests/                     host-side behavior and characterization tests
docs/                      architecture, protocol, and modernization notes
```

The core and its platform boundary use six interfaces:

- `Transport` moves semantic messages without exposing radio details.
- `HealthMonitor` maps platform observations to nominal, quiescent, or fatal health.
- `CandidacyScorer` ranks a satellite for a mission objective.
- `SafeStateActuator` accepts or rejects one non-blocking, idempotent request when the controller
  first enters safe-disabled and reports its eventual terminal status.
- `TelemetrySink` accepts a diagnostic record when the platform grants output-channel access.
- `ResourceObserver` supplies timestamped, explicitly available platform measurements without
  deciding health or allocation policy.

See [Architecture](docs/architecture.md), [Wire protocol](docs/wire-protocol.md), [protocol
evolution](docs/protocol-evolution.md), and [resource evidence and shared-radio
budgets](docs/resource-evidence.md) for the detailed contracts.

## Firmware builds

The Arduino CLI profiles pin platform and library versions and download them into isolated build
profiles:

```shell
mise run firmware:uno
mise run firmware:esp32
```

The Uno adapter uses six NEC infrared frames for each validated protocol packet. The ESP32 adapter
uses ESP-NOW broadcast packets. Both are compile-tested; neither has been exercised on physical
hardware during the revival because the original equipment is no longer available. The Uno task
also requires at least 768 bytes of its 2 KB SRAM to remain available for local variables and the
runtime stack after global allocation. This compile-time guard measures static allocation only.

Both sketches also send 34-byte telemetry frames over their serial diagnostic link at no more than
one frame per second. Coordination remains on IR or ESP-NOW. The one-second interval applies only to
the bench experiment.

Worst-case stack safety under interrupt nesting and physical-target stack behavior remain
unverified.

The compile checks use reference node ID `0`. Set a distinct ID for each physical board at build
time; the task rejects values outside the core's configured `0..15` range:

```shell
SATELLITE_SWARM_NODE_ID=2 mise run firmware:uno
SATELLITE_SWARM_NODE_ID=2 mise run firmware:esp32
```

The firmware build accepts `SATELLITE_SWARM_BOOT_EPOCH`, which defaults to `1` for compile and bench
use. A real deployment must advance that value in durable storage before the controller starts after
a reset. Initial coordinates remain deliberately simple constants in each sketch. A real deployment
also needs calibrated health inputs, authenticated transport with replay protection, mission
persistence, a hardware-specific safe-state actuator, and a genuine guidance/navigation/control
implementation. The reference sketches do not supply a physical safe-state actuator. Without one,
the controller records a rejected result and preserves its software latch.

## Documentation

- [Architecture](docs/architecture.md)
- [Wire protocol](docs/wire-protocol.md)
- [Protocol and durable-state evolution](docs/protocol-evolution.md)
- [Bounded telemetry](docs/telemetry.md)
- [Resource evidence and shared-radio budgets](docs/resource-evidence.md)
- [Deterministic orbit simulation](docs/orbit-simulation.md)
- [Coordination semantics and invariant baseline](docs/invariant-baseline.md)
- [Revival notes and corrected defects](docs/revival-notes.md)
- [Next research cycle](docs/next-research-cycle.md)
- [Distributed coordination over intermittent links](docs/distributed-coordination-research.md)
- [Contributing](CONTRIBUTING.md)
