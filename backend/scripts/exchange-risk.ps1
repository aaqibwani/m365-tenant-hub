param(
  [Parameter(Mandatory)][string]$Tenant,
  [Parameter(Mandatory)][string]$AppId
)
# App-only Exchange Online session. The service principal needs Exchange.ManageAsApp and the
# Global Reader or Exchange Administrator role in the tenant being read.
$ErrorActionPreference = 'Stop'
Import-Module ExchangeOnlineManagement

# Optional sections must not take the core results down with them; the names that failed are reported.
$skipped = @()
function Try-Run([string]$Name, [scriptblock]$Block, $Default) {
  try { & $Block } catch { Write-Warning "$Name failed: $($_.Exception.Message)"; $script:skipped += $Name; $Default }
}

$pfxPassword = ConvertTo-SecureString $env:EXO_PFX_PASSWORD -AsPlainText -Force
Connect-ExchangeOnline -AppId $AppId -Organization $Tenant -CertificateFilePath $env:EXO_PFX_PATH -CertificatePassword $pfxPassword -ShowBanner:$false
try {
  $domains = @((Get-AcceptedDomain).DomainName | ForEach-Object { "$_" })
  $forwarding = @(Get-Mailbox -ResultSize Unlimited -Filter "ForwardingSmtpAddress -ne `$null" |
    Select-Object UserPrincipalName, @{ n = 'ForwardingSmtpAddress'; e = { "$($_.ForwardingSmtpAddress)" } })
  $rules = @(Get-TransportRule |
    Where-Object { $_.SetSCL -eq -1 -or $_.RedirectMessageTo -or $_.BlindCopyTo -or $_.CopyTo } |
    Select-Object Name, SetSCL, WhenChanged)

  $shared = @(Try-Run 'shared' {
    Get-Mailbox -RecipientTypeDetails SharedMailbox -ResultSize Unlimited |
      Where-Object { -not $_.AccountDisabled } | ForEach-Object { "$($_.UserPrincipalName)" }
  } @())
  $dkim = @(Try-Run 'dkim' {
    Get-DkimSigningConfig | Select-Object @{ n = 'Domain'; e = { "$($_.Domain)" } }, Enabled
  } @())
  $connectors = @(Try-Run 'connectors' {
    Get-InboundConnector |
      Where-Object { $_.Enabled -and -not $_.RestrictDomainsToIPAddresses -and -not $_.RestrictDomainsToCertificate -and -not $_.TlsSenderCertificateName } |
      Select-Object Name, ConnectorType
  } @())
  $trace = Try-Run 'trace' {
    $end = (Get-Date).ToUniversalTime()
    $start = $end.AddHours(-24)
    [pscustomobject]@{
      failed  = @(Get-MessageTraceV2 -StartDate $start -EndDate $end -Status Failed -ResultSize 5000).Count
      pending = @(Get-MessageTraceV2 -StartDate $start -EndDate $end -Status Pending -ResultSize 5000).Count
    }
  } $null

  [pscustomobject]@{
    acceptedDomains = $domains; forwarding = $forwarding; rules = $rules
    shared = $shared; dkim = $dkim; connectors = $connectors; trace = $trace; skipped = $skipped
  } | ConvertTo-Json -Depth 4 -Compress
}
finally {
  Disconnect-ExchangeOnline -Confirm:$false
}
