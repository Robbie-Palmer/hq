mock_provider "doppler" {}

mock_provider "github" {
  mock_data "github_user" {
    defaults = {
      id = 8760191
    }
  }
}

mock_provider "tfe" {
  mock_data "tfe_workspace" {
    defaults = {
      execution_mode      = "local"
      auto_apply          = false
      global_remote_state = false
    }
  }
}

variables {
  hcp_projects            = {}
  hcp_roots               = {}
  enable_existing_imports = false
}

run "work_graph_analytics_delivery_boundary" {
  command = plan

  assert {
    condition = (
      doppler_environment.managed["work-graph/analytics"].slug == "analytics" &&
      doppler_environment.managed["work-graph/analytics"].name == "Production Analytics" &&
      !doppler_environment.managed["work-graph/analytics"].personal_configs
    )
    error_message = "Work Graph analytics must use a dedicated non-personal Doppler environment."
  }

  assert {
    condition = length([
      for config in values(doppler_config.managed) : config
      if config.project == "work-graph" && config.environment == "analytics"
    ]) == 0
    error_message = "Work Graph analytics must use the environment root config without paid config inheritance."
  }

  assert {
    condition = (
      github_repository_environment.managed["hq/production-work-graph-analytics"].environment == "production-work-graph-analytics" &&
      github_repository_environment.managed["hq/production-work-graph-analytics"].deployment_branch_policy[0].protected_branches
    )
    error_message = "Work Graph analytics must publish through its protected GitHub environment."
  }
}

run "cloudflare_access_delivery_boundaries" {
  command = plan

  assert {
    condition     = doppler_project.managed["cloudflare-access"].name == "cloudflare-access"
    error_message = "The root must have its own Doppler project."
  }

  assert {
    condition     = doppler_environment.managed["cloudflare-access/ops"].slug == "ops"
    error_message = "The root must have an operations environment."
  }

  assert {
    condition = toset([
      for config in values(doppler_config.managed) :
      "${config.project}/${config.environment}/${config.name}"
      if config.project == "cloudflare-access"
      ]) == toset([
      "cloudflare-access/ops/ops_plan",
      "cloudflare-access/ops/ops_drift",
      "cloudflare-access/ops/ops_apply",
    ])
    error_message = "The root must separate plan, drift, and apply configs."
  }

  assert {
    condition = length([
      for environment in values(github_repository_environment.managed) : environment
      if startswith(environment.environment, "production-cloudflare-access")
    ]) == 3
    error_message = "The root must have plan, drift, and apply GitHub environments."
  }

  assert {
    condition     = github_repository_environment.managed["hq/production-cloudflare-access-plan"].reviewers[0].users == toset([8760191])
    error_message = "The plan environment must require the declared reviewer."
  }

  assert {
    condition     = github_repository_environment.managed["hq/production-cloudflare-access"].reviewers[0].users == toset([8760191])
    error_message = "The apply environment must require the declared reviewer."
  }

  assert {
    condition     = length(github_repository_environment.managed["hq/production-cloudflare-access-drift"].reviewers) == 0
    error_message = "The read-only drift environment must run without a reviewer gate."
  }

  assert {
    condition = toset([
      for policy in values(github_repository_environment_deployment_policy.managed) :
      "${policy.environment}/${policy.branch_pattern}"
      if startswith(policy.environment, "production-cloudflare-access")
      ]) == toset([
      "production-cloudflare-access-drift/main",
      "production-cloudflare-access/main",
    ])
    error_message = "Drift and apply must be restricted to the main branch."
  }

  assert {
    condition = length([
      for policy in values(github_repository_environment_deployment_policy.managed) : policy
      if startswith(policy.environment, "production-cloudflare-access")
    ]) == 2
    error_message = "Only the drift and apply environments may use custom branch policies."
  }

  assert {
    condition = alltrue([
      github_repository_environment.managed["hq/production-cloudflare-access-drift"].deployment_branch_policy[0].custom_branch_policies,
      github_repository_environment.managed["hq/production-cloudflare-access"].deployment_branch_policy[0].custom_branch_policies,
    ])
    error_message = "Drift and apply must enable custom branch policies."
  }
}

