# Secure Containerized Microservices on AWS ECS Fargate

![AWS](https://img.shields.io/badge/AWS-ECS%20Fargate-FF9900?logo=amazonaws&logoColor=white)
![Terraform](https://img.shields.io/badge/IaC-Terraform-7B42BC?logo=terraform&logoColor=white)
![CI/CD](https://img.shields.io/badge/CI%2FCD-CodePipeline%20V2-C925D1)
![Deployment](https://img.shields.io/badge/Deployment-ECS%20Native%20Blue%2FGreen-2EA44F)

A production-oriented microservices platform built entirely as **Infrastructure as Code (Terraform)** and deployed to **AWS `us-east-1`** on **Amazon ECS Fargate**. Three Node.js services run in private subnets behind an Application Load Balancer, discover each other through **AWS Cloud Map**, share sessions through **ElastiCache (Valkey)**, and ship through a **CodePipeline V2** pipeline with **zero-downtime ECS-native Blue/Green** deployments.

---

## Table of Contents

1. [Highlights](#highlights)
2. [Architecture](#architecture)
3. [Services](#services)
4. [Request Flow](#request-flow)
5. [Networking and Security](#networking-and-security)
6. [CI/CD Pipeline](#cicd-pipeline)
7. [Architecture Decision Records](#architecture-decision-records)
8. [Proof of Work (Screenshots)](#proof-of-work-screenshots)
9. [Repository Structure](#repository-structure)
10. [Getting Started](#getting-started)
11. [Testing the API](#testing-the-api)
12. [Cost and Cleanup](#cost-and-cleanup)
13. [Optional / Phase 2](#optional--phase-2)
14. [Challenges and Lessons Learned](#challenges-and-lessons-learned)
15. [Author](#author)

---

## Highlights

| Area | What was implemented |
|---|---|
| **Network isolation** | Custom VPC across 2 Availability Zones. Services run in private subnets with **no public IPs**. |
| **Service discovery** | Internal DNS through **AWS Cloud Map** (`*.services.local`). Service-to-service traffic never leaves the VPC. |
| **Shared state** | **ElastiCache (Valkey)** stores sessions, so any `auth` task can verify a token issued by another task. |
| **Zero-downtime releases** | **ECS-native Blue/Green** with a test listener on `:8080` and a 5-minute bake time. |
| **Automated delivery** | GitHub → CodePipeline V2 → CodeBuild → ECR → ECS, with GitHub connected through AWS CodeConnections. |
| **Least privilege** | Separate execution, task and Blue/Green infrastructure IAM roles. No hard-coded account IDs. |
| **Secrets** | Credentials live in AWS Secrets Manager and are injected at runtime. |
| **Supply chain** | ECR image scanning on push. |

---

## Architecture

![Architecture diagram](docs/architecture-diagram.png)

> Editable source: [`docs/architecture.drawio`](docs/architecture.drawio) (open it with [diagrams.net](https://app.diagrams.net)).
> Components marked **Optional / Phase 2** in the diagram are intentionally not deployed in the lab. See [Optional / Phase 2](#optional--phase-2).

### Components

| Layer | Services |
|---|---|
| **Edge** | Application Load Balancer, Internet Gateway |
| **Compute** | Amazon ECS on AWS Fargate (3 services), Amazon ECR |
| **Networking** | VPC, public/private subnets, NAT Gateway, S3 Gateway Endpoint, AWS Cloud Map |
| **Data** | ElastiCache (Valkey, Redis-compatible) |
| **Security** | IAM, Secrets Manager, Security Groups |
| **Delivery** | GitHub, CodeConnections, CodePipeline V2, CodeBuild |
| **Observability** | CloudWatch Logs |

---

## Services

| Service | Path prefix | Responsibility |
|---|---|---|
| **auth** | `/api/auth` | Handles sign-in, issues a token, and verifies it at `/api/auth/verify`. Sessions are stored in **Valkey**, so any running task can validate any token. |
| **orders** | `/api/orders` | Accepts an order together with a Bearer token. It validates the token with `auth` over Cloud Map, then sends a notification to `notifications` and returns a confirmation. This is the service wired to the CI/CD pipeline and Blue/Green deployments. |
| **notifications** | `/api/notifications` | Receives notification requests from `orders`, records them (simulated email), and exposes them with `GET /api/notifications`. |

Service-to-service calls are **one-directional**: `orders → auth` and `orders → notifications`.

### ALB routing

| Listener | Rule | Target group |
|---|---|---|
| **`:80` (production)** | `/api/auth*` | auth |
| | `/api/orders*` | orders (Blue/Green) |
| | `/api/notifications*` | notifications |
| **`:8080` (test)** | `/api/orders*` | Green version of orders, used to validate a release before real traffic is shifted |

---

## Request Flow

1. A client calls the ALB on port `80`.
2. The ALB matches the path and forwards the request to the right target group in the private subnets.
3. `POST /api/orders` arrives at **orders** with `Authorization: Bearer <token>`.
4. **orders** calls `auth` through its Cloud Map name to verify the token. `auth` checks the session in **Valkey**.
5. On success, **orders** calls **notifications** internally, which records the notification.
6. **orders** returns the order confirmation to the client.

---

## Networking and Security

### Network layout

| Tier | Subnets | Contents |
|---|---|---|
| **Public** | 2 AZs | Application Load Balancer, NAT Gateway |
| **Private (app)** | 2 AZs | `auth`, `orders`, `notifications` Fargate tasks |
| **Private (data)** | 2 AZs | ElastiCache (Valkey) |

- The **NAT Gateway** lets private tasks reach ECR, Secrets Manager and CloudWatch without being reachable from the internet.
- The **S3 Gateway Endpoint** keeps ECR image-layer downloads off the NAT Gateway, which reduces cost.

### Security Group chaining

```text
Internet ──► SG-ALB (:80, :8080)
                └──► SG-ECS (from SG-ALB + SG-ECS self on service ports)
                          └──► SG-Data (Valkey :6379, from SG-ECS only)
```

The self-referencing rule on `SG-ECS` is required so `orders` can call `auth` and `notifications` directly through Cloud Map.

### IAM roles

| Role | Purpose |
|---|---|
| `ecs-microservices-exec-role` | Infrastructure access at task start: pull images from ECR, write logs to CloudWatch, read secrets from Secrets Manager. |
| `ecs-microservices-task-role` | Permissions for the application code while it runs. |
| `ecs-microservices-ecs-bg-infra-role` | Lets ECS-native Blue/Green swap target groups on the ALB. |

Account ID and region are resolved with `data.aws_caller_identity.current.account_id` and `data.aws_region.current.name`, so nothing is hard-coded.

---

## CI/CD Pipeline

```text
GitHub ──► CodePipeline V2 ──► CodeBuild ──► ECR
                │                                │
                └────────► Amazon ECS ◄──────────┘
                           (Native Blue/Green)
```

1. **Source**: GitHub is connected through AWS CodeConnections (`ecs-microservices-github`), scoped to this repository only.
2. **Build**: `buildspec.yml` builds the `orders` image, tags it with the first 7 characters of the Git commit SHA plus `latest`, pushes it to ECR, and emits `imagedefinitions.json`.
3. **Deploy**: ECS starts a Green task set, the test listener (`:8080`) exposes it for validation, traffic is shifted on `:80`, and a **5-minute bake time** keeps Blue available for rollback.

**Result:** the pipeline passed Source → Build → Deploy on commit `e65b4ca2`. The full Blue/Green cycle took **6 minutes 49 seconds**, including the 5-minute bake time.

---

## Architecture Decision Records

| ADR | Decision |
|---|---|
| [001 – ECS-native Blue/Green](docs/adr/001-ecs-native-blue-green.md) | The first design used **AWS CodeDeploy** for ECS. On an AWS Free Plan account it failed with `SubscriptionRequiredException`. The design moved to **ECS-native Blue/Green** configured directly in `aws_ecs_service.orders`, with `bake_time_in_minutes = 5`. Because `load_balancer` is in `ignore_changes`, the service was replaced cleanly with `terraform apply -replace="aws_ecs_service.orders"`. |

### Why these choices

| Choice | Reason |
|---|---|
| **Fargate over EC2** | No servers or capacity to manage, and per-task isolation. |
| **Cloud Map over hard-coded URLs** | Tasks change IPs on every deployment. DNS names stay stable. |
| **Valkey for sessions** | Keeps the services stateless so tasks can scale and be replaced freely. |
| **Private subnets with no public IPs** | Only the ALB is exposed to the internet. |
| **Terraform for everything** | The whole environment is reproducible and can be destroyed with one command. |

---

## Proof of Work (Screenshots)

### 1. Routing and load balancing

**ALB path-based routing rules**

![ALB routing rules](docs/screenshots/alb-routing-rules.png)

**Target groups and health status**

![ALB target groups](docs/screenshots/alb-target-groups.png)

### 2. Containers

**Three services running as Active on ECS Fargate**

![ECS services](docs/screenshots/ecs-services.png)

**ECR repositories and pushed images**

![ECR repositories](docs/screenshots/ecr-repos.png)

**ECR vulnerability scan results**

![ECR scan](docs/screenshots/ecr-scan.png)

### 3. CI/CD

**GitHub connected through AWS CodeConnections (status: Available)**

![GitHub CodeConnection](docs/screenshots/github-codeconnection-available.png)

**CodePipeline V2: Source → Build → Deploy all succeeded**

![CodePipeline succeeded](docs/screenshots/codepipeline-v2-succeeded.png)

### 4. Zero-downtime Blue/Green

**During deployment: two tasks running and the Green task Healthy**

![Blue/Green in progress](docs/screenshots/ecs-bluegreen-in-progress.png)

**Deployment completed (6m 49s, including 5m bake time)**

![Blue/Green success](docs/screenshots/ecs-bluegreen-deploy-success.png)

### 5. Functional validation

**Shared session: two `auth` tasks verify the same token through Valkey**

![Valkey shared session](docs/screenshots/valkey-shared-session.png)

**Creating an order through `/api/orders`, which calls `auth` and `notifications` internally**

![Order flow](docs/screenshots/api-order-flow.png)

**Listing notifications through `/api/notifications`**

![Notifications API](docs/screenshots/api-notifications.png)

---

## Repository Structure

```text
ecs-fargate-microservices/
├── services/                          # auth, orders, notifications (source + Dockerfiles)
├── infra/                             # Terraform: VPC, ALB, ECS, Valkey, ECR, IAM, CI/CD
├── docs/
│   ├── adr/
│   │   └── 001-ecs-native-blue-green.md
│   ├── screenshots/                   # 12 screenshots proving each stage
│   ├── architecture.drawio            # editable diagram source
│   └── architecture-diagram.png       # diagram shown in this README
├── buildspec.yml                      # CodeBuild: build, push to ECR, imagedefinitions.json
└── README.md
```

---

## Getting Started

### Prerequisites

- An AWS account and an IAM user or role with permission to create the resources above
- [AWS CLI v2](https://aws.amazon.com/cli/), configured with `aws configure`
- [Terraform](https://developer.hashicorp.com/terraform/install)
- [Docker](https://www.docker.com/products/docker-desktop/) and Node.js 20

### 1. Run the services locally (optional)

```bash
docker compose up --build
```

### 2. Provision the infrastructure

```bash
cd infra
terraform init
terraform plan -var="enable_nat_gateway=true"
terraform apply -var="enable_nat_gateway=true"
```

### 3. Build and push the images

```bash
REGION=us-east-1
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REGISTRY=$ACCOUNT.dkr.ecr.$REGION.amazonaws.com

aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin $REGISTRY

# repeat for auth, orders and notifications
docker build -t $REGISTRY/<repo-name>:latest services/<service>
docker push $REGISTRY/<repo-name>:latest
```

Tasks fail to start if the image does not exist yet, so push the images before the ECS services need them.

### 4. Authorize the GitHub connection

In the AWS console open **Developer Tools → Settings → Connections**, find `ecs-microservices-github` and complete the one-time authorization. The status must show **Available** before the pipeline can run.

### 5. Trigger a deployment

Push a commit to the repository. CodePipeline starts automatically and runs Source → Build → Deploy.

---

## Testing the API

Get the ALB DNS name:

```bash
cd infra
terraform output
export ALB=<alb-dns-name>
```

```bash
# 1. Sign in and get a token
curl -X POST http://$ALB/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"demo","password":"demo"}'

# 2. Verify token / service info
curl http://$ALB/api/auth/info

# 3. Create an order with the token
curl -X POST http://$ALB/api/orders \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"item":"Cloud Hoodie","amount":45}'

# 4. See the notification created by the order
curl http://$ALB/api/notifications
```

To test a new `orders` release before shifting real traffic, call the **test listener** during a deployment:

```bash
curl http://$ALB:8080/api/orders
```

---

## Cost and Cleanup

The **ALB, NAT Gateway and ElastiCache** are billed by the hour while they exist, so this lab is designed to be created, demonstrated and destroyed.

> **Lab note:** the lab deployment uses **Single-AZ resources and one NAT Gateway** to minimize hourly cost. The diagram shows the production layout across two Availability Zones.

Destroy everything when you are done:

```bash
cd infra
terraform destroy -var="enable_nat_gateway=true"
```

Then verify in the console that nothing is left running: NAT Gateways, Elastic IPs, Load Balancers, ElastiCache clusters, ECR images and CloudWatch log groups.

---

## Optional / Phase 2

These are shown in the architecture diagram but are **not deployed** in the lab:

| Item | Purpose |
|---|---|
| **Route 53** | Friendly DNS name (alias record to the ALB) |
| **ACM and HTTPS listener** | TLS termination on the ALB |
| **RDS PostgreSQL (Multi-AZ)** | Persistent relational data for `orders` |
| **AWS X-Ray** | Distributed tracing and service map |
| **AWS WAF** | Web application firewall in front of the ALB |
| **Interface VPC Endpoints** | Private access to ECR, Secrets Manager and CloudWatch instead of using the NAT Gateway |

---

## Challenges and Lessons Learned

| Challenge | Resolution |
|---|---|
| CodeDeploy for ECS returned `SubscriptionRequiredException` on the Free Plan | Switched to **ECS-native Blue/Green** and documented it in ADR 001. |
| Changing the load balancer configuration of an existing ECS service is ignored by Terraform because of `ignore_changes` | Forced a clean replacement with `terraform apply -var="enable_nat_gateway=true" -replace="aws_ecs_service.orders"`. |
| `orders` could not reach `auth` and `notifications` inside the VPC | Added a self-referencing rule on `SG-ECS` so tasks can talk to each other directly. |
| Sessions were lost when a request hit a different `auth` task | Moved session storage to **ElastiCache (Valkey)** so all tasks share state. |
| Tasks in private subnets could not pull images | Provided egress through the NAT Gateway and added an S3 Gateway Endpoint for ECR layers. |

---

## Author

**Ahmed Adel**
[LinkedIn](https://www.linkedin.com/in/ahmed-adel-tech/) · [GitHub](https://github.com/a7med2067)

Built as the graduation project for the AWS Certified Solutions Architect – Associate course.