param([switch]$TelegramOnly)

$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot '.env'
if (Test-Path -LiteralPath $file) { throw '.env already exists. Keep its encryption key when updating settings.' }

function Read-Secret([string]$Prompt, [string]$Pattern) {
    $secure = Read-Host $Prompt -AsSecureString
    try {
        $value = [pscredential]::new('bot', $secure).GetNetworkCredential().Password
        if ($value -cnotmatch $Pattern) { throw 'Unexpected key format. Run the script again.' }
        return $value
    } finally { $secure.Dispose() }
}

$localDir = Join-Path $env:LOCALAPPDATA 'Codex\fatsecret-diary'
$keys = & (Join-Path $localDir 'read-credentials.ps1') -CredentialFile (Join-Path $localDir 'credentials.clixml') | ConvertFrom-Json
foreach ($key in $keys.FATSECRET_CONSUMER_KEY, $keys.FATSECRET_CONSUMER_SECRET) {
    if ($key -cnotmatch '^[A-Za-z0-9._~-]+$') { throw 'Unexpected FatSecret key format.' }
}

$telegram = Read-Secret 'BotFather token' '^\d+:[A-Za-z0-9_-]+$'
$openai = if ($TelegramOnly) { '' } else {
    Read-Secret 'OpenAI API key' '^sk-[A-Za-z0-9_-]+$'
}
$bytes = [byte[]]::new(32)
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$encryption = [Convert]::ToBase64String($bytes)

[IO.File]::WriteAllLines($file, [string[]]@(
    "TELEGRAM_BOT_TOKEN=$telegram"
    "OPENAI_API_KEY=$openai"
    'OPENAI_MODEL=gpt-4.1-mini'
    "FATSECRET_CONSUMER_KEY=$($keys.FATSECRET_CONSUMER_KEY)"
    "FATSECRET_CONSUMER_SECRET=$($keys.FATSECRET_CONSUMER_SECRET)"
    "FATSECRET_ENCRYPTION_KEY=$encryption"
    'TELEGRAM_USER_IDS='
    'BOT_TIMEZONE=Europe/Moscow'
), [Text.UTF8Encoding]::new($false))
Write-Host 'Saved .env locally. Keep this file private.'
