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
