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

run "dedicated_wedding_origins_and_tokens" {
  command = plan
  plan_options {
    target = [cloudflare_pages_project.personal_site]
  }
  variables {
    wedding_planner_production_proxy = { origin = "https://wedding-planner-api.robbiepalmer95.workers.dev", client_id = "host", client_secret = "host-test" }
    wedding_planner_preview_proxy    = { origin = "https://wedding-pr-{pr}.example.test", client_id = "preview", client_secret = "preview-test" }
  }
  assert {
    condition = (
      cloudflare_pages_project.personal_site.deployment_configs[0].production[0].secrets["WEDDING_ACCESS_CLIENT_ID"] == "host" &&
      cloudflare_pages_project.personal_site.deployment_configs[0].preview[0].secrets["WEDDING_ACCESS_CLIENT_SECRET"] == "preview-test" &&
      cloudflare_pages_project.personal_site.deployment_configs[0].production[0].environment_variables["WEDDING_PLANNER_API_URL"] == "https://wedding-planner-api.robbiepalmer95.workers.dev" &&
      cloudflare_pages_project.personal_site.deployment_configs[0].preview[0].environment_variables["WEDDING_PLANNER_API_PREVIEW_ORIGIN_TEMPLATE"] == "https://wedding-pr-{pr}.example.test" &&
      !contains(keys(cloudflare_pages_project.personal_site.deployment_configs[0].preview[0].environment_variables), "WEDDING_PLANNER_API_URL")
    )
    error_message = "Wedding Planner origins and Access credentials must stay in the intended environment."
  }
}

run "reject_finance_token_reuse" {
  command = plan
  plan_options {
    target = [cloudflare_pages_project.personal_site]
  }
  variables {
    wedding_planner_production_proxy = { origin = "https://wedding-planner-api.robbiepalmer95.workers.dev", client_id = "prod-id", client_secret = "prod-example" }
  }
  expect_failures = [cloudflare_pages_project.personal_site]
}

run "reject_fixed_preview_origin" {
  command = plan
  plan_options {
    target = [cloudflare_pages_project.personal_site]
  }
  variables {
    wedding_planner_preview_proxy = { origin = "https://wedding.example.test", client_id = "host", client_secret = "host-test" }
  }
  expect_failures = [var.wedding_planner_preview_proxy]
}

run "reject_unprotected_production_origin" {
  command = plan
  plan_options {
    target = [cloudflare_pages_project.personal_site]
  }
  variables {
    wedding_planner_production_proxy = { origin = "https://other.example.test", client_id = "host", client_secret = "host-test" }
  }
  expect_failures = [var.wedding_planner_production_proxy]
}
