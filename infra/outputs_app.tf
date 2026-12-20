output "alb_url" {
  description = "Public URL of the Application Load Balancer"
  value       = "http://${aws_lb.main.dns_name}"
}

output "ecs_cluster_name" {
  description = "Name of the ECS Cluster"
  value       = aws_ecs_cluster.main.name
}

output "valkey_endpoint" {
  description = "Primary endpoint of the ElastiCache Valkey cache"
  value       = aws_elasticache_replication_group.valkey.primary_endpoint_address
}

output "cloudmap_namespace" {
  description = "Private DNS namespace for internal service discovery"
  value       = aws_service_discovery_private_dns_namespace.main.name
}
