# Bootstrap starts with local state on the first apply.
# After `terraform apply` creates the S3 state bucket, uncomment this block
# (setting `bucket` to the `tfstate_bucket_name` output) and run:
#   terraform -chdir=infrastructure/bootstrap init -migrate-state
terraform {
  backend "s3" {
    bucket       = "nestjs-skeleton-production-tfstate-355606404241"
    key          = "bootstrap/terraform.tfstate"
    region       = "eu-north-1"
    encrypt      = true
    use_lockfile = true
  }
}
