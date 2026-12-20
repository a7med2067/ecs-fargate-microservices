data "aws_region" "current" {}

data "aws_ecr_repository" "services" {
  for_each = toset(["auth", "orders", "notifications"])
  name     = "${var.project_name}/${each.key}"
}

variable "image_tag" {
  description = "Docker image tag in ECR (pinned to Git commit SHA for traceability)"
  type        = string
  default     = "252956c"
}

locals {
  cloudmap_namespace = "services.local"
  container_port     = 3000

  services = {
    auth = {
      priority      = 10
      path_patterns = ["/api/auth", "/api/auth/*"]
      environment = [
        { name = "PORT", value = "3000" },
        { name = "REDIS_URL", value = "redis://${aws_elasticache_replication_group.valkey.primary_endpoint_address}:6379" }
      ]
      secrets = [
        { name = "AUTH_SECRET", valueFrom = aws_secretsmanager_secret.auth_secret.arn }
      ]
    }
    orders = {
      priority      = 20
      path_patterns = ["/api/orders", "/api/orders/*"]
      environment = [
        { name = "PORT", value = "3000" },
        { name = "AUTH_URL", value = "http://auth.${local.cloudmap_namespace}:3000" },
        { name = "NOTIFICATIONS_URL", value = "http://notifications.${local.cloudmap_namespace}:3000" }
      ]
      secrets = []
    }
    notifications = {
      priority      = 30
      path_patterns = ["/api/notifications", "/api/notifications/*"]
      environment = [
        { name = "PORT", value = "3000" }
      ]
      secrets = []
    }
  }
}
