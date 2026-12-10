param(
    [Parameter(Mandatory)]
    [ValidateSet('setup', 'up', 'down', 'logs', 'doctor', 'backup', 'restore')]
    [string]$Operation,
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$')]
    [string]$BackupName
)

$ErrorActionPreference = 'Stop'

function Invoke-Compose {
    docker compose @args
    if ($LASTEXITCODE -ne 0) {
        throw "Docker Compose exited with code $LASTEXITCODE."
    }
}

function Start-Book {
    Invoke-Compose stop worker
    Invoke-Compose up -d --build --wait --wait-timeout 600 gateway web authentik authentik-worker worker renderer
}

Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    switch ($Operation) {
        'setup' {
            Invoke-Compose run --rm --no-deps configure
            Start-Book
            Invoke-Compose run --rm --no-deps ops npm run ops -- enroll-owner
        }
        'up' { Start-Book }
        'down' { Invoke-Compose down }
        'logs' { Invoke-Compose logs -f }
        'doctor' { Invoke-Compose run --rm --no-deps ops }
        'backup' {
            $env:SEVEN_BACKUP_NAME = if ($BackupName) { $BackupName } else { (Get-Date -Format 'yyyyMMdd-HHmmss') }
            $writers = @(Invoke-Compose ps --services --status running web worker renderer authentik authentik-worker)
            Invoke-Compose up -d --wait db auth-db
            try {
                if ($writers.Count) { Invoke-Compose stop @writers }
                Invoke-Compose run --rm --no-deps backup-files backup
                if (Test-Path -LiteralPath ".local/backups/$env:SEVEN_BACKUP_NAME/objects.required") {
                    Invoke-Compose run --rm --no-deps --user 0:0 ops npm run ops -- backup-objects
                }
            } finally {
                if ($writers.Count) { Invoke-Compose start @writers }
            }
        }
        'restore' {
            if (!$BackupName) { throw 'Provide the backup name to restore into a fresh installation.' }
            $config = Join-Path (Get-Location) ".local/backups/$BackupName/settings.env"
            if (!(Test-Path -LiteralPath $config -PathType Leaf)) { throw 'The backup configuration is missing.' }
            if (!(Test-Path -LiteralPath '.env')) { Copy-Item -LiteralPath $config -Destination '.env' }
            if ((Get-FileHash -LiteralPath '.env').Hash -ne (Get-FileHash -LiteralPath $config).Hash) {
                throw 'Restore needs the configuration from the backup. Use a fresh checkout or retain your current configuration separately.'
            }
            $writers = @(Invoke-Compose ps --services --status running web worker renderer authentik authentik-worker)
            if ($writers.Count) { throw 'Restore requires the application and authentik services to be stopped.' }
            $env:SEVEN_BACKUP_NAME = $BackupName
            Invoke-Compose up -d --wait db auth-db
            if (Test-Path -LiteralPath ".local/backups/$BackupName/objects.required") {
                Invoke-Compose run --rm --no-deps backup-files verify-restore
                if (@(Invoke-Compose config --services) -contains 'object-init') {
                    Invoke-Compose up -d objects
                    Invoke-Compose run --rm --no-deps object-init
                }
                Invoke-Compose run --rm --no-deps --user 0:0 ops npm run ops -- restore-objects
            }
            Invoke-Compose run --rm --no-deps backup-files restore
            Start-Book
        }
    }
} finally {
    Pop-Location
}
