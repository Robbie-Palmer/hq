mock_provider "cloudflare" {}
mock_provider "neon" {}
mock_provider "posthog" {}
mock_provider "restapi" {}

variables {
  cloudflare_account_id  = "mock-account"
  github_repo_owner      = "example"
  github_repo_name       = "example"
  cf_images_account_hash = "images"
  posthog_key            = "test"
  posthog_api_key        = "test"
  github_token           = "test"
  posthog_project_id     = "1"
  neon_org_id            = "example"
  slack_webhook_url      = "https://example.invalid/mock"

  personal_finance_production_access_client_id     = "prod-id"
  personal_finance_production_access_client_secret = "prod-example"
  personal_finance_preview_access_client_id        = "preview-id"
  personal_finance_preview_access_client_secret    = "preview-example"
}

run "finance_pages_secrets_are_isolated" {
  command = plan
  plan_options {
    target = [cloudflare_pages_project.personal_site]
  }
  assert {
    condition = (
      cloudflare_pages_project.personal_site.deployment_configs[0].production[0].secrets["CF_ACCESS_CLIENT_ID"] == "prod-id" &&
      cloudflare_pages_project.personal_site.deployment_configs[0].production[0].secrets["CF_ACCESS_CLIENT_SECRET"] == "prod-example" &&
      cloudflare_pages_project.personal_site.deployment_configs[0].preview[0].secrets["CF_ACCESS_CLIENT_ID"] == "preview-id" &&
      cloudflare_pages_project.personal_site.deployment_configs[0].preview[0].secrets["CF_ACCESS_CLIENT_SECRET"] == "preview-example"
    )
    error_message = "Pages must use the matching service token in each environment."
  }
}

run "reject_incomplete_pair" {
  command = plan
  plan_options {
    target = [cloudflare_pages_project.personal_site]
  }
  variables {
    personal_finance_preview_access_client_secret = ""
  }
  expect_failures = [cloudflare_pages_project.personal_site]
}

run "reject_shared_token" {
  command = plan
  plan_options {
    target = [cloudflare_pages_project.personal_site]
  }
  variables {
    personal_finance_preview_access_client_id     = "prod-id"
    personal_finance_preview_access_client_secret = "prod-example"
  }
  expect_failures = [cloudflare_pages_project.personal_site]
}

run "bootstrap_omits_missing_tokens" {
  command = plan
  plan_options {
    target = [cloudflare_pages_project.personal_site]
  }
  variables {
    personal_finance_production_access_client_id     = ""
    personal_finance_production_access_client_secret = ""
    personal_finance_preview_access_client_id        = ""
    personal_finance_preview_access_client_secret    = ""
  }
  assert {
    condition = alltrue([for config in [
      cloudflare_pages_project.personal_site.deployment_configs[0].production[0],
      cloudflare_pages_project.personal_site.deployment_configs[0].preview[0]
    ] : !contains(keys(config.secrets), "CF_ACCESS_CLIENT_ID") && !contains(keys(config.secrets), "CF_ACCESS_CLIENT_SECRET")])
    error_message = "Unconfigured environments must omit both service token fields."
  }
}

run "finance_site_has_only_production_finance_bindings" {
  override_resource {
    target = cloudflare_zone.thelongsum
    values = { id = "2d194057d41d53817fe5cea848d7e12b" }
  }
  command = plan
  plan_options {
    target = [cloudflare_pages_domain.thelongsum]
  }
  assert {
    condition = (
      cloudflare_pages_project.thelongsum.name == "thelongsum" &&
      cloudflare_pages_project.thelongsum.deployment_configs[0].production[0].compatibility_date == "2026-12-22" &&
      cloudflare_pages_project.thelongsum.deployment_configs[0].production[0].usage_model == "standard" &&
      cloudflare_pages_project.thelongsum.deployment_configs[0].production[0].environment_variables == tomap({
        DEPLOYMENT_ENV           = "production"
        PERSONAL_FINANCE_API_URL = var.personal_finance_api_url
        POSTHOG_KEY              = var.posthog_key
        POSTHOG_OTLP_BASE_URL    = var.posthog_otlp_base_url
      }) &&
      cloudflare_pages_project.thelongsum.deployment_configs[0].production[0].secrets == tomap({
        CF_ACCESS_CLIENT_ID     = "prod-id"
        CF_ACCESS_CLIENT_SECRET = "prod-example"
      }) &&
      length(cloudflare_pages_domain.thelongsum) == 2 &&
      alltrue([for host in ["@", "www"] :
        cloudflare_pages_domain.thelongsum[host].project_name == "thelongsum" &&
        cloudflare_record.thelongsum[host].proxied &&
        cloudflare_record.thelongsum[host].type == "CNAME"
      ])
    )
    error_message = "Finance must have a separate Pages project with production Finance bindings and both hostnames proxied."
  }
}
