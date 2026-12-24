locals {
  asset_objects_arn = "${aws_s3_bucket.assets.arn}/*"
}

# ECS Runtime Role Asset Bucket Policy (scoped to this bucket and actual app storage operations)
data "aws_iam_policy_document" "ecs_runtime_s3_permissions_policy" {
  statement {
    sid    = "ReadAssetBucketAndObjects"
    effect = "Allow"
    actions = [
      "s3:ListBucket",
      "s3:GetObject",
    ]
    resources = [
      aws_s3_bucket.assets.arn,
      local.asset_objects_arn,
    ]
  }

  statement {
    sid    = "WriteAssetObjects"
    effect = "Allow"
    actions = [
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:AbortMultipartUpload",
    ]
    resources = [
      local.asset_objects_arn,
    ]
  }
}

resource "aws_iam_role_policy" "ecs_runtime_s3_permissions" {
  name   = "${var.name_prefix}-ecs-runtime-s3"
  role   = var.ecs_runtime_role_name
  policy = data.aws_iam_policy_document.ecs_runtime_s3_permissions_policy.json
}
