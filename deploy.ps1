# Production deploy - enforced order: backup -> preflight -> migrate -> API -> web.
# Run from repo root:  .\deploy.ps1
# Never deploy API code before migrations: new code selects new columns and will 500.
$ErrorActionPreference = "Stop"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"

Push-Location api
try {
  Write-Host "1/5 Backup remote D1..."
  npx wrangler d1 export society-db --remote --output "backup-$stamp.sql"
  if ($LASTEXITCODE -ne 0) { throw "Backup failed" }

  Write-Host "2/5 Migration preflight (duplicate UTR / matched-expense checks)..."
  node scripts/preflight-migrations.mjs --remote
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Preflight blockers found. Fix data (see output; --fix dedupes matched-expense links), then rerun."
    throw "Preflight failed"
  }

  Write-Host "3/5 Apply migrations (remote)..."
  npm run db:migrate:remote
  if ($LASTEXITCODE -ne 0) { throw "Migration failed - API NOT deployed, old code still running" }

  Write-Host "4/5 Deploy API..."
  npm run deploy
  if ($LASTEXITCODE -ne 0) { throw "API deploy failed - migrations already applied, fix and redeploy API immediately" }
}
finally { Pop-Location }

Push-Location web
try {
  Write-Host "5/5 Build + deploy web..."
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "Web build failed" }
  npx wrangler pages deploy dist --project-name=srtech-society --branch=main
  if ($LASTEXITCODE -ne 0) { throw "Web deploy failed" }
}
finally { Pop-Location }

Write-Host "Deploy complete. Backup: api/backup-$stamp.sql"
