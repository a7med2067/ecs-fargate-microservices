resource "aws_service_discovery_private_dns_namespace" "main" {
  name        = local.cloudmap_namespace
  description = "Private DNS namespace for ECS microservices"
  vpc         = module.vpc.vpc_id
}

resource "aws_service_discovery_service" "services" {
  for_each      = local.services
  name          = each.key
  force_destroy = true

  dns_config {
    namespace_id = aws_service_discovery_private_dns_namespace.main.id
    dns_records {
      ttl  = 10
      type = "A"
    }
    routing_policy = "MULTIVALUE"
  }
}
