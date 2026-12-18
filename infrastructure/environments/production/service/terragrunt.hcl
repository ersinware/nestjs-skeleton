include "root" {
  path = find_in_parent_folders("root.hcl")
}

locals {
  local_vars = read_terragrunt_config("${get_terragrunt_dir()}/local.hcl")
}

terraform {
  source = "../../../modules/service"
}

inputs = {
  valkey_engine_version         = "9.1"
  valkey_parameter_group_family = "valkey9"
  valkey_node_type              = "cache.t4g.micro"
  valkey_port                   = 6379

  valkey_stores = {
    cache = {
      id_suffix                = "cache"
      description              = "ElastiCache for Valkey cache store (allkeys-lru, ephemeral)."
      maxmemory_policy         = "allkeys-lru"
      snapshot_retention_limit = 0
      snapshot_window          = null
      maintenance_window       = "sun:06:00-sun:07:00"
    }
    session = {
      id_suffix                = "session"
      description              = "ElastiCache for Valkey session store (noeviction, daily snapshot)."
      maxmemory_policy         = "noeviction"
      snapshot_retention_limit = 7
      snapshot_window          = "01:30-02:30"
      maintenance_window       = "sun:04:00-sun:05:00"
    }
    rate_limit = {
      id_suffix                = "rate-limit"
      description              = "ElastiCache for Valkey rate-limit store (noeviction, daily snapshot)."
      maxmemory_policy         = "noeviction"
      snapshot_retention_limit = 7
      snapshot_window          = "02:30-03:30"
      maintenance_window       = "sun:05:00-sun:06:00"
    }
  }

  asset_cors_allowed_origins = local.local_vars.locals.asset_cors_allowed_origins
}
