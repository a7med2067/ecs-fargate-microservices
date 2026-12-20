data "aws_secretsmanager_random_password" "auth_secret" {
  password_length     = 32
  exclude_punctuation = true
}

resource "aws_secretsmanager_secret" "auth_secret" {
  name                    = "${var.project_name}/auth-secret"
  description             = "Signing secret for auth microservice"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "auth_secret" {
  secret_id     = aws_secretsmanager_secret.auth_secret.id
  secret_string = data.aws_secretsmanager_random_password.auth_secret.random_password

  lifecycle {
    ignore_changes = [secret_string]
  }
}
