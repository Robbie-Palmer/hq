terraform {
  required_version = "= 1.16.4"

  cloud {
    organization = "robbie-palmer"
    workspaces {
      name = "personal-site-inbox-signal"
    }
  }

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 4.52.12"
    }
    neon = {
      source  = "kislerdm/neon"
      version = "= 0.18.0"
    }
  }
}

variable "cloudflare_account_id" {
  type = string
}

variable "neon_org_id" {
  type = string
}

variable "neon_region" {
  type    = string
  default = "aws-us-east-1"
}

variable "neon_pg_version" {
  type    = number
  default = 17
}

variable "project_ids" {
  type = object({
    production = string
    rehearsal  = string
  })
}
