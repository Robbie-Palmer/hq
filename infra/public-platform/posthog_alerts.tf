# PostHog log alerts.
#
# Error responses and thrown failures are recorded on spans and emitted as
# correlated ERROR logs by packages/observability. Alerting on those logs
# therefore covers the operational failures visible in both Logs and Traces.
#
# Thresholds were simulated against the seven days ending 2026-07-29:
# - recipe-api: one fire for sustained errors
# - recipe-ingest: one fire for an ingestion failure
# - recipe-pages: no fires

locals {
  posthog_log_alert_collection_path = "/api/projects/${var.posthog_project_id}/logs/alerts/"
  posthog_log_alert_item_path       = "${local.posthog_log_alert_collection_path}{id}/"
  posthog_production_filter = {
    key      = "deployment.environment.name"
    type     = "log_resource_attribute"
    operator = "exact"
    value    = "production"
  }

  # Pages request logs use the public path. Some Recipe proxy spans use
  # the upstream path with /api stripped by proxyLeaf.
  recipe_pages_path_filter = {
    key      = "url.path"
    type     = "log_attribute"
    operator = "regex"
    value = join("|", [
      "^/(api/)?(households|notifications|pantry|recipe-drafts|recipe-import-batches|recipe-imports|recipes|shopping-lists)(/|$)",
      "^/api/(admin/term-resolutions|auth|profile)(/|$)",
      "^/[.]well-known/agent-configuration$",
    ])
  }

  posthog_log_alerts = {
    recipe_api_sustained_errors = {
      name                = "Recipe API sustained errors"
      service_names       = ["recipe-api"]
      threshold_count     = 5
      evaluation_periods  = 3
      datapoints_to_alarm = 2
      cooldown_minutes    = 30
      additional_filters  = []
    }
    recipe_ingest_errors = {
      name                = "Recipe ingestion errors"
      service_names       = ["recipe-ingest"]
      threshold_count     = 0
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      cooldown_minutes    = 30
      additional_filters  = []
    }
    recipe_pages_errors = {
      name                = "Recipe Pages errors"
      service_names       = ["recipe-pages"]
      threshold_count     = 0
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      cooldown_minutes    = 30
      additional_filters  = [local.recipe_pages_path_filter]
    }
    wedding_planner_pages_errors = {
      name                = "Wedding Planner Pages errors"
      service_names       = ["recipe-pages"]
      threshold_count     = 0
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      cooldown_minutes    = 30
      additional_filters = [{
        key      = "url.path"
        type     = "log_attribute"
        operator = "exact"
        value    = "/api/wedding-plans/*"
      }]
    }
    personal_finance_pages_errors = {
      name                = "Personal Finance Pages errors"
      service_names       = ["recipe-pages", "personal-finance-pages"]
      threshold_count     = 0
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      cooldown_minutes    = 30
      additional_filters = [{
        key      = "url.path"
        type     = "log_attribute"
        operator = "exact"
        value    = "/api/finance/*"
      }]
    }
  }

  posthog_log_alert_payloads = {
    for key, alert in local.posthog_log_alerts : key => {
      name    = alert.name
      enabled = true
      filters = {
        severityLevels = ["error", "fatal"]
        serviceNames   = alert.service_names
        filterGroup = {
          type = "AND"
          values = [{
            type   = "AND"
            values = concat([local.posthog_production_filter], alert.additional_filters)
          }]
        }
      }
      threshold_count     = alert.threshold_count
      threshold_operator  = "above"
      window_minutes      = 5
      evaluation_periods  = alert.evaluation_periods
      datapoints_to_alarm = alert.datapoints_to_alarm
      cooldown_minutes    = alert.cooldown_minutes
    }
  }
}

resource "restapi_object" "posthog_log_alert" {
  for_each = local.posthog_log_alert_payloads

  path         = local.posthog_log_alert_collection_path
  read_path    = local.posthog_log_alert_item_path
  update_path  = local.posthog_log_alert_item_path
  destroy_path = local.posthog_log_alert_item_path
  id_attribute = "id"
  data         = jsonencode(each.value)

  # PostHog returns scheduling, state, history, and creator metadata alongside
  # the managed definition. Ignore only those server-added fields while still
  # detecting drift in every configured alert field.
  ignore_server_additions = true

  lifecycle {
    prevent_destroy = true

    precondition {
      condition = (
        length(trimspace(each.value.name)) > 0 &&
        length(each.value.filters.serviceNames) > 0 &&
        alltrue([
          for service_name in each.value.filters.serviceNames :
          length(trimspace(service_name)) > 0
        ]) &&
        each.value.threshold_count >= 0 &&
        contains(["above", "below"], each.value.threshold_operator) &&
        contains([5, 10, 15, 30, 60], each.value.window_minutes) &&
        each.value.evaluation_periods >= 1 &&
        each.value.datapoints_to_alarm >= 1 &&
        each.value.datapoints_to_alarm <= each.value.evaluation_periods &&
        each.value.cooldown_minutes >= 0
      )

      error_message = "PostHog log alerts must have valid names, services, thresholds, operators, windows, evaluation periods, datapoints, and cooldowns."
    }
  }
}
