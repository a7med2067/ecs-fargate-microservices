AWS ECS Fargate Microservices with CI/CD & Native Blue/Green Deployments

A production-oriented microservices platform deployed on Amazon ECS (Fargate) using Terraform, AWS CodePipeline V2, AWS CodeBuild, Amazon ElastiCache (Valkey), and ECS-native Blue/Green deployments.

Highlights: Multi-AZ VPC isolation, Least-Privilege IAM (separate Execution vs. Task roles), private service discovery via AWS Cloud Map, automated Git-SHA Docker builds to Amazon ECR, and zero-downtime Blue/Green traffic shifting with a 5-minute bake time.

Architecture Overview

Networking: Custom VPC spanning 2 Availability Zones (public and private subnets), NAT Gateway for outbound private egress, S3 Gateway VPC Endpoint, and strict Security Group chaining (ALB → ECS → Valkey).

Load Balancing: Application Load Balancer (ALB) with path-based routing:

/api/auth → auth service

/api/orders → orders service (Blue/Green production & :8080 test listener)

/api/notifications → notifications service

Compute & Service Discovery: Three containerized microservices running on AWS Fargate inside private subnets, communicating internally via AWS Cloud Map (services.local).

Caching / Shared State: Amazon ElastiCache for Valkey (private subnet group, accessible only from ECS tasks).

Secrets Management: AWS Secrets Manager for application secrets (injected at task startup via the ECS Task Execution Role).

CI/CD & Zero-Downtime Delivery: CodePipeline V2 connected to GitHub via AWS CodeConnections, triggering CodeBuild to build/tag/push images to Amazon ECR, and deploying orders using ECS-native Blue/Green with automated traffic shifting and a 5-minute bake period.

Repository Structure

ecs-fargate-microservices/
├── services/                 # auth, orders, notifications microservices
├── infra/                    # Terraform IaC (VPC, ALB, ECS, Valkey, ECR, IAM, CI/CD)
├── docs/
│   ├── adr/                  # Architecture Decision Records
│   │   └── 001-ecs-native-blue-green.md
│   ├── screenshots/          # Verified AWS Console & API test evidence
│   ├── architecture.drawio   # Editable diagram source
│   └── architecture-diagram.png
├── buildspec.yml             # CodeBuild instructions (ECR push + imagedefinitions.json)
└── README.md


CI/CD Pipeline & Blue/Green Flow

Source (GitHub_Source): CodePipeline V2 watches main via AWS CodeConnections (least-privilege GitHub App installation scoped strictly to this repository).

Build (Build_Orders_Image): CodeBuild authenticates to ECR, builds the orders Docker image, tags it with the 7-character Git commit SHA and latest, pushes it to ECR, and outputs imagedefinitions.json.

Deploy (Deploy_BlueGreen): Amazon ECS registers a new task definition revision and executes a native Blue/Green deployment:

Launches Green tasks (orders:new) while keeping Blue tasks (orders:old) serving traffic.

Runs target group health checks and shifts test traffic on listener port :8080.

Shifts production traffic to the Green target group.

Waits for a 5-minute bake time.

Terminates the old Blue tasks once healthy.

Quick Start (Deploy & Verify)

Prerequisites: Terraform >= 1.5, AWS CLI configured, Docker, and an AWS account in us-east-1.

# 1. Initialize & validate Terraform
terraform -chdir=infra init
terraform -chdir=infra validate

# 2. Apply infrastructure (with NAT Gateway enabled for private Fargate tasks)
terraform -chdir=infra apply -var="enable_nat_gateway=true"


Post-Apply Steps

Open AWS Console → Developer Tools → Settings → Connections (us-east-1).

Select ecs-microservices-github, click Update pending connection, and authorize the GitHub App for this repository only.

Verify the connection status is Available.

Open CodePipeline → ecs-microservices-orders-pipeline and click Release change (or push to main).

Endpoint Verification

ALB_URL=$(terraform -chdir=infra output -raw alb_url)
curl -i "$ALB_URL/api/auth"
curl -i "$ALB_URL/api/orders"
curl -i "$ALB_URL/api/notifications"


Cleanup (Avoid Ongoing Charges)

terraform -chdir=infra destroy -var="enable_nat_gateway=true"


Security & Cost Considerations

Least-Privilege IAM: Separate ecs-microservices-exec-role (image pull, logs, Secrets Manager read) and ecs-microservices-task-role (application runtime), plus a dedicated ecs-microservices-ecs-bg-infra-role for ECS-native Blue/Green ALB operations.

No Hardcoded Account IDs / Secrets: Terraform references data.aws_caller_identity.current.account_id and data.aws_region.current.name.

Network Isolation: Application tasks and Valkey cache reside exclusively in private subnets with no public IPs.

Account Privacy: All committed screenshots have the AWS Account ID masked.

Documentation & Evidence

Architecture Decision Record: docs/adr/001-ecs-native-blue-green.md

Screenshots (docs/screenshots/):

codepipeline-v2-succeeded.png — End-to-end CodePipeline V2 (Source → Build → Deploy)

ecs-bluegreen-in-progress.png — Zero-downtime transition (2 running, Green 1 Healthy)

ecs-bluegreen-deploy-success.png — Completed Blue/Green deployment (6m 49s, 5m bake time)

ecs-services.png, alb-routing-rules.png, alb-target-groups.png, ecr-repos.png, ecr-scan.png, valkey-shared-session.png

api-order-flow.png, api-notifications.png, github-codeconnection-available.png

Troubleshooting Lessons Learned

CodeDeploy SubscriptionRequiredException on AWS Free Plan: Creating a CodeDeploy application failed due to plan restrictions. Resolved by migrating to ECS-native Blue/Green deployments directly inside aws_ecs_service.

advancedConfiguration field is required on in-place ECS update: Because lifecycle { ignore_changes = [load_balancer, ...] } prevents Terraform from modifying load_balancer during in-place updates, switching from CODE_DEPLOY to ECS required a clean service replacement:

terraform -chdir=infra apply -var="enable_nat_gateway=true" -replace="aws_ecs_service.orders"


Initial CodePipeline Execution Failed in Source: The first execution auto-triggered immediately after terraform apply while the GitHub CodeConnection was still PENDING. Once authorized (Available), triggering Release change succeeded across all stages.