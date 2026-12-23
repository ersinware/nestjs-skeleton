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
      "${aws_s3_bucket.assets.arn}/*",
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
      "${aws_s3_bucket.assets.arn}/*",
    ]
  }
}

resource "aws_iam_role_policy" "ecs_runtime_s3_permissions" {
  name   = "${local.name_prefix}-ecs-runtime-s3"
  role   = var.ecs_runtime_role_name
  policy = data.aws_iam_policy_document.ecs_runtime_s3_permissions_policy.json
}
