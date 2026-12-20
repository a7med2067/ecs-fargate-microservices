ADR 001: Migrate from AWS CodeDeploy to ECS-Native Blue/Green Deployments

Status: Accepted

Date: 2026-12-20

Scope: CI/CD deployment strategy for the orders ECS Fargate service

Context

The initial CI/CD design used AWS CodePipeline triggering AWS CodeDeploy (deployment_controller = CODE_DEPLOY) to perform Blue/Green deployments on Amazon ECS Fargate.

When applying the Terraform configuration on an AWS Free Plan account, CodeDeploy API operations failed with SubscriptionRequiredException, blocking the creation of CodeDeploy applications and deployment groups.

Decision

Replace AWS CodeDeploy with Amazon ECS-native Blue/Green deployments (deployment_controller = ECS, strategy = BLUE_GREEN) orchestrated directly by CodePipeline V2.

Key implementation details:

Removed aws_iam_role.codedeploy and its AWSCodeDeployRoleForECS attachment.

Added aws_iam_role.ecs_bg_infra with AmazonECSInfrastructureRolePolicyForLoadBalancers for ECS to manage ALB target group shifting.

Configured load_balancer.advanced_configuration referencing the production listener rule, :8080 test listener rule, and alternate Green target group.

Set bake_time_in_minutes = 5 to allow post-shift verification before terminating old Blue tasks.

Kept load_balancer inside lifecycle { ignore_changes = [...] } so subsequent terraform apply runs do not revert ECS-managed target group swaps.

Consequences

Positive

Eliminates the CodeDeploy dependency and works cleanly on the AWS Free Plan.

Simpler architecture with fewer IAM roles, no appspec.yaml, and native visibility inside the ECS Service → Deployments timeline.

Preserves true zero-downtime Blue/Green delivery with a test listener (:8080), production traffic shifting, and a 5-minute bake window.

Trade-offs & Future Improvements

CloudWatch Alarms and Deployment Circuit Breaker are currently disabled in the lab environment; enabling them in production will provide automated rollback on elevated 5xx or latency metrics.

Migrating an existing CODE_DEPLOY service required terraform apply -replace="aws_ecs_service.orders" because load_balancer is ignored on in-place updates.