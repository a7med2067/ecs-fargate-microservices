resource "aws_elasticache_subnet_group" "valkey" {
  name       = "${var.project_name}-valkey-subnets"
  subnet_ids = module.vpc.private_subnets
}

resource "aws_elasticache_replication_group" "valkey" {
  replication_group_id       = "${var.project_name}-valkey"
  description                = "Single-node Valkey cache for auth sessions"
  engine                     = "valkey"
  engine_version             = "8.0"
  node_type                  = "cache.t4g.micro"
  num_cache_clusters         = 1
  automatic_failover_enabled = false
  multi_az_enabled           = false
  port                       = 6379
  subnet_group_name          = aws_elasticache_subnet_group.valkey.name
  security_group_ids         = [aws_security_group.cache.id]
  transit_encryption_enabled = false
  apply_immediately          = true
}
