import type { TechnologyContent } from "@/lib/domain/technology/technology";
export const technologies: TechnologyContent[] = [
  {
    name: "React",
    added: "2025-12-26",
    description: "Component-based UI development for JS/TS",
    website: "https://react.dev",
    type: "library",
  },
  {
    name: "TanStack Query",
    added: "2026-07-19",
    description: "Async server-state synchronization and caching for web apps",
    website: "https://tanstack.com/query/latest",
    iconSlug: "tanstack",
    type: "library",
  },
  {
    name: "XState",
    added: "2026-11-04",
    description: "State machines and actor orchestration for TypeScript apps",
    website: "https://stately.ai/docs",
    type: "library",
  },
  {
    name: "Redux Toolkit",
    added: "2026-11-04",
    description: "Typed Redux state management with development checks",
    website: "https://redux-toolkit.js.org",
    type: "library",
  },
  {
    name: "Next.js",
    added: "2026-01-04",
    description: "Full-stack web development built on React",
    website: "https://nextjs.org",
    type: "library",
  },
  {
    name: "TypeScript",
    added: "2025-12-26",
    description: "TypeScript is JavaScript with syntax for types",
    website: "https://www.typescriptlang.org",
    type: "language",
  },
  {
    name: "Tailwind CSS",
    added: "2026-01-04",
    description: "A utility-first CSS framework",
    website: "https://tailwindcss.com",
    type: "library",
  },
  {
    name: "AWS",
    added: "2026-01-04",
    description: "Amazon Web Services - Cloud computing platform",
    website: "https://aws.amazon.com",
    type: "platform",
  },
  {
    name: "Java",
    added: "2026-01-04",
    description:
      "A statically typed, object-oriented language running on the JVM",
    website: "https://www.java.com",
    type: "language",
  },
  {
    name: "Python",
    added: "2026-01-04",
    description:
      "A dynamically typed language widely used for ML, data, and automation",
    website: "https://www.python.org",
    type: "language",
  },
  {
    name: "uv",
    added: "2026-09-15",
    description:
      "Python package and environment manager with a locked workflow",
    website: "https://docs.astral.sh/uv/",
    type: "tool",
  },
  {
    name: "Ruff",
    added: "2026-09-15",
    description: "Python linter and formatter",
    website: "https://docs.astral.sh/ruff/",
    type: "tool",
  },
  {
    name: "pytest",
    added: "2026-09-15",
    description: "Python test framework based on fixtures and plain assertions",
    website: "https://docs.pytest.org/",
    type: "library",
  },
  {
    name: "Pydantic",
    added: "2026-09-12",
    description: "Typed data validation and settings management for Python",
    website: "https://docs.pydantic.dev",
    type: "library",
  },
  {
    name: "pytest-cases",
    added: "2026-09-12",
    description: "Reusable test cases and fixtures for pytest",
    website: "https://smarie.github.io/python-pytest-cases/",
    type: "library",
  },
  {
    name: "pnpm",
    added: "2026-01-04",
    description: "Fast, disk space efficient package manager",
    website: "https://pnpm.io",
    type: "tool",
  },
  {
    name: "Vitest",
    added: "2026-01-04",
    description: "Modern unit testing for JS/TS with a familiar Jest-style API",
    website: "https://vitest.dev",
    type: "library",
  },
  {
    name: "fast-check",
    added: "2026-10-29",
    description: "Property-based testing for JavaScript and TypeScript",
    website: "https://fast-check.dev/",
    type: "library",
    ideas: ["property-based-testing"],
  },
  {
    name: "StrykerJS",
    added: "2026-10-29",
    description: "Mutation testing for JavaScript and TypeScript test suites",
    website: "https://stryker-mutator.io/docs/stryker-js/introduction/",
    type: "tool",
    ideas: ["mutation-testing"],
  },
  {
    name: "Biome",
    added: "2026-09-15",
    description: "Formatter and linter for JavaScript and TypeScript projects",
    website: "https://biomejs.dev/",
    type: "tool",
  },
  {
    name: "tsmetrics",
    added: "2026-10-04",
    description:
      "Tree-sitter-based TypeScript and TSX metrics for component responsibility, rendering complexity, and structural hotspots",
    website: "https://gabrielrf97.github.io/tsmetrics/",
    type: "tool",
  },
  {
    name: "React Doctor",
    added: "2026-10-04",
    description:
      "React-specific static analysis, including project-wide detection of repeated JSX subtrees",
    website: "https://www.react.doctor/",
    type: "tool",
  },
  {
    name: "Vale",
    added: "2026-09-04",
    description: "A configurable command-line linter for prose",
    website: "https://vale.sh",
    type: "tool",
  },
  {
    name: "shadcn/ui",
    added: "2026-01-04",
    description:
      "Beautifully designed components built with Radix UI and Tailwind CSS",
    website: "https://ui.shadcn.com",
    type: "library",
  },
  {
    name: "GitHub",
    added: "2026-01-04",
    description: "Development platform for version control and collaboration",
    website: "https://github.com",
    type: "platform",
  },
  {
    name: "GitHub Container Registry",
    added: "2027-01-01",
    description: "Managed registry for OCI images and release artifacts",
    website:
      "https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry",
    type: "platform",
  },
  {
    name: "GitHub Actions",
    added: "2026-01-04",
    description:
      "A workflow automation platform integrated with GitHub repositories",
    website: "https://github.com/features/actions",
    type: "tool",
  },
  {
    name: "Terraform",
    added: "2026-01-04",
    description:
      "Infrastructure as code for building, changing, and versioning cloud resources",
    website: "https://www.terraform.io",
    type: "language",
    ideas: ["directed-acyclic-graph"],
  },
  {
    name: "Cloudflare Pages",
    added: "2026-01-04",
    description: "JAMstack platform for frontend developers",
    website: "https://pages.cloudflare.com",
    type: "platform",
  },
  {
    name: "MDX",
    added: "2026-01-04",
    description: "Markdown for the component era",
    website: "https://mdxjs.com",
    type: "library",
  },
  {
    name: "Shiki",
    added: "2026-01-04",
    description: "A beautiful and powerful code syntax highlighter",
    website: "https://shiki.style",
    type: "library",
  },
  {
    name: "Fuse.js",
    added: "2026-01-04",
    description: "Lightweight, client-side, fuzzy-search library",
    website: "https://www.fusejs.io",
    type: "library",
  },
  {
    name: "jsdiff",
    added: "2026-09-11",
    description:
      "Text differencing library with character, word, line, and structured patch APIs",
    overview: `jsdiff compares text at several token granularities and returns ordered runs of unchanged, inserted, and removed content. Its character mode treats Unicode code points as tokens.

Diff operations can set an edit-distance or time limit. The function returns no result when it reaches that limit, which lets batch pipelines bound difficult comparisons explicitly. Version 8 and later include TypeScript definitions.`,
    website: "https://github.com/kpdecker/jsdiff",
    type: "library",
  },
  {
    name: "Zod",
    added: "2026-01-04",
    description: "TypeScript-first schema validation",
    website: "https://zod.dev",
    type: "library",
  },
  {
    name: "Neo4j",
    added: "2026-01-04",
    description: "Graph database management system",
    website: "https://neo4j.com",
    type: "database",
  },
  {
    name: "Embla Carousel",
    added: "2026-01-04",
    description: "A lightweight carousel library with fluid motion",
    website: "https://www.embla-carousel.com",
    type: "library",
  },
  {
    name: "reveal.js",
    added: "2026-08-30",
    description:
      "HTML presentation engine with navigation, speaker tools, and PDF export",
    website: "https://revealjs.com",
    type: "library",
  },
  {
    name: "Claude Code",
    added: "2026-01-04",
    description: "AI-powered coding assistant",
    website: "https://claude.ai",
    type: "tool",
  },
  {
    name: "Codex",
    added: "2026-06-21",
    description: "OpenAI agentic coding assistant",
    website: "https://developers.openai.com/codex",
    type: "tool",
  },
  {
    name: "Mise",
    added: "2026-01-04",
    description:
      "Tool version management, env var automation, and task execution for projects",
    website: "https://mise.jdx.dev",
    type: "tool",
  },
  {
    name: "Copier",
    added: "2026-10-08",
    description:
      "Project template engine with recorded answers and version-aware updates",
    website: "https://copier.readthedocs.io/",
    type: "tool",
    ideas: ["code-scaffolding"],
  },
  {
    name: "C#",
    added: "2026-01-04",
    description: "A statically typed, object-oriented language running on .NET",
    website: "https://docs.microsoft.com/en-us/dotnet/csharp/",
    type: "language",
  },
  {
    name: "Weaviate",
    added: "2026-01-04",
    description: "Open-source vector database",
    website: "https://weaviate.io",
    type: "database",
  },
  {
    name: "Doppler",
    added: "2026-01-04",
    description: "SecretOps platform for managing environment variables",
    website: "https://www.doppler.com",
    type: "tool",
  },
  {
    name: "age",
    added: "2026-07-13",
    description:
      "Modern file encryption with explicit recipient keys and Unix-style pipelines",
    website: "https://github.com/FiloSottile/age",
    type: "tool",
  },
  {
    name: "Recharts",
    added: "2026-01-04",
    description: "A composable charting library built on React components",
    website: "https://recharts.org",
    type: "library",
  },
  {
    name: "Mermaid",
    added: "2026-01-04",
    description: "JavaScript based diagramming and charting tool",
    website: "https://mermaid.js.org",
    type: "library",
  },
  {
    name: "Lucide React",
    added: "2026-01-04",
    description: "Beautiful & consistent icon toolkit",
    website: "https://lucide.dev",
    iconSlug: "lucide",
    type: "library",
  },
  {
    name: "Simple Icons",
    added: "2026-06-30",
    description: "SVG icons for popular brands",
    website: "https://simpleicons.org",
    iconSlug: "simpleicons",
    type: "library",
  },
  {
    name: "SVGL",
    added: "2026-06-30",
    description: "SVG logo library for brands and technologies",
    website: "https://svgl.app",
    iconSlug: "svgl",
    type: "library",
  },
  {
    name: "Renovate",
    added: "2026-01-04",
    description: "Automated dependency updates",
    website: "https://docs.renovatebot.com",
    type: "tool",
  },
  {
    name: "CodeRabbit",
    added: "2026-01-04",
    description: "AI-powered code review assistant",
    website: "https://coderabbit.ai",
    type: "tool",
  },
  {
    name: "Agentic Code Review",
    added: "2026-09-15",
    description:
      "Stateful, model-agnostic Pull Request review with retained findings and evaluation data",
    website: "https://robbiepalmer.me/projects/agentic-code-review",
    type: "tool",
  },
  {
    name: "Greptile",
    added: "2026-06-20",
    description: "AI code reviewer with whole-codebase context",
    website: "https://www.greptile.com",
    type: "tool",
  },
  {
    name: "Qodo",
    added: "2026-06-21",
    description: "AI-powered multi-agent code review platform",
    website: "https://www.qodo.ai",
    type: "tool",
  },
  {
    name: "CLA Assistant",
    added: "2026-01-11",
    description: "Contributor License Agreement automation for GitHub",
    website: "https://cla-assistant.io",
    type: "tool",
  },
  {
    name: "Dependabot",
    added: "2026-01-04",
    description: "Automated dependency updates for GitHub",
    website: "https://github.com/dependabot",
    type: "tool",
  },
  {
    name: "CodeQL",
    added: "2026-01-04",
    description: "Semantic code analysis engine",
    website: "https://codeql.github.com",
    type: "tool",
  },
  {
    name: "Husky",
    added: "2026-01-04",
    description: "Git hooks made easy",
    website: "https://typicode.github.io/husky",
    type: "tool",
  },
  {
    name: "Turbopack",
    added: "2026-01-04",
    description: "Incremental bundler optimized for JavaScript and TypeScript",
    website: "https://turbo.build/pack",
    type: "tool",
  },
  {
    name: "CCPM",
    added: "2026-01-04",
    description: "Claude Code Project Management",
    website: "https://github.com/automazeio/ccpm/",
    type: "tool",
  },
  {
    name: "Shortcut",
    added: "2026-01-04",
    description: "Project management platform",
    website: "https://shortcut.com",
    type: "tool",
  },
  {
    name: "GitHub Secrets",
    added: "2026-01-04",
    description: "Encrypted environment variables for GitHub Actions",
    website:
      "https://docs.github.com/en/actions/security-guides/encrypted-secrets",
    iconSlug: "github",
    type: "tool",
  },
  {
    name: "Cloudflare Terraform Provider",
    added: "2026-01-04",
    website:
      "https://registry.terraform.io/providers/cloudflare/cloudflare/latest/docs",
    iconSlug: "cloudflare",
    type: "library",
  },
  {
    name: "Cloudflare DNS",
    added: "2026-01-04",
    website: "https://www.cloudflare.com/dns",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "Cloudflare Access",
    added: "2026-07-08",
    description:
      "Zero Trust access control for internal and preview applications",
    website: "https://www.cloudflare.com/zero-trust/products/access/",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "Cloudflare Queues",
    added: "2026-09-22",
    description: "Managed message queues for asynchronous Worker processing",
    website: "https://developers.cloudflare.com/queues/",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "Cloudflare Rulesets",
    added: "2026-01-11",
    description: "Rules for transforming and routing HTTP requests at the edge",
    website: "https://developers.cloudflare.com/ruleset-engine/",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "Cloudflare Images",
    added: "2026-01-04",
    description: "Image optimization and delivery service",
    website: "https://www.cloudflare.com/products/images",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "Cloudflare R2",
    added: "2026-02-14",
    description: "S3-compatible object storage with zero egress fees",
    website: "https://www.cloudflare.com/products/r2",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "Backblaze B2",
    added: "2026-10-18",
    description:
      "S3-compatible object storage with low-cost capacity, version history, and Object Lock retention",
    website: "https://www.backblaze.com/cloud-storage",
    type: "platform",
  },
  {
    name: "Cloudflare Workflows",
    added: "2026-07-08",
    description: "Durable execution engine for multi-step Workers applications",
    website: "https://developers.cloudflare.com/workflows/",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "Terraform Cloud",
    added: "2026-01-04",
    description:
      "A SaaS platform for running Terraform and managing infrastructure state",
    website: "https://www.hashicorp.com/products/terraform",
    iconSlug: "terraform",
    type: "platform",
  },
  {
    name: "Tailwind CSS Typography",
    added: "2026-01-04",
    description: "Beautiful typographic defaults for HTML you don't control",
    website: "https://github.com/tailwindlabs/tailwindcss-typography",
    iconSlug: "tailwindcss",
    type: "library",
  },
  {
    name: ".NET",
    added: "2026-01-04",
    website: "https://dotnet.microsoft.com",
    type: "platform",
  },
  {
    name: "Ansible",
    added: "2026-01-04",
    description:
      "A tool for automating configuration, deployment, and orchestration",
    website: "https://www.ansible.com",
    type: "tool",
  },
  {
    name: "Kafka",
    added: "2026-01-04",
    description: "Distributed event streaming platform",
    overview: `Kafka's core abstraction is a distributed, replicated commit log. That makes a
write-ahead log a useful model: records become durable in the log, and consumers can replay them to
rebuild derived state. In a conventional database, the WAL usually sits behind mutable tables and
indexes as an internal recovery mechanism. Kafka turns that arrangement inside out by making the
durable log the primary interface and treating tables, indexes, and materialized views as downstream
projections.

The log defines ordering within each partition. It does not prescribe the topology of the system
around it. Applications can use Kafka to drive an acyclic pipeline, a workflow with feedback loops,
a state machine, a cyclic state graph, or another processing model entirely.`,
    website: "https://kafka.apache.org",
    iconSlug: "apachekafka",
    type: "platform",
    ideas: ["commit-log", "stream-table-duality", "write-ahead-log"],
  },
  {
    name: "Quix Streams",
    added: "2026-09-05",
    description:
      "Python library for stateful stream processing with Kafka-compatible brokers",
    website: "https://quix.io/docs/quix-streams/introduction.html",
    iconSlug: "quixstreams",
    type: "library",
    ideas: ["directed-acyclic-graph", "stream-table-duality"],
  },
  {
    name: "Strimzi",
    added: "2026-09-05",
    description: "Kubernetes operators for running and managing Apache Kafka",
    website: "https://strimzi.io",
    iconSlug: "strimzi",
    type: "tool",
  },
  {
    name: "Kubernetes",
    added: "2026-09-05",
    description: "Container orchestration platform for distributed workloads",
    website: "https://kubernetes.io",
    type: "platform",
  },
  {
    name: "Score",
    added: "2026-10-24",
    description:
      "Workload specification for portable container configuration across runtime implementations",
    website: "https://score.dev",
    type: "tool",
  },
  {
    name: "Kustomize",
    added: "2026-10-24",
    description:
      "Template-free customization of Kubernetes resources through bases and overlays",
    website:
      "https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/",
    type: "tool",
  },
  {
    name: "Helm",
    added: "2026-10-24",
    description:
      "Package manager for defining, installing, and upgrading Kubernetes applications",
    website: "https://helm.sh",
    type: "tool",
  },
  {
    name: "kube-state-metrics",
    added: "2026-09-12",
    description:
      "Kubernetes service that exposes cluster object state as Prometheus metrics",
    website: "https://github.com/kubernetes/kube-state-metrics",
    type: "tool",
  },
  {
    name: "Amazon S3",
    added: "2026-09-05",
    description: "AWS object storage for data lakes and application artifacts",
    website: "https://aws.amazon.com/s3/",
    iconSlug: "aws",
    type: "platform",
  },
  {
    name: "Amazon ECS",
    added: "2026-09-09",
    description: "AWS service for deploying and managing container workloads",
    website: "https://aws.amazon.com/ecs/",
    iconSlug: "aws",
    type: "platform",
  },
  {
    name: "Amazon SNS",
    added: "2026-09-09",
    description: "AWS publish-and-subscribe messaging service",
    website: "https://aws.amazon.com/sns/",
    iconSlug: "aws",
    type: "platform",
  },
  {
    name: "Amazon SQS",
    added: "2026-09-09",
    description: "AWS managed message queue service",
    website: "https://aws.amazon.com/sqs/",
    iconSlug: "aws",
    type: "platform",
  },
  {
    name: "dbt",
    added: "2026-09-05",
    description:
      "SQL-based data transformation, testing, and documentation for analytics",
    website: "https://www.getdbt.com",
    iconSlug: "dbt",
    type: "tool",
    ideas: ["directed-acyclic-graph"],
  },
  {
    name: "Arduino",
    added: "2026-01-04",
    description:
      "Microcontroller boards and tools for building interactive electronic projects",
    website: "https://www.arduino.cc",
    type: "platform",
  },
  {
    name: "qrpTracker",
    added: "2026-09-06",
    description:
      "C++ satellite tracking libraries for Arduino and ATmega328 processors",
    website: "https://code.google.com/archive/p/qrptracker/",
    type: "library",
  },
  {
    name: "SGP4",
    added: "2026-09-20",
    description:
      "Analytical orbit propagation model with reference C++ source and test vectors",
    website: "https://celestrak.org/publications/AIAA/2006-6753/",
    type: "library",
  },
  {
    name: "Bitbucket Pipelines",
    added: "2026-01-04",
    description: "CI/CD service built into Bitbucket",
    website: "https://bitbucket.org/product/features/pipelines",
    type: "tool",
  },
  {
    name: "C++",
    added: "2026-01-04",
    website: "https://isocpp.org",
    type: "language",
  },
  {
    name: "WebAssembly",
    added: "2026-09-08",
    description:
      "Portable binary instruction format for code running in web browsers",
    website: "https://webassembly.org",
    type: "platform",
  },
  {
    name: "Emscripten",
    added: "2026-09-08",
    description: "LLVM toolchain for compiling C and C++ to WebAssembly",
    website: "https://emscripten.org",
    type: "tool",
  },
  {
    name: "CesiumJS",
    added: "2026-09-08",
    description:
      "WebGL library for time-dynamic 3D globes and geospatial scenes",
    website: "https://cesium.com/platform/cesiumjs/",
    type: "library",
  },
  {
    name: "CMake",
    added: "2026-09-04",
    description: "Cross-platform build-system generator for native software",
    website: "https://cmake.org",
    type: "tool",
  },
  {
    name: "Catch2",
    added: "2026-09-04",
    description: "Unit-testing framework for C++",
    website: "https://github.com/catchorg/Catch2",
    type: "library",
  },
  {
    name: "clang-tidy",
    added: "2026-09-06",
    description: "Static analysis and linting tool for C++",
    website: "https://clang.llvm.org/extra/clang-tidy/",
    type: "tool",
  },
  {
    name: "ESP32",
    added: "2026-09-04",
    description: "Espressif microcontroller platform with Wi-Fi and Bluetooth",
    website: "https://www.espressif.com/en/products/socs/esp32",
    type: "platform",
  },
  {
    name: "Cloudflare Workers",
    added: "2026-01-04",
    description: "Serverless execution environment",
    website: "https://workers.cloudflare.com",
    type: "platform",
  },
  {
    name: "DVC",
    added: "2026-01-04",
    description: "Data Version Control for machine learning projects",
    website: "https://dvc.org",
    type: "tool",
    ideas: ["directed-acyclic-graph"],
  },
  {
    name: "DICOM",
    added: "2026-11-06",
    description:
      "Standard for medical imaging information, storage, and interchange",
    website: "https://www.dicomstandard.org/",
    type: "tool",
  },
  {
    name: "OME-Zarr",
    added: "2026-11-06",
    description:
      "OME-NGFF representation for chunked multiscale bioimaging data",
    website: "https://ngff.openmicroscopy.org/",
    type: "tool",
  },
  {
    name: "MLCommons Croissant",
    added: "2026-11-06",
    description: "JSON-LD vocabulary for machine-learning dataset metadata",
    website: "https://mlcommons.org/working-groups/data/croissant/",
    type: "tool",
  },
  {
    name: "W3C PROV",
    added: "2026-11-06",
    description: "W3C model and vocabulary for interoperable provenance",
    website: "https://www.w3.org/TR/prov-overview/",
    type: "tool",
  },
  {
    name: "RO-Crate",
    added: "2026-11-06",
    description: "JSON-LD format for packaging research data with its metadata",
    website: "https://www.researchobject.org/ro-crate/",
    type: "tool",
  },
  {
    name: "ModelPack",
    added: "2026-09-14",
    description: "OCI-based format specification for AI and ML model packages",
    website: "https://modelpack.org",
    type: "tool",
  },
  {
    name: "DuckDB",
    added: "2026-08-15",
    description:
      "Embedded analytical database for local SQL and Parquet workloads",
    website: "https://duckdb.org",
    type: "database",
  },
  {
    name: "Docker",
    added: "2026-01-04",
    description:
      "A platform for packaging, distributing, and running applications in containers",
    website: "https://www.docker.com",
    type: "tool",
  },
  {
    name: "Gluetun",
    added: "2026-10-18",
    description:
      "Containerized VPN client and network boundary for routing other containers through WireGuard or OpenVPN",
    website: "https://github.com/qdm12/gluetun",
    type: "tool",
  },
  {
    name: "restic",
    added: "2026-10-18",
    description:
      "Encrypted, deduplicated command-line backups to local and cloud object storage",
    website: "https://restic.net",
    type: "tool",
  },
  {
    name: "Encord",
    added: "2026-09-10",
    description: "Data annotation and management for computer vision and AI",
    website: "https://encord.com",
    type: "platform",
  },
  {
    name: "FastAPI",
    added: "2026-01-04",
    description: "Modern, fast web framework for building APIs with Python",
    website: "https://fastapi.tiangolo.com",
    type: "library",
  },
  {
    name: "Fastify",
    added: "2026-01-04",
    description: "Fast and low overhead web framework for Node.js",
    website: "https://www.fastify.io",
    type: "library",
  },
  {
    name: "Flink",
    added: "2026-01-04",
    description:
      "A distributed system for stateful, high-throughput, low-latency data processing",
    website: "https://flink.apache.org",
    iconSlug: "apacheflink",
    type: "platform",
    ideas: ["directed-acyclic-graph", "stream-table-duality"],
  },
  {
    name: "GCP",
    added: "2026-09-10",
    description: "Google Cloud computing platform",
    website: "https://cloud.google.com",
    iconSlug: "googlecloud",
    type: "platform",
  },
  {
    name: "GeoPandas",
    added: "2026-01-04",
    description: "Python library for working with geospatial data",
    website: "https://geopandas.org",
    type: "library",
  },
  {
    name: "Go",
    added: "2026-01-04",
    description:
      "A statically typed, compiled language designed for simplicity and concurrency",
    website: "https://go.dev",
    type: "language",
  },
  {
    name: "Google BigQuery",
    added: "2026-01-04",
    description: "Serverless, highly scalable data warehouse",
    website: "https://cloud.google.com/bigquery",
    type: "database",
    ideas: ["feature-engineering", "feature-stores"],
  },
  {
    name: "Google Gemini",
    added: "2026-01-04",
    description: "A cloud-based multimodal large language model",
    website: "https://deepmind.google/technologies/gemini/",
    type: "tool",
  },
  {
    name: "Grafana",
    added: "2026-01-04",
    description: "Open source analytics and monitoring platform",
    website: "https://grafana.com",
    type: "tool",
  },
  {
    name: "Hugging Face",
    added: "2026-01-04",
    description: "AI community and model hub",
    website: "https://huggingface.co",
    type: "library",
  },
  {
    name: "Transformers",
    added: "2026-11-07",
    description:
      "Hugging Face library for pretrained model loading, processing, training, and inference",
    website: "https://huggingface.co/docs/transformers/",
    type: "library",
  },
  {
    name: "Jenkins",
    added: "2026-01-04",
    description:
      "A CI/CD platform for automating software development workflows",
    website: "https://www.jenkins.io",
    type: "tool",
  },
  {
    name: "Keras",
    added: "2026-01-04",
    description: "A Python library for designing and training neural networks",
    website: "https://keras.io",
    type: "library",
  },
  {
    name: "Kotlin",
    added: "2026-01-04",
    description:
      "A modern JVM language blending OOP and functional programming",
    website: "https://kotlinlang.org",
    type: "language",
  },
  {
    name: "Leaflet",
    added: "2026-01-04",
    description: "A JavaScript library for interactive maps on the web",
    website: "https://leafletjs.com",
    type: "library",
  },
  {
    name: "Node.js",
    added: "2026-01-04",
    description: "JavaScript runtime built on Chrome's V8 engine",
    website: "https://nodejs.org",
    type: "platform",
  },
  {
    name: "OpenAI",
    added: "2026-01-04",
    website: "https://openai.com",
    type: "tool",
  },
  {
    name: "OpenCV",
    added: "2026-01-04",
    description: "Open source computer vision library",
    website: "https://opencv.org",
    type: "library",
  },
  {
    name: "OpenRouter",
    added: "2026-01-04",
    description: "Unified API for LLM inference",
    website: "https://openrouter.ai",
    type: "tool",
  },
  {
    name: "Parquet",
    added: "2026-08-15",
    description: "Columnar file format for portable analytical datasets",
    website: "https://parquet.apache.org",
    iconSlug: "apacheparquet",
    type: "tool",
  },
  {
    name: "Playwright",
    added: "2026-09-06",
    description: "Browser automation library with persistent local contexts",
    website: "https://playwright.dev",
    type: "library",
  },
  {
    name: "Plotly",
    added: "2026-01-04",
    description:
      "A Python (and JS) library for building interactive charts and dashboards",
    website: "https://plotly.com",
    type: "library",
  },
  {
    name: "PostgreSQL",
    added: "2026-01-04",
    description:
      "A relational database optimized for extensibility and advanced data management",
    website: "https://www.postgresql.org",
    type: "database",
    ideas: ["write-ahead-log"],
  },
  {
    name: "pg_trgm",
    added: "2026-10-08",
    description:
      "PostgreSQL extension for trigram similarity and indexed pattern matching",
    website: "https://www.postgresql.org/docs/current/pgtrgm.html",
    type: "library",
  },
  {
    name: "Prisma",
    added: "2026-01-04",
    description: "A TypeScript and Node.js ORM",
    website: "https://www.prisma.io",
    type: "library",
  },
  {
    name: "Prometheus",
    added: "2026-01-04",
    description: "A time-series database for collecting and querying metrics",
    website: "https://prometheus.io",
    type: "database",
  },
  {
    name: "Pulumi",
    added: "2026-01-04",
    description: "Infrastructure as code using general-purpose languages",
    website: "https://www.pulumi.com",
    type: "library",
  },
  {
    name: "PyTorch",
    added: "2026-01-04",
    description:
      "A Python library for designing, training, and running neural networks",
    website: "https://pytorch.org",
    type: "library",
  },
  {
    name: "fastai",
    added: "2026-11-07",
    description:
      "High-level PyTorch library for transfer learning and model training",
    website: "https://docs.fast.ai/",
    type: "library",
  },
  {
    name: "timm",
    added: "2026-11-07",
    description: "PyTorch image models and pretrained weight catalog",
    website: "https://huggingface.co/docs/timm/",
    type: "library",
  },
  {
    name: "torchmil",
    added: "2026-11-07",
    description: "PyTorch library for deep multiple instance learning",
    website: "https://torchmil.readthedocs.io/",
    type: "library",
  },
  {
    name: "Ultralytics",
    added: "2026-11-07",
    description:
      "Computer vision training library for detection, segmentation, classification, and pose models",
    website: "https://docs.ultralytics.com/",
    type: "library",
  },
  {
    name: "RabbitMQ",
    added: "2026-01-04",
    description: "A broker for asynchronous messaging and task distribution",
    website: "https://www.rabbitmq.com",
    type: "platform",
  },
  {
    name: "SQL",
    added: "2026-01-04",
    description: "Domain-specific language for managing relational databases",
    website: "https://en.wikipedia.org/wiki/SQL",
    type: "language",
  },
  {
    name: "SemaphoreCI",
    added: "2026-01-04",
    description:
      "A cloud-based CI/CD platform for automating software development workflows",
    website: "https://semaphoreci.com",
    iconSlug: "semaphore",
    type: "tool",
  },
  {
    name: "Stanford NLP",
    added: "2026-01-04",
    description: "Natural language processing toolkit",
    website: "https://nlp.stanford.edu/software/",
    type: "library",
  },
  {
    name: "Swift",
    added: "2026-01-04",
    description:
      "A compiled, type-safe language for developing applications across Apple platforms",
    website: "https://www.swift.org",
    type: "language",
  },
  {
    name: "T-SQL",
    added: "2026-01-04",
    description: "Microsoft's extension of SQL",
    website: "https://docs.microsoft.com/en-us/sql/t-sql/",
    type: "language",
  },
  {
    name: "TensorRT",
    added: "2026-01-04",
    description: "SDK for high-performance deep learning inference",
    website: "https://developer.nvidia.com/tensorrt",
    type: "library",
  },
  {
    name: "ksqlDB",
    added: "2026-01-04",
    description: "Database purpose-built for stream processing",
    website: "https://ksqldb.io",
    type: "tool",
    ideas: ["directed-acyclic-graph", "stream-table-duality"],
  },
  {
    name: "spaCy",
    added: "2026-01-04",
    description: "Industrial-strength natural language processing",
    website: "https://spacy.io",
    type: "library",
  },
  {
    name: "Shapely",
    added: "2026-01-04",
    description: "An SDK for embedded geospatial operations",
    website: "https://shapely.readthedocs.io/en/latest/",
    type: "library",
  },
  {
    name: "OpenSlide",
    added: "2026-01-04",
    description: "An SDK for reading pathology image formats",
    website: "https://github.com/openslide/openslide-python",
    type: "library",
  },
  {
    name: "cuCIM",
    added: "2026-11-07",
    description:
      "GPU-accelerated readers and image operations for large biomedical images",
    website: "https://github.com/rapidsai/cucim",
    type: "library",
  },
  {
    name: "nvImageCodec",
    added: "2026-11-07",
    description: "NVIDIA codec framework for CPU and GPU image decoding",
    website: "https://docs.nvidia.com/cuda/nvimagecodec/",
    type: "library",
  },
  {
    name: "wsidicom",
    added: "2026-11-07",
    description:
      "Python library for reading and writing DICOM whole-slide images",
    website: "https://github.com/imi-bigpicture/wsidicom",
    type: "library",
  },
  {
    name: "R",
    added: "2026-01-04",
    website: "https://www.r-project.org/",
    type: "language",
  },
  {
    name: "Shiny",
    added: "2026-01-04",
    website: "https://shiny.posit.co/",
    type: "library",
  },
  {
    name: "AWS Textract",
    added: "2026-01-04",
    description:
      "Machine learning service that automatically extracts text, handwriting, and data from scanned documents",
    website: "https://aws.amazon.com/textract/",
    type: "tool",
  },
  {
    name: "PyPika",
    added: "2026-01-04",
    description: "A Python SQL query builder",
    website: "https://github.com/kayak/pypika",
    type: "library",
  },
  {
    name: "Sigma.js",
    added: "2026-02-12",
    description: "WebGL-powered graph visualization for the web",
    website: "https://www.sigmajs.org",
    type: "library",
  },
  {
    name: "cosmos.gl",
    added: "2026-08-27",
    description:
      "GPU-accelerated graph rendering with touch interaction, viewport controls, and connected-node drag propagation",
    website: "https://github.com/cosmosgl/graph",
    type: "library",
  },
  {
    name: "PostHog",
    added: "2026-02-14",
    description:
      "Open source product analytics, session replay, and experimentation",
    website: "https://posthog.com",
    type: "platform",
  },
  {
    name: "Slack",
    added: "2026-07-29",
    description: "Team messaging and operational notification platform",
    website: "https://slack.com",
    type: "platform",
  },
  {
    name: "Healthchecks.io",
    added: "2026-09-12",
    description:
      "Hosted dead man's switch for detecting missed heartbeats from jobs and machines",
    website: "https://healthchecks.io",
    type: "platform",
  },
  {
    name: "Cooklang",
    added: "2026-02-28",
    description: "Plain-text markup language for structured, portable recipes",
    overview: `## Cooklang syntax

Cooklang keeps ingredients, cookware, timers, and quantities inline with each instruction. A recipe stays readable as plain text while parsers turn its annotations into structured data for scaling, shopping lists, and cooking timers.

A small tomato pasta recipe shows the core syntax:

\`\`\`cooklang
Bring @water{2%l} to a boil in a #large pot{}.
Add @spaghetti{200%g} and cook for ~{10%minutes}.
Warm @olive oil{2%tbsp} in a #frying pan{}.
Stir in @garlic{2%cloves} and @tomatoes{400%g}, then simmer for ~{8%minutes}.
Toss with @salt{} and @black pepper{} to taste.
\`\`\`

Ingredients start with \`@\`, cookware with \`#\`, and timers with \`~\`. Braces hold quantities and units when the recipe needs them.

Timers can also have names. For example, \`~pasta{10%minutes}\` creates a ten-minute timer labelled "pasta" for an application to show in a notification. The name is only a label; it does not link the timer to the \`@spaghetti\` ingredient.`,
    website: "https://cooklang.org",
    type: "language",
  },
  {
    name: "cooklang-rs",
    added: "2026-02-28",
    description:
      "Rust parser and scaling engine for the Cooklang recipe format, with WASM/TypeScript bindings for in-browser use",
    website: "https://github.com/cooklang/cooklang-rs",
    type: "library",
  },
  {
    name: "Better Auth",
    added: "2026-05-27",
    description:
      "TypeScript-first, self-hosted authentication library with config-as-code",
    website: "https://better-auth.com",
    type: "library",
  },
  {
    name: "Drizzle",
    added: "2026-05-28",
    description:
      "TypeScript ORM with type-safe queries and dialect-specific schema definitions",
    website: "https://orm.drizzle.team",
    type: "library",
  },
  {
    name: "Hono",
    added: "2026-05-28",
    description:
      "Lightweight HTTP framework for Cloudflare Workers, Node.js, Deno, and Bun",
    website: "https://hono.dev",
    type: "library",
  },
  {
    name: "@hono/zod-openapi",
    added: "2026-10-19",
    description:
      "Hono adapter that derives OpenAPI operations from Zod-backed route declarations",
    website: "https://hono.dev/examples/zod-openapi",
    type: "library",
  },
  {
    name: "Hyperdrive",
    added: "2026-05-28",
    description:
      "Cloudflare connection pooling service for Workers connecting to external databases",
    website: "https://developers.cloudflare.com/hyperdrive/",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "Neon",
    added: "2026-05-28",
    description:
      "Serverless Postgres with scale-to-zero, branching, and a generous free tier",
    website: "https://neon.com",
    type: "database",
    ideas: ["write-ahead-log"],
  },
  {
    name: "Google OAuth",
    added: "2026-06-19",
    description:
      "Sign in with Google via OAuth 2.0 / OpenID Connect, configured through a Google Cloud project",
    website: "https://developers.google.com/identity",
    iconSlug: "google",
    type: "platform",
  },
  {
    name: "GitHub OAuth",
    added: "2026-06-19",
    description:
      "Sign in with GitHub via OAuth 2.0, configured through a GitHub OAuth App",
    website: "https://docs.github.com/en/apps/oauth-apps",
    iconSlug: "github",
    type: "platform",
  },
  {
    name: "Trivy",
    added: "2026-06-21",
    description:
      "Open source security scanner for IaC, container images, and dependency vulnerabilities",
    website: "https://trivy.dev",
    type: "tool",
  },
  {
    name: "SonarQube",
    added: "2026-06-26",
    description:
      "Continuous code quality and security platform: maintainability metrics, duplication, cognitive complexity, and SAST behind a pass/fail quality gate",
    website: "https://www.sonarsource.com/products/sonarqube/",
    iconSlug: "sonarqubecloud",
    type: "tool",
  },
  {
    name: "actionlint",
    added: "2026-06-27",
    description:
      "Static linter for GitHub Actions workflows: syntax, expression, and shell (shellcheck) checks",
    website: "https://github.com/rhysd/actionlint",
    type: "tool",
  },
  {
    name: "zizmor",
    added: "2026-06-27",
    description:
      "Static analysis (SAST) for GitHub Actions workflows: template injection, dangerous triggers, credential persistence, and excessive permissions",
    website: "https://zizmor.sh",
    type: "tool",
  },
  {
    name: "OpenTelemetry",
    added: "2026-06-28",
    description:
      "Vendor-neutral observability framework and protocol (OTLP) for emitting and exporting logs, metrics, and traces",
    website: "https://opentelemetry.io",
    type: "tool",
  },
  {
    name: "OpenFeature",
    added: "2026-10-29",
    description:
      "Vendor-neutral feature flag evaluation API with provider and hook contracts",
    website: "https://openfeature.dev",
    type: "library",
  },
  {
    name: "OpenTelemetry Collector",
    added: "2026-09-12",
    description:
      "Vendor-neutral gateway for receiving, processing, and exporting telemetry",
    website: "https://opentelemetry.io/docs/collector/",
    type: "tool",
  },
  {
    name: "TFLint",
    added: "2026-07-20",
    description:
      "Terraform linter catching what validate accepts: deprecated syntax, unused declarations, and missing version constraints",
    website: "https://github.com/terraform-linters/tflint",
    type: "tool",
  },
  {
    name: "Knip",
    added: "2026-07-20",
    description:
      "Finds unused files, exports, and dependencies across JS/TS monorepo workspaces via reachability analysis",
    website: "https://knip.dev",
    type: "tool",
  },
  {
    name: "OpenSSF Scorecard",
    added: "2026-07-20",
    description:
      "Automated audit of a repository's security posture: branch protection, token permissions, pinned dependencies, and update-tooling hygiene",
    website: "https://scorecard.dev",
    type: "tool",
  },
  {
    name: "Gitleaks",
    added: "2026-07-20",
    description:
      "Secret scanner blocking credentials at pre-commit and auditing full git history with generic and entropy-based rules",
    website: "https://gitleaks.io",
    type: "tool",
  },
  {
    name: "typos",
    added: "2026-07-20",
    description:
      "Low-noise spell checker flagging known misspellings across code, docs, and content instead of everything outside a dictionary",
    website: "https://github.com/crate-ci/typos",
    type: "tool",
  },
  {
    name: "OpenAPI",
    added: "2026-07-31",
    description:
      "Language-agnostic specification describing HTTP APIs — paths, methods, and request/response schemas — as a machine-readable contract",
    website: "https://www.openapis.org",
    type: "tool",
  },
  {
    name: "CloudEvents",
    added: "2026-10-15",
    description:
      "Vendor-neutral event envelope with standard context attributes and transport bindings",
    website: "https://cloudevents.io",
    type: "tool",
  },
  {
    name: "AsyncAPI",
    added: "2026-10-15",
    description:
      "Machine-readable contracts for message-driven APIs, channels, operations, messages, and protocol bindings",
    website: "https://www.asyncapi.com",
    type: "tool",
  },
  {
    name: "Spectral",
    added: "2026-07-31",
    description:
      "JSON/YAML and OpenAPI linter enforcing API conventions with composable rulesets: naming, method correctness, security, and response consistency",
    website: "https://stoplight.io/open-source/spectral",
    type: "tool",
  },
  {
    name: "oasdiff",
    added: "2026-07-31",
    description:
      "Diffs two OpenAPI specs and classifies changes, failing CI on breaking changes such as removed endpoints, narrowed enums, or newly required fields",
    website: "https://www.oasdiff.com",
    type: "tool",
  },
  {
    name: "Tailscale",
    added: "2026-08-02",
    description:
      "WireGuard-based mesh VPN overlaying the internet with private device networking across all machines",
    website: "https://tailscale.com",
    type: "tool",
  },
  {
    name: "AdGuard Home",
    added: "2026-08-02",
    description:
      "Self-hosted network-wide DNS filtering with ad and tracker blocking, acting as a local DNS resolver",
    website: "https://adguard.com/en/adguard-home.html",
    type: "tool",
  },
  {
    name: "Hotspot Shield",
    added: "2026-08-22",
    description:
      "VPN client and service that encrypts internet traffic and routes it through remote servers, masking the user's IP address",
    website: "https://www.hotspotshield.com",
    type: "tool",
  },
  {
    name: "Proton VPN",
    added: "2026-10-18",
    description:
      "Commercial internet egress service with third-party exit servers, location choice, P2P support, port forwarding, and standard WireGuard configurations; complementary to Tailscale's private mesh",
    website: "https://protonvpn.com",
    type: "tool",
  },
  {
    name: "Dashlane",
    added: "2026-10-18",
    description:
      "Cross-platform personal password manager with browser and mobile autofill",
    website: "https://www.dashlane.com",
    type: "tool",
  },
  {
    name: "Filen",
    added: "2026-10-18",
    description:
      "End-to-end encrypted cloud file storage with desktop, mobile, web, and command-line sync clients",
    website: "https://filen.io",
    type: "platform",
  },
  {
    name: "Proton Pass",
    added: "2026-10-18",
    description:
      "Cross-platform password manager with browser and mobile autofill, a CLI, and vault-scoped agent access tokens",
    website: "https://proton.me/pass",
    type: "tool",
  },
  {
    name: "Proton Mail",
    added: "2026-10-18",
    description:
      "End-to-end encrypted email service with mobile, web, custom-domain, and Bridge access",
    website: "https://proton.me/mail",
    type: "platform",
  },
  {
    name: "Cloudflare Email Routing",
    added: "2026-10-18",
    description:
      "Custom-domain inbound email routing to verified destination mailboxes",
    website: "https://developers.cloudflare.com/email-routing/",
    iconSlug: "cloudflare",
    type: "platform",
  },
  {
    name: "t3-code",
    added: "2026-08-02",
    description:
      "Open-source web GUI for managing coding agents (Claude Code, Codex, opencode, Grok Build) from one surface",
    website: "https://t3.codes",
    type: "tool",
  },
  {
    name: "opencode",
    added: "2026-08-02",
    description:
      "Open-source terminal-based AI coding agent built for custom models and agentic workflows",
    website: "https://opencode.ai",
    type: "tool",
  },
  {
    name: "Grok Build",
    added: "2026-08-02",
    description:
      "xAI's terminal coding agent and CLI powered by Grok models, with skills, plugins, and headless mode",
    website: "https://x.ai/cli",
    type: "tool",
  },
  {
    name: "Netdata",
    added: "2026-08-02",
    description:
      "Real-time infrastructure monitoring with alerts delivered to Slack and distributed metric collection",
    website: "https://www.netdata.cloud",
    type: "tool",
  },
  {
    name: "CUPS",
    added: "2026-08-02",
    description:
      "Unix printing system that keeps unsupported printers working via generic drivers and IPP",
    website: "https://www.cups.org",
    type: "tool",
  },
  {
    name: "Nix",
    added: "2026-09-28",
    description:
      "Package manager and build system for reproducible environments and artifacts",
    website: "https://nix.dev",
    type: "tool",
  },
  {
    name: "NixOS",
    added: "2026-08-02",
    description:
      "Reproducible Linux distribution built on the Nix package manager with declarative system configuration",
    website: "https://nixos.org",
    type: "platform",
  },
  {
    name: "Attic",
    added: "2026-12-13",
    description:
      "Self-hosted Nix binary cache with authenticated uploads, managed signing, deduplicated storage, and garbage collection",
    website: "https://docs.attic.rs",
    type: "tool",
  },
  {
    name: "Steam",
    added: "2026-12-20",
    description:
      "PC game platform and controller-first library used as the Vector couch-gaming shell",
    website: "https://store.steampowered.com",
    type: "platform",
  },
  {
    name: "RetroArch",
    added: "2026-12-20",
    description:
      "Cross-platform frontend and libretro runtime for console emulation",
    website: "https://www.retroarch.com",
    type: "tool",
  },
  {
    name: "Dolphin Emulator",
    added: "2026-12-20",
    description: "GameCube and Wii emulator with controller and save support",
    website: "https://dolphin-emu.org",
    type: "tool",
  },
  {
    name: "RPCS3",
    added: "2026-12-20",
    description: "Open-source PlayStation 3 emulator and debugger",
    website: "https://rpcs3.net",
    type: "tool",
  },
  {
    name: "RomM",
    added: "2026-12-20",
    description:
      "Self-hosted game-library catalog with platform metadata, artwork, and private browser access",
    website: "https://romm.app",
    type: "tool",
  },
  {
    name: "MariaDB",
    added: "2026-12-20",
    description: "Open-source relational database compatible with MySQL",
    website: "https://mariadb.org",
    type: "database",
  },
  {
    name: "msi-ec",
    added: "2026-11-02",
    description:
      "Linux embedded-controller driver exposing supported MSI laptop controls and telemetry",
    website: "https://github.com/BeardOverflow/msi-ec",
    type: "tool",
  },
  {
    name: "Hetzner Cloud",
    added: "2026-09-04",
    description:
      "European cloud platform providing virtual servers, persistent volumes, firewalls, and an infrastructure API",
    website: "https://www.hetzner.com/cloud",
    iconSlug: "hetzner",
    type: "platform",
  },
  {
    name: "Ente",
    added: "2026-08-02",
    description:
      "Open-source, end-to-end encrypted cloud photo storage with a self-hostable server",
    website: "https://ente.io",
    type: "tool",
  },
  {
    name: "Basic Memory",
    added: "2026-08-15",
    description:
      "Local-first agent knowledge engine deriving an MCP-accessible semantic graph from plain Markdown files",
    website: "https://www.basicmemory.com",
    type: "tool",
    ideas: ["context-engineering"],
  },
  {
    name: "SilverBullet",
    added: "2026-08-15",
    description:
      "Self-hosted, offline-first Markdown knowledge base with an installable web application",
    website: "https://silverbullet.md",
    type: "tool",
  },
  {
    name: "Jellyfin",
    added: "2026-08-02",
    description:
      "Free, self-hosted media server for streaming movies and TV shows to any client",
    website: "https://jellyfin.org",
    type: "tool",
  },
  {
    name: "FoodOn",
    added: "2026-08-23",
    description:
      "OBO Foundry ontology for food materials, products, sources, and processes",
    website: "https://foodon.org",
    type: "tool",
  },
  {
    name: "SSSOM",
    added: "2026-08-23",
    description:
      "Standard for representing ontology mappings with predicates and provenance",
    website: "https://mapping-commons.github.io/sssom/",
    type: "tool",
  },
  {
    name: "Sonarr",
    added: "2026-08-23",
    description:
      "PVR for usenet and torrent trackers that automates TV series acquisition and renaming",
    website: "https://sonarr.tv",
    type: "tool",
  },
  {
    name: "Radarr",
    added: "2026-08-23",
    description:
      "Movie manager for usenet and torrent trackers that automates acquisition and renaming",
    website: "https://radarr.video",
    type: "tool",
  },
  {
    name: "Prowlarr",
    added: "2026-08-23",
    description:
      "Indexer manager that proxies search results to Sonarr, Radarr, and other PVR apps",
    website: "https://prowlarr.com",
    type: "tool",
  },
  {
    name: "FlareSolverr",
    added: "2026-12-19",
    description: "Headless-browser compatibility proxy for challenged indexers",
    website: "https://github.com/FlareSolverr/FlareSolverr",
    type: "tool",
  },
  {
    name: "Bindery",
    added: "2026-12-20",
    description:
      "Self-hosted ebook and audiobook manager for acquiring and organizing a personal library",
    website: "https://github.com/vavallee/bindery",
    type: "tool",
  },
  {
    name: "ShelfBridge",
    added: "2026-12-20",
    description:
      "Torznab bridge that presents ebook search sources to indexer and library managers",
    website: "https://github.com/selmant/shelfbridge",
    type: "tool",
  },
  {
    name: "qBittorrent",
    added: "2026-08-23",
    description: "Open source BitTorrent client with a scriptable WebUI API",
    website: "https://www.qbittorrent.org",
    type: "tool",
  },
  {
    name: "Colima",
    added: "2026-08-23",
    description:
      "Container runtime on macOS that runs Docker in a lightweight Linux VM",
    website: "https://github.com/abiosoft/colima",
    type: "tool",
  },
  {
    name: "K3s",
    added: "2026-09-01",
    description:
      "Lightweight Kubernetes distribution for running container workloads across Linux nodes",
    website: "https://k3s.io",
    type: "platform",
  },
  {
    name: "Kube-Hetzner",
    added: "2026-09-14",
    description:
      "Terraform module for building private, scalable K3s and RKE2 clusters on Hetzner Cloud",
    website: "https://github.com/mysticaltech/terraform-hcloud-kube-hetzner",
    type: "tool",
  },
  {
    name: "Flux Schema",
    added: "2026-09-09",
    description:
      "Kubernetes manifest validator for JSON Schema and CEL admission rules",
    website: "https://fluxcd.io/flux/cli-plugins/flux-schema/",
    type: "tool",
  },
  {
    name: "Recyclarr",
    added: "2026-08-23",
    description:
      "CLI and container that syncs TRaSH Guides quality profiles and custom formats into Sonarr and Radarr",
    website: "https://recyclarr.dev",
    type: "tool",
  },
  {
    name: "Trakt",
    added: "2026-08-23",
    description:
      "Social tracker for movies and shows whose watchlist feeds Sonarr and Radarr import lists",
    website: "https://trakt.tv",
    type: "tool",
  },
  {
    name: "Frankfurter",
    added: "2026-10-02",
    description:
      "Open source API for current and historical reference exchange rates from official sources",
    website: "https://frankfurter.dev",
    type: "platform",
  },
  {
    name: "Cedar",
    added: "2026-11-07",
    description:
      "Policy language and evaluation engine for application authorization",
    website: "https://www.cedarpolicy.com/",
    type: "library",
  },
];