run "homelab_tailnet_delivery_boundaries" {
  command = plan

  assert {
    condition = (
      doppler_environment.managed["homelab/prd_tailnet_values"].slug == "prd_tailnet_values" &&
      doppler_environment.managed["homelab/prd_tailnet_values"].name == "Production Tailnet Values" &&
      !doppler_environment.managed["homelab/prd_tailnet_values"].personal_configs
    )
    error_message = "Tailnet delivery must use its dedicated non-personal Doppler environment."
  }

  assert {
    condition = toset([
      for config in values(doppler_config.managed) :
      "${config.project}/${config.environment}/${config.name}"
      if startswith(config.name, "prd_tailnet")
      ]) == toset([
      "homelab/prd_tailnet_values/prd_tailnet_values",
      "homelab/prd_tailnet_values/prd_tailnet_values_infra",
      "homelab/prd_tailnet_values/prd_tailnet_values_infra_plan",
    ])
    error_message = "Tailnet delivery must declare the shared values, read-only plan, and write apply Doppler configs."
  }

  assert {
    condition = length([
      for environment in values(github_repository_environment.managed) : environment
      if startswith(environment.environment, "production-tailnet-infra")
    ]) == 3
    error_message = "Tailnet delivery must have plan, drift, and apply GitHub environments."
  }

  assert {
    condition     = github_repository_environment.managed["hq/production-tailnet-infra-plan"].reviewers[0].users == toset([8760191])
    error_message = "The tailnet plan environment must require the declared reviewer."
  }

  assert {
    condition     = github_repository_environment.managed["hq/production-tailnet-infra"].reviewers[0].users == toset([8760191])
    error_message = "The tailnet apply environment must require the declared reviewer."
  }

  assert {
    condition     = length(github_repository_environment.managed["hq/production-tailnet-infra-drift"].reviewers) == 0
    error_message = "The tailnet drift environment must run without a reviewer gate."
  }

  assert {
    condition = toset([
      for policy in values(github_repository_environment_deployment_policy.managed) :
      "${policy.environment}/${policy.branch_pattern}"
      if startswith(policy.environment, "production-tailnet-infra")
      ]) == toset([
      "production-tailnet-infra-drift/main",
      "production-tailnet-infra/main",
    ])
    error_message = "Tailnet drift and apply must be restricted to main."
  }
}

run "personal_finance_delivery_boundaries" {
  command = plan

  assert {
    condition     = doppler_project.managed["personal-finance"].name == "personal-finance"
    error_message = "Personal Finance must have its own Doppler project."
  }

  assert {
    condition = toset([
      for environment in values(doppler_environment.managed) :
      "${environment.project}/${environment.slug}"
      if environment.project == "personal-finance"
      ]) == toset([
      "personal-finance/ops",
      "personal-finance/drift",
      "personal-finance/apply",
      "personal-finance/backup",
    ])
    error_message = "Personal Finance must stay within the four-environment Developer-plan limit."
  }

  assert {
    condition = length([
      for config in values(doppler_config.managed) : config
      if startswith(config.project, "personal-finance")
    ]) == 0
    error_message = "Personal Finance must use environment root configs because this Doppler workplace does not support config inheritance."
  }

  assert {
    condition = toset([
      for environment in values(doppler_environment.managed) :
      "${environment.project}/${environment.slug}"
      if environment.project == "personal-finance-operations"
      ]) == toset([
      "personal-finance-operations/preview",
      "personal-finance-operations/alerts",
    ])
    error_message = "Personal Finance preview and alert credentials must use isolated root configs in a second Doppler project."
  }

  assert {
    condition = length([
      for environment in values(github_repository_environment.managed) : environment
      if startswith(environment.environment, "production-personal-finance")
    ]) == 5
    error_message = "Personal Finance must have plan, drift, apply, backup, and alert GitHub environments."
  }

  assert {
    condition     = github_repository_environment.managed["hq/production-personal-finance-plan"].reviewers[0].users == toset([8760191])
    error_message = "The Personal Finance plan environment must require the declared reviewer."
  }

  assert {
    condition     = github_repository_environment.managed["hq/production-personal-finance"].reviewers[0].users == toset([8760191])
    error_message = "The Personal Finance apply environment must require the declared reviewer."
  }

  assert {
    condition     = length(github_repository_environment.managed["hq/production-personal-finance-drift"].reviewers) == 0
    error_message = "The Personal Finance drift environment must run without a reviewer gate."
  }

  assert {
    condition = alltrue([
      for environment in [
        "hq/preview-personal-finance",
        "hq/production-personal-finance-backup",
        "hq/production-personal-finance-alerting",
      ] : length(github_repository_environment.managed[environment].reviewers) == 0
    ])
    error_message = "Personal Finance preview, backup, and alert environments must run without reviewer gates."
  }

  assert {
    condition = length([
      for policy in values(github_repository_environment_deployment_policy.managed) : policy
      if policy.environment == "preview-personal-finance"
    ]) == 0
    error_message = "The Personal Finance preview environment must not restrict deployments to main."
  }

  assert {
    condition = toset([
      for policy in values(github_repository_environment_deployment_policy.managed) :
      "${policy.environment}/${policy.branch_pattern}"
      if startswith(policy.environment, "production-personal-finance")
      ]) == toset([
      "production-personal-finance-drift/main",
      "production-personal-finance/main",
      "production-personal-finance-backup/main",
      "production-personal-finance-alerting/main",
    ])
    error_message = "Personal Finance drift, apply, backup, and alert operations must be restricted to main."
  }
}

