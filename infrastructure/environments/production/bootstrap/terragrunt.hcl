locals {
  env_vars   = read_terragrunt_config(find_in_parent_folders("env.local.hcl"))
  local_vars = read_terragrunt_config("local.hcl")
}

include "root" {
  path   = find_in_parent_folders("root.hcl")
  expose = true
}

terraform {
  source = "../../../modules/bootstrap"
}

inputs = {
  github_repository                  = include.root.locals.github_repository
  github_environment                 = local.env_vars.locals.environment
  cloudshell_operator_principal_arns = local.local_vars.locals.cloudshell_operator_principal_arns
}
