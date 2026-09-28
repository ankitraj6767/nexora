output "primary_vault_name" {
  description = "The in-region vault. scripts/dr/restore-drill.sh can restore from its recovery points."
  value       = aws_backup_vault.primary.name
}

output "primary_vault_arn" {
  description = "The in-region vault ARN."
  value       = aws_backup_vault.primary.arn
}

output "dr_vault_arn" {
  description = "The cross-region copy vault, in the DR region."
  value       = aws_backup_vault.dr.arn
}

output "dr_region" {
  description = "Where the copies live."
  value       = data.aws_region.dr.name
}

output "plan_id" {
  description = "The daily backup plan."
  value       = aws_backup_plan.main.id
}

output "backup_role_arn" {
  description = "The role AWS Backup runs as — and the role a restore job must be started with."
  value       = aws_iam_role.backup.arn
}

output "vault_lock_mode" {
  description = "none, governance or compliance."
  value = !var.vault_lock.enabled ? "none" : (
    var.vault_lock.changeable_for_days == null ? "governance" : "compliance"
  )
}

output "rds_pitr_replication_arn" {
  description = "The DR-region replicated automated backups, when enabled."
  value       = try(aws_db_instance_automated_backups_replication.dr[0].id, null)
}

output "dr_vault_name" {
  description = "The cross-region copy vault's name (the vault dimension of copy-job metrics)."
  value       = aws_backup_vault.dr.name
}
