# ADR 001: Use ECS-native Blue/Green deployments instead of AWS CodeDeploy

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-12-20 |
| **Deciders** | Project author |
| **Scope** | `orders` service deployment strategy and the CI/CD pipeline |

---

## Context

The platform needs **zero-downtime releases** for the `orders` service, with the ability to validate a new version before real users reach it and to roll back quickly.

The first design used the classic AWS approach for ECS Blue/Green:

- **AWS CodeDeploy** (ECS compute platform) as the deployment engine
- Two ALB target groups (Blue and Green) and a production and a test listener
- `appspec` and `taskdef` files produced by the pipeline
- `deployment_controller { type = "CODE_DEPLOY" }` on the ECS service

When the pipeline reached the deploy stage on the AWS account used for this project (an **AWS Free Plan** account), the deployment failed with:

```
SubscriptionRequiredException
```

The account was not allowed to use that service. Upgrading the account only to unlock CodeDeploy would have added cost and changed the lab environment for a feature that ECS can now provide itself.

### Forces

- The project must run on the existing Free Plan account.
- The deployment still has to be **Blue/Green**, with a test listener and a bake period.
- The lab should stay small and easy to destroy with `terraform destroy`.
- The design should remain **Infrastructure as Code**, with no manual console configuration.

---

## Decision

Use **ECS-native Blue/Green deployments**, configured directly on the `aws_ecs_service.orders` resource, and remove CodeDeploy from the architecture.

Key points of the implementation:

1. **Strategy lives in the ECS service.** The `orders` service uses the ECS Blue/Green deployment strategy with `bake_time_in_minutes = 5`.
2. **Two listeners drive the traffic switch.**
   - **`:8080` (test listener):** exposes the new (Green) task set so it can be validated before real traffic reaches it.
   - **`:80` (production listener):** receives the traffic shift once Green is healthy.
3. **A dedicated IAM role performs the swap.** `ecs-microservices-ecs-bg-infra-role` allows ECS to modify the ALB listeners and target groups. It is separate from the task execution role and the task role.
4. **The pipeline stays simple.** CodePipeline V2 uses the standard **Amazon ECS deploy action**. CodeBuild builds the `orders` image, tags it with the first 7 characters of the Git commit SHA plus `latest`, pushes it to ECR, and emits `imagedefinitions.json`.
5. **Only `orders` uses Blue/Green.** `auth` and `notifications` are not connected to the pipeline.

A simplified view of the relevant part of the service (check `infra/` for the real configuration):

```hcl
resource "aws_ecs_service" "orders" {
  # ...

  deployment_configuration {
    strategy             = "BLUE_GREEN"
    bake_time_in_minutes = 5
  }

  # load_balancer block with the alternate target group,
  # the production and test listener rules,
  # and the ecs-bg-infra role

  lifecycle {
    ignore_changes = [load_balancer]
  }
}
```

### Rollout flow

```
Commit ─► CodePipeline V2 ─► CodeBuild ─► ECR
                                  │
                          imagedefinitions.json
                                  ▼
                    ECS service (Blue/Green)
                                  │
   1. start Green task set        │
   2. register Green in alternate target group
   3. validate through :8080 (test listener)
   4. shift production traffic on :80
   5. bake for 5 minutes (Blue kept for rollback)
   6. stop Blue task set
```

---

## Consequences

### Positive

- **Works on the Free Plan.** No subscription is needed, so the original goal is met without upgrading the account.
- **Fewer moving parts.** There is no CodeDeploy application, no deployment group, and no `appspec` file to maintain.
- **Simpler IAM.** One infrastructure role scoped to the ALB changes, instead of a CodeDeploy service role plus extra pipeline permissions.
- **Deployment logic is in Terraform.** The strategy, bake time and listener wiring are versioned together with the service.
- **Built-in safety window.** The 5-minute bake time keeps Blue available, so a bad release can be rolled back quickly.
- **Verified end to end.** On commit `e65b4ca2`, all three pipeline stages (Source, Build, Deploy) succeeded and the complete Blue/Green cycle took **6 minutes 49 seconds**, including the 5-minute bake time.

### Negative and trade-offs

- **Fewer deployment options than CodeDeploy.** CodeDeploy offers canary and linear traffic shifting and more mature hook support. This project uses a straightforward all-at-once shift after validation, which is enough for the lab.
- **`load_balancer` is in `ignore_changes`.** Terraform will not detect or apply changes to that block on the existing service. Changing the load balancer wiring requires replacing the service:
  ```bash
  terraform apply -replace="aws_ecs_service.orders"
  ```
  This was used to move from the CodeDeploy-based service to the ECS-native one with a clean replacement.
- **Newer feature.** ECS-native Blue/Green requires a recent AWS provider version and is newer than the CodeDeploy path, so there is less community material to rely on.
- **Applies per service.** Each service that needs Blue/Green must be configured individually.

### Risks and mitigations

| Risk | Mitigation |
|---|---|
| Replacing the service causes a short outage | Done once during the migration, before any production use. |
| Misconfigured listener or target group wiring | Validate through the `:8080` test listener before the traffic shift. |
| A faulty release reaches production | Keep the 5-minute bake time and use the retained Blue task set for rollback. |

---

## Alternatives considered

| Option | Why it was not chosen |
|---|---|
| **AWS CodeDeploy for ECS** (original design) | Failed with `SubscriptionRequiredException` on the Free Plan account. |
| **Upgrade the account to keep CodeDeploy** | Adds cost and changes the lab environment for a capability ECS now provides. |
| **ECS rolling update** | No separate Green environment and no test listener, so a release cannot be validated before it receives real traffic. |
| **Manual Blue/Green with two services and weighted ALB rules** | Works, but needs custom scripting and gives up the built-in bake time and rollback behavior. |

---

## Evidence

| Evidence | File |
|---|---|
| Pipeline succeeded: Source → Build → Deploy | `docs/screenshots/codepipeline-v2-succeeded.png` |
| Zero-downtime moment: 2 tasks running, Green healthy | `docs/screenshots/ecs-bluegreen-in-progress.png` |
| Cycle completed: 6m 49s including 5m bake time | `docs/screenshots/ecs-bluegreen-deploy-success.png` |

---

## Related

- Main documentation: [`README.md`](../../README.md)
- Architecture diagram: [`docs/architecture.drawio`](../architecture.drawio)