run "vector_runtime_config_is_managed" {
  command = plan

  assert {
    condition = anytrue([
      for config in values(doppler_config.managed) :
      config.name == "prd_vector_development" &&
      config.project == "homelab" &&
      config.environment == "prd"
    ])
    error_message = "The existing Vector runtime config must be managed by account-foundation."
  }

  assert {
    condition = anytrue([
      for config in values(doppler_config.managed) :
      config.name == "dev_agent_observability" &&
      config.project == "personal-site" &&
      config.environment == "dev"
    ])
    error_message = "The Vector PostHog read config must be managed by account-foundation."
  }

  assert {
    condition = contains(
      local.unimported_doppler_config_ids,
      "personal-site/dev/dev_agent_observability",
    )
    error_message = "The new Vector PostHog config must be created instead of imported."
  }
}

run "cloudflare_token_bootstrap_is_restricted" {
  command = plan

  assert {
    condition = (
      doppler_project.managed["cloudflare-token-bootstrap"].name == "cloudflare-token-bootstrap" &&
      doppler_config.managed["cloudflare-token-bootstrap/ops/ops_provisioner"].name == "ops_provisioner"
    )
    error_message = "Cloudflare token authority must have a separately managed Doppler project and config."
  }

  assert {
    condition = (
      github_repository_environment.managed["hq/production-cloudflare-token-bootstrap"].can_admins_bypass == false &&
      github_repository_environment.managed["hq/production-cloudflare-token-bootstrap"].reviewers[0].users == toset([8760191]) &&
      github_repository_environment.managed["hq/production-cloudflare-token-bootstrap"].deployment_branch_policy[0].custom_branch_policies == true
    )
    error_message = "Cloudflare token provisioning must require a reviewer and explicit branch policies."
  }

  assert {
    condition = (
      github_repository_environment_deployment_policy.managed["hq/production-cloudflare-token-bootstrap/main"].branch_pattern == "main" &&
      github_repository_environment_deployment_policy.managed["hq/production-cloudflare-token-bootstrap/refs/pull/*/merge"].branch_pattern == "refs/pull/*/merge"
    )
    error_message = "Cloudflare token provisioning must be restricted to reviewed main and pull-request runs."
  }
}

run "wedding_planner_production_boundary" {
  command = plan

  assert {
    condition = (
      !contains(keys(doppler_project.managed), "wedding-planner") &&
      doppler_config.managed["personal-site/ops/ops_wedding_planner_prd"].name == "ops_wedding_planner_prd" &&
      !doppler_environment.managed["personal-site/ops"].personal_configs &&
      !contains(local.unimported_doppler_config_ids, "personal-site/ops/ops_wedding_planner_prd") &&
      github_repository_environment.managed["hq/production-wedding-planner"].reviewers[0].users == toset([8760191]) &&
      github_repository_environment_deployment_policy.managed["hq/production-wedding-planner/main"].branch_pattern == "main"
    )
    error_message = "Wedding Planner needs its own production credentials and a reviewed main-only deployment."
  }
}

run "inbox_signal_content_keys_are_separate_from_deployment" {
  command = plan

  assert {
    condition = toset(keys(doppler_config.inbox_signal)) == toset([
      "ops_inbox_signal_production", "ops_inbox_signal_deploy"
      ]) && alltrue([
      for config in doppler_config.inbox_signal :
      config.project == "personal-site" && config.environment == "ops"
    ])
    error_message = "Keep Inbox Signal production keys and deployment credentials in separate configs."
  }
}
