param(
    [Parameter(Mandatory)]
    [ValidateSet('setup', 'up', 'down', 'logs', 'doctor')]
    [string]$Operation
)

$ErrorActionPreference = 'Stop'

function Invoke-Compose {
    docker compose @args
    if ($LASTEXITCODE -ne 0) {
        throw "Docker Compose exited with code $LASTEXITCODE."
    }
}

function Start-Book {
    Invoke-Compose up -d --build --wait --wait-timeout 600 gateway web authentik authentik-worker worker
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
    }
} finally {
    Pop-Location
}
