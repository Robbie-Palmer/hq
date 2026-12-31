import type { Experience } from "@/lib/api/experience";
import type { Project } from "@/lib/api/projects";

const INCLUDED_PROJECT_STATUSES = new Set(["completed", "in_progress", "live"]);
const INDEPENDENT_PROJECT_LIMIT = 2;
const RESUME_SUMMARY =
  "Principal architect and hands-on engineer with 10 years delivering production machine-learning, computer-vision, data, and cloud systems. Spent nearly five years building software for health-tech research and computational pathology. Motivated by mission-led work and comfortable setting technical direction while building across the stack.";
const RESUME_SKILLS = [
  "System architecture",
  "Python",
  "TypeScript",
  "Machine learning",
  "AWS",
  "Terraform",
  "PyTorch",
  "MLOps",
  "Observability",
  "Agentic systems",
];
const PREFERRED_PROJECT_SLUGS = [
  "agentic-code-review",
  "personal-finance-app",
] as const;
const INDEPENDENT_PROJECT_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "agentic-code-review":
    "Live GitHub App for stateful, model-agnostic code review across agent-driven software delivery",
  "personal-finance-app":
    "Actively used financial-planning application for household wealth, cash flow, mortgages, tax, and long-term scenarios",
};
const INDEPENDENT_PROJECT_TECHNOLOGIES: Readonly<
  Record<string, readonly string[]>
> = {
  "agentic-code-review": [
    "TypeScript",
    "Cloudflare Workers",
    "Cloudflare Workflows",
    "OpenRouter",
  ],
  "personal-finance-app": [
    "React",
    "TypeScript",
    "Next.js",
    "Redux Toolkit",
    "XState",
  ],
};
const CAREER_PROJECT_SLUGS = [
  "real-time-multi-camera-video-analytics",
  "multi-modal-product-search",
  "pii-detection",
  "genomic-prediction",
] as const;

export interface ResumeProject {
  action?: {
    label: "Live" | "Source";
    url: string;
  };
  slug: string;
  title: string;
  description: string;
  technologies: string[];
  url: string;
}

export interface ResumeProfessionalProject {
  company: string;
  description: string;
  slug: string;
  technologies: string[];
  title: string;
  url: string;
}

export interface ResumeData {
  person: {
    name: string;
    website: string;
    github: string;
    linkedin: string;
  };
  headline: string;
  summary: string;
  experiences: Experience[];
  independentProjects: ResumeProject[];
  professionalProjects: ResumeProfessionalProject[];
  skills: string[];
}

interface ResumeProfile {
  name: string;
  website: string;
  github: string;
  linkedin: string;
}

function projectSortKey(project: Project): string {
  return `${project.updated ?? project.date}\0${project.date}\0${project.title}`;
}

function selectIndependentProjects(
  projects: Project[],
  website: string,
): ResumeProject[] {
  const eligibleProjects = projects
    .filter(
      (project) =>
        !project.role && INCLUDED_PROJECT_STATUSES.has(project.status),
    )
    .sort((left, right) =>
      projectSortKey(right).localeCompare(projectSortKey(left), "en"),
    );
  const projectsBySlug = new Map(
    eligibleProjects.map((project) => [project.slug, project]),
  );
  const preferredProjects = PREFERRED_PROJECT_SLUGS.flatMap((slug) => {
    const project = projectsBySlug.get(slug);
    return project ? [project] : [];
  });
  const preferredSlugs = new Set(preferredProjects.map(({ slug }) => slug));

  return [
    ...preferredProjects,
    ...eligibleProjects.filter(({ slug }) => !preferredSlugs.has(slug)),
  ]
    .slice(0, INDEPENDENT_PROJECT_LIMIT)
    .map((project) => {
      const liveUrl = project.demoUrl ?? project.productUrl;
      const action = liveUrl
        ? { label: "Live" as const, url: liveUrl }
        : project.repoUrl
          ? { label: "Source" as const, url: project.repoUrl }
          : undefined;
      return {
        action,
        slug: project.slug,
        title: project.title,
        description:
          INDEPENDENT_PROJECT_DESCRIPTIONS[project.slug] ?? project.description,
        technologies: [
          ...(INDEPENDENT_PROJECT_TECHNOLOGIES[project.slug] ??
            project.technologies
              .slice(0, 7)
              .map((technology) => technology.name)),
        ],
        url: new URL(`/projects/${project.slug}`, website).href,
      };
    });
}

function selectProfessionalProjects(
  projects: Project[],
  website: string,
): ResumeProfessionalProject[] {
  const projectsBySlug = new Map(
    projects.map((project) => [project.slug, project]),
  );
  return CAREER_PROJECT_SLUGS.flatMap((slug) => {
    const project = projectsBySlug.get(slug);
    if (!project?.role) return [];
    return [
      {
        company: project.role.company,
        description: project.description,
        slug: project.slug,
        technologies: project.technologies
          .slice(0, 4)
          .map((technology) => technology.name),
        title: project.title,
        url: new URL(`/projects/${project.slug}`, website).href,
      },
    ];
  });
}

export function buildResumeData(
  experiences: Experience[],
  projects: Project[],
  profile: ResumeProfile,
): ResumeData {
  const currentExperience = experiences[0];
  if (!currentExperience) {
    throw new Error("The résumé needs at least one canonical experience");
  }
  return {
    person: profile,
    headline: currentExperience.title,
    summary: RESUME_SUMMARY,
    experiences,
    independentProjects: selectIndependentProjects(projects, profile.website),
    professionalProjects: selectProfessionalProjects(projects, profile.website),
    skills: RESUME_SKILLS,
  };
}
