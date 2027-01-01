# The credential is issued outside Terraform and delivered directly to Pages.
# This UUID identifies the service token record. It cannot authenticate a request.
locals {
  wedding_pages_token_id = "1f556710-692a-435b-9f37-c3fd635d686d" # gitleaks:allow -- public resource UUID
}

resource "cloudflare_zero_trust_access_policy" "wedding_pages" {
  account_id = var.cloudflare_account_id
  name       = "Wedding Planner production Pages"
  decision   = "non_identity"
  include = [{
    service_token = { token_id = local.wedding_pages_token_id }
  }]

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_zero_trust_access_application" "wedding_planner" {
  account_id                = var.cloudflare_account_id
  name                      = "Wedding Planner API"
  domain                    = "wedding-planner-api.robbiepalmer95.workers.dev"
  type                      = "self_hosted"
  app_launcher_visible      = false
  options_preflight_bypass  = false
  service_auth_401_redirect = false
  policies = [{
    id         = cloudflare_zero_trust_access_policy.wedding_pages.id
    precedence = 1
  }]

  lifecycle {
    prevent_destroy = true
  }
}
