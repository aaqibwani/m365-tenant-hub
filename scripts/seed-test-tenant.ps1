#Requires -Version 7.2
<#
.SYNOPSIS
  Fills a NON-PRODUCTION tenant with test data that M365 Tenant Hub can detect.

.DESCRIPTION
  Uses your own interactive admin sign-in, never the Hub's app, so the Hub stays read-only.
  Run Exchange first, then Graph, in separate commands: the two Microsoft modules can load
  conflicting sign-in libraries in one session.

  Everything created is named "HubSeed" and its ID is saved in
  %LOCALAPPDATA%\m365-hub-seed\<tenant>.json. -Cleanup removes only what is in that file.

.EXAMPLE
  pwsh scripts/seed-test-tenant.ps1 -TenantId <id> -Part Exchange
  pwsh scripts/seed-test-tenant.ps1 -TenantId <id> -Part Graph

.EXAMPLE
  # Send another round of mail only, for example once a day to build a baseline.
  pwsh scripts/seed-test-tenant.ps1 -TenantId <id> -Part Graph -Only Mail

.EXAMPLE
  pwsh scripts/seed-test-tenant.ps1 -TenantId <id> -Part Graph -Cleanup
  pwsh scripts/seed-test-tenant.ps1 -TenantId <id> -Part Exchange -Cleanup
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [guid] $TenantId,
  [Parameter(Mandatory)] [ValidateSet('Exchange', 'Graph')] [string] $Part,
  [ValidateSet('Users', 'Sites', 'Apps', 'Policies', 'Mailbox', 'Mail')]
  [string[]] $Only = @('Users', 'Sites', 'Apps', 'Policies', 'Mailbox', 'Mail'),
  [ValidateRange(1, 100)] [int] $SiteCount = 50,
  [ValidateRange(0, 500)] [int] $InboxMessages = 100,
  [ValidatePattern('^[^@\s]+@[^@\s]+\.[^@\s]+$')] [string] $ValidRecipient = 'aqibiqbalwani@gmail.com',
  [ValidatePattern('^[^@\s]+@[^@\s]+\.[^@\s]+$')] [string] $InvalidRecipient = 'aqibiqbalwani123@gmail.com',
  # Kept low on purpose: many bounces can get the tenant blocked from sending.
  [ValidateRange(0, 30)] [int] $ValidSends = 5,
  [ValidateRange(0, 30)] [int] $InvalidSends = 25,
  [switch] $Cleanup
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$tid = $TenantId.ToString()
$api = 'https://graph.microsoft.com/v1.0'
$script:failures = 0

# --- State file -------------------------------------------------------------------------------

$stateDir = Join-Path $env:LOCALAPPDATA 'm365-hub-seed'
$stateFile = Join-Path $stateDir "$tid.json"
$state = (Test-Path $stateFile) ? (Get-Content -Raw $stateFile | ConvertFrom-Json -AsHashtable) : @{}

function Ensure-Hashtable($Value) {
  if ($null -eq $Value) { return @{} }
  if ($Value -is [System.Collections.IDictionary]) { return $Value }
  $table = @{}
  foreach ($prop in $Value.PSObject.Properties) { $table[$prop.Name] = $prop.Value }
  return $table
}

function Format-GraphDateTime([DateTime] $When) {
  # Locale-independent ISO 8601; ToString('...Z') can emit 15.12.28 instead of 15:12:28 on some systems.
  $When.ToUniversalTime().ToString('o', [Globalization.CultureInfo]::InvariantCulture)
}

function Merge-ExchangeState {
  if (-not (Test-Path $stateFile)) { return }
  $disk = Get-Content -Raw $stateFile | ConvertFrom-Json -AsHashtable
  foreach ($k in 'mailboxes', 'transportRules', 'connectors', 'remoteDomains') {
    $section = Ensure-Hashtable $disk[$k]
    if ($section.Count -gt 0) { $state[$k] = $section }
  }
}

foreach ($k in 'users', 'guests', 'groups', 'files', 'apps', 'policies', 'rules', 'folders', 'done', 'mailboxes', 'transportRules', 'connectors', 'remoteDomains') {
  $state[$k] = Ensure-Hashtable $state[$k]
}
function Save-State {
  $null = New-Item -ItemType Directory -Force $stateDir
  $state | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 $stateFile
}

# --- Helpers ----------------------------------------------------------------------------------

function Step([string] $StepName, [scriptblock] $Action) {
  try { & $Action; Write-Host "  ok    $StepName" }
  catch {
    $script:failures++
    $detail = "$($_.ErrorDetails)"
    $message = $detail ? $detail : $_.Exception.Message
    if ($message -match '"message"\s*:\s*"([^"]+)"') { $message = $Matches[1] }
    Write-Host "  FAIL  $StepName - $message" -ForegroundColor Yellow
  }
}

function Graph([string] $Method, [string] $Path, $Body) {
  $request = @{ Method = $Method; Uri = "$api$Path" }
  if ($null -ne $Body) {
    $request.Body = $Body | ConvertTo-Json -Depth 12
    $request.ContentType = 'application/json; charset=utf-8'
  }
  Invoke-MgGraphRequest @request
}

# Creates an item once. The ID is saved straight away, so a rerun continues and cleanup can find it.
function New-Seed([string] $Kind, [string] $Key, [scriptblock] $Create) {
  if ($state[$Kind].ContainsKey($Key)) { return }
  Step "$Kind $Key" {
    $state[$Kind][$Key] = [string](& $Create)
    Save-State
  }
}

function Remove-Seed([string] $Kind, [scriptblock] $Delete) {
  foreach ($key in @($state[$Kind].Keys)) {
    Step "remove $Kind $key" {
      try { $null = & $Delete $state[$Kind][$key] }
      catch {
        if ("$($_.ErrorDetails) $($_.Exception.Message)" -notmatch 'NotFound|does not exist|couldn.t be found|404') { throw }
      }
      $state[$Kind].Remove($key)
      Save-State
    }
  }
}

function Confirm-Tenant([string] $Name, [string] $Account) {
  Write-Host "`nTenant:  $Name ($tid)`nAccount: $Account`nAction:  $($Cleanup ? 'REMOVE seeded data' : 'CREATE test data') ($Part)"
  if (-not $Cleanup -and $Part -eq 'Graph' -and $Only -contains 'Mail') {
    Write-Host "Mail:    $ValidSends to $ValidRecipient, $InvalidSends to $InvalidRecipient"
  }
  if ((Read-Host "Non-production only. Type the tenant name to continue") -cne $Name) { throw 'Cancelled. Nothing was changed.' }
}

function Send-Mail([string] $To, [string] $Subject, [byte[]] $Attachment) {
  $message = @{
    subject = "[HubSeed] $Subject"
    body = @{ contentType = 'Text'; content = 'Automated test message from a non-production tenant.' }
    toRecipients = @(@{ emailAddress = @{ address = $To } })
  }
  if ($Attachment) {
    $message.attachments = @(@{
        '@odata.type' = '#microsoft.graph.fileAttachment'; name = 'hubseed.bin'
        contentType = 'application/octet-stream'; contentBytes = [Convert]::ToBase64String($Attachment)
      })
  }
  $null = Graph POST '/me/sendMail' @{ message = $message; saveToSentItems = $false }
  Start-Sleep -Milliseconds 2200 # Exchange allows 30 messages a minute.
}

# --- Exchange ---------------------------------------------------------------------------------

function Invoke-ExchangePart {
  Import-Module ExchangeOnlineManagement
  Connect-ExchangeOnline -ShowBanner:$false
  try {
    $connection = Get-ConnectionInformation | Where-Object State -EQ 'Connected' | Select-Object -Last 1
    if ("$($connection.TenantID)" -ne $tid) { throw "Signed in to tenant $($connection.TenantID), not $tid." }
    Confirm-Tenant (Get-OrganizationConfig).DisplayName $connection.UserPrincipalName

    if ($Cleanup) {
      Remove-Seed transportRules { param($id) Remove-TransportRule -Identity $id -Confirm:$false }
      Remove-Seed connectors { param($id) Remove-InboundConnector -Identity $id -Confirm:$false }
      Remove-Seed remoteDomains { param($id) Remove-RemoteDomain -Identity $id -Confirm:$false }
      Remove-Seed mailboxes { param($id) Remove-Mailbox -Identity $id -Confirm:$false }
      return
    }

    Write-Host "`nShared mailboxes"
    foreach ($name in 'signin', 'quota', 'forwarding', 'autoreply') {
      New-Seed mailboxes $name {
        (New-Mailbox -Shared -Name "HubSeed $name" -Alias "hubseed-$name").ExternalDirectoryObjectId
      }
    }
    Start-Sleep -Seconds 20 # A new mailbox is not always available straight away.
    if ($state.mailboxes.ContainsKey('quota')) {
      Step 'low quota: warn 5 MB, stop sending 10 MB, stop receiving 50 MB' {
        Set-Mailbox -Identity $state.mailboxes['quota'] -UseDatabaseQuotaDefaults $false -IssueWarningQuota 5MB -ProhibitSendQuota 10MB -ProhibitSendReceiveQuota 50MB
      }
    }
    if ($state.mailboxes.ContainsKey('forwarding')) {
      Step 'mailbox forwarding to the valid address' {
        Set-Mailbox -Identity $state.mailboxes['forwarding'] -ForwardingSmtpAddress $ValidRecipient -DeliverToMailboxAndForward $true
      }
    }
    if ($state.mailboxes.ContainsKey('autoreply')) {
      Step 'automatic replies' {
        Set-MailboxAutoReplyConfiguration -Identity $state.mailboxes['autoreply'] -AutoReplyState Enabled -InternalMessage 'HubSeed test reply' -ExternalAudience None
      }
    }

    # .example is reserved, so no real sender can match these rules.
    Write-Host "`nMail flow"
    New-Seed transportRules 'spam-bypass' {
      (New-TransportRule -Name 'HubSeed spam bypass' -SenderDomainIs 'hubseed.example' -SetSCL -1).Guid
    }
    New-Seed transportRules 'disabled' {
      (New-TransportRule -Name 'HubSeed disabled rule' -SenderDomainIs 'hubseed.example' -PrependSubject '[Test] ' -Enabled $false).Guid
    }
    New-Seed remoteDomains 'forwarding' {
      $null = New-RemoteDomain -Name 'HubSeed remote domain' -DomainName 'hubseed.example'
      Set-RemoteDomain -Identity 'HubSeed remote domain' -AutoForwardEnabled $true
      'HubSeed remote domain'
    }
    # Warns because it has no restriction. It does not mark mail as internal, which would be unsafe.
    New-Seed connectors 'unrestricted' {
      (New-InboundConnector -Name 'HubSeed unrestricted partner' -ConnectorType Partner -SenderDomains '*' -RequireTls $false).Guid
    }
  }
  finally { Disconnect-ExchangeOnline -Confirm:$false }
}

# --- Graph ------------------------------------------------------------------------------------

function New-Password { [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(30)) + 'aA1!' }

function Add-Users {
  Write-Host "`nUsers"
  $domain = ((Graph GET '/domains').value | Where-Object { $_['isDefault'] }).id
  foreach ($key in 'owner1', 'owner2', 'former') {
    New-Seed users $key {
      (Graph POST '/users' @{
        accountEnabled = $true; displayName = "HubSeed $key"; mailNickname = "hubseed-$key"
        userPrincipalName = "hubseed-$key@$domain"
        passwordProfile = @{ password = New-Password; forceChangePasswordNextSignIn = $true }
      }).id
    }
  }
  # An existing guest is not ours, so it is used for nothing and never removed.
  $filter = [uri]::EscapeDataString("mail eq '$($ValidRecipient.Replace("'", "''"))'")
  if (-not $state.guests.Count -and (Graph GET "/users?`$filter=$filter&`$select=id").value.Count) {
    Write-Host "  skip  guest $ValidRecipient already exists, so the sites will have no guest"
  }
  else {
    New-Seed guests 'guest' {
      (Graph POST '/invitations' @{
        invitedUserEmailAddress = $ValidRecipient; inviteRedirectUrl = 'https://myapps.microsoft.com'; sendInvitationMessage = $false
      }).invitedUser.id
    }
  }
}

function Add-Sites([string] $Me) {
  Write-Host "`nSharePoint sites (Microsoft 365 groups)"
  foreach ($key in 'owner1', 'owner2', 'former') {
    if (-not $state.users.ContainsKey($key)) { throw "User $key is missing. Run with -Only Users first." }
  }
  $u = $state.users
  $profiles = @(
    @{ name = 'two owners'; owners = @($u.owner1, $u.owner2); visibility = 'Private'; guest = $false; files = 3 }
    @{ name = 'single owner'; owners = @($u.owner1); visibility = 'Private'; guest = $false; files = 1 }
    @{ name = 'disabled owner'; owners = @($u.former); visibility = 'Private'; guest = $false; files = 2 }
    @{ name = 'public with guest'; owners = @($u.owner1, $u.owner2); visibility = 'Public'; guest = $true; files = 5 }
    @{ name = 'disabled owner with guest'; owners = @($u.former); visibility = 'Public'; guest = $true; files = 0 }
  )
  foreach ($i in 1..$SiteCount) {
    $p = $profiles[($i - 1) % $profiles.Count]
    $key = '{0:d3}' -f $i
    New-Seed groups $key {
      # You are a member, not an owner, so files can be uploaded without changing the ownership test.
      $members = @($p.owners) + $Me
      if ($p.guest -and $state.guests.ContainsKey('guest')) { $members += $state.guests['guest'] }
      (Graph POST '/groups' @{
        displayName = "HubSeed $key $($p.name)"; description = "M365 Tenant Hub test data: $($p.name)"
        mailNickname = "hubseed-site-$key"; mailEnabled = $true; securityEnabled = $false
        groupTypes = @('Unified'); visibility = $p.visibility
        'owners@odata.bind' = @($p.owners | ForEach-Object { "$api/users/$_" })
        'members@odata.bind' = @($members | Select-Object -Unique | ForEach-Object { "$api/users/$_" })
      }).id
    }
  }
  # Disabled only now, because the account had to own the groups first.
  Step 'disable the former owner' { $null = Graph PATCH "/users/$($u.former)" @{ accountEnabled = $false } }

  Write-Host '  Waiting up to 10 minutes for the sites, then adding files'
  $deadline = (Get-Date).AddMinutes(10)
  do {
    $waiting = @($state.groups.Keys | Where-Object { -not $state.files.ContainsKey($_) } | Sort-Object)
    foreach ($key in $waiting) {
      $files = $profiles[([int]$key - 1) % $profiles.Count].files
      try {
        $null = Graph GET "/groups/$($state.groups[$key])/sites/root?`$select=id"
        for ($n = 1; $n -le $files; $n++) {
          $null = Invoke-MgGraphRequest -Method PUT -Uri "$api/groups/$($state.groups[$key])/drive/root:/hubseed-$n.txt:/content" -ContentType 'text/plain' -Body ("HubSeed test file $n`n" * 2000)
        }
        $state.files[$key] = "$files"
        Save-State
      }
      catch { Write-Verbose "Site $key is not ready: $($_.Exception.Message)" }
    }
    $left = $state.groups.Count - $state.files.Count
    if ($left) { Start-Sleep -Seconds 20 }
  } while ($left -and (Get-Date) -lt $deadline)
  if ($left) { $script:failures++ }
  Write-Host "  $($state.files.Count) of $($state.groups.Count) sites ready$($left ? '. Run -Only Sites again later for the rest.' : '')"
}

function Add-Apps {
  Write-Host "`nApp registrations (no permissions and no service principal, so they cannot sign in)"
  $now = (Get-Date).ToUniversalTime()
  # Secret values are discarded. "expires-soon" becomes an expired credential after one hour.
  $apps = [ordered]@{
    'expires-soon' = @{ end = $now.AddHours(1) }
    'expires-5d' = @{ end = $now.AddDays(5) }
    'expires-20d' = @{ end = $now.AddDays(20) }
    'healthy-180d' = @{ end = $now.AddDays(180) }
    'implicit-grant' = @{ implicit = $true }
    'no-credential' = @{}
  }
  foreach ($key in $apps.Keys) {
    $spec = $apps[$key]
    New-Seed apps $key {
      $body = @{ displayName = "HubSeed $key"; signInAudience = 'AzureADMyOrg' }
      if ($spec['implicit']) { $body.web = @{ implicitGrantSettings = @{ enableAccessTokenIssuance = $true } } }
      (Graph POST '/applications' $body).id
    }
    if ($spec['end'] -and $state.apps.ContainsKey($key) -and -not $state.done.ContainsKey("secret-$key")) {
      Step "secret for $key" {
        $null = Graph POST "/applications/$($state.apps[$key])/addPassword" @{
          passwordCredential = @{ displayName = 'HubSeed'; endDateTime = (Format-GraphDateTime $spec.end) }
        }
        $state.done["secret-$key"] = 'yes'
        Save-State
      }
    }
  }
}

function Add-Policies([string] $Me) {
  Write-Host "`nConditional Access (report-only or off, never enforced; needs Entra ID P1)"
  $policies = [ordered]@{
    'report-mfa-all' = @{ state = 'enabledForReportingButNotEnforced'; clients = @('all'); control = 'mfa' }
    'report-block-legacy' = @{ state = 'enabledForReportingButNotEnforced'; clients = @('exchangeActiveSync', 'other'); control = 'block' }
    'off-mfa-all' = @{ state = 'disabled'; clients = @('all'); control = 'mfa' }
  }
  foreach ($key in $policies.Keys) {
    $p = $policies[$key]
    New-Seed policies $key {
      (Graph POST '/identity/conditionalAccess/policies' @{
        displayName = "HubSeed $key"; state = $p.state
        conditions = @{
          users = @{ includeUsers = @('All'); excludeUsers = @($Me) }
          applications = @{ includeApplications = @('All') }
          clientAppTypes = $p.clients
        }
        grantControls = @{ operator = 'OR'; builtInControls = @($p.control) }
      }).id
    }
  }
}

function Add-MailboxData {
  Write-Host "`nYour mailbox, and the shared mailboxes"
  Merge-ExchangeState
  New-Seed folders 'folder' { (Graph POST '/me/mailFolders' @{ displayName = 'HubSeed' }).id }
  if ($state.folders.ContainsKey('folder')) {
    $start = [int]($state.done['messages'] ?? 0)
    Step "$InboxMessages messages in the HubSeed folder" {
      for ($n = $start + 1; $n -le $InboxMessages; $n++) {
        # Graph accepts normal message fields only; MAPI extended dates often reject locale-specific strings.
        $null = Graph POST "/me/mailFolders/$($state.folders['folder'])/messages" @{
          subject = "[HubSeed] Message $n"; isRead = ($n % 3 -ne 0); importance = @('low', 'normal', 'high')[$n % 3]
          body = @{ contentType = 'Text'; content = "Test message $n. " * 50 }
          from = @{ emailAddress = @{ name = "Sender $($n % 10)"; address = "sender$($n % 10)@hubseed.example" } }
        }
        $state.done['messages'] = "$n"
        if ($n % 10 -eq 0) { Save-State }
      }
      Save-State
    }
  }
  # Enabled, so the Hub flags it, but the random subject means that no mail is ever forwarded.
  New-Seed rules 'forward' {
    (Graph POST '/me/mailFolders/inbox/messageRules' @{
      displayName = 'HubSeed external forward'; sequence = 99; isEnabled = $true
      conditions = @{ subjectContains = @("hubseed-never-$([guid]::NewGuid())") }
      actions = @{ forwardTo = @(@{ emailAddress = @{ name = 'HubSeed'; address = $ValidRecipient } }) }
    }).id
  }

  $mailboxCount = (Ensure-Hashtable $state.mailboxes).Count
  if (-not $mailboxCount) { Write-Host '  skip  shared mailboxes: run -Part Exchange first (or missing entries in the state file)'; return }
  if ($state.mailboxes.ContainsKey('signin')) {
    Step 'enable sign-in on a shared mailbox (random password, not saved)' {
      $null = Graph PATCH "/users/$($state.mailboxes['signin'])" @{
        accountEnabled = $true; passwordProfile = @{ password = New-Password; forceChangePasswordNextSignIn = $true }
      }
    }
  }
  if ($state.mailboxes.ContainsKey('quota') -and -not $state.done.ContainsKey('quota')) {
    Step 'fill the low-quota mailbox past its send limit (5 x 2.5 MB)' {
      $address = (Graph GET "/users/$($state.mailboxes['quota'])?`$select=mail").mail
      $bytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(2.5MB)
      foreach ($n in 1..5) { Send-Mail $address "Quota filler $n" $bytes }
      $state.done['quota'] = 'yes'
      Save-State
    }
  }
}

function Send-ExternalMail {
  Write-Host "`nExternal mail (accepted for sending; the message trace shows the outcome)"
  $run = Get-Date -Format 'yyyyMMdd-HHmm'
  Step "$ValidSends to the valid address" { for ($n = 1; $n -le $ValidSends; $n++) { Send-Mail $ValidRecipient "Delivery test $run $n" } }
  Step "$InvalidSends to the invalid address" { for ($n = 1; $n -le $InvalidSends; $n++) { Send-Mail $InvalidRecipient "Failure test $run $n" } }
}

function Invoke-GraphPart {
  Import-Module Microsoft.Graph.Authentication
  Connect-MgGraph -TenantId $tid -NoWelcome -ContextScope Process -Scopes @(
    'User.ReadWrite.All', 'User.EnableDisableAccount.All', 'User.Invite.All', 'Group.ReadWrite.All', 'Sites.ReadWrite.All',
    'Application.ReadWrite.All', 'Policy.Read.All', 'Policy.ReadWrite.ConditionalAccess', 'Organization.Read.All', 'Domain.Read.All',
    'Mail.ReadWrite', 'Mail.Send', 'MailboxSettings.ReadWrite'
  )
  try {
    $context = Get-MgContext
    if ($context.TenantId -ne $tid) { throw "Signed in to tenant $($context.TenantId), not $tid." }
    Confirm-Tenant (Graph GET '/organization?$select=displayName').value[0].displayName $context.Account
    $me = (Graph GET '/me?$select=id').id

    if ($Cleanup) {
      Remove-Seed rules { param($id) Graph DELETE "/me/mailFolders/inbox/messageRules/$id" }
      Remove-Seed folders { param($id) Graph DELETE "/me/mailFolders/$id" }
      Remove-Seed policies { param($id) Graph DELETE "/identity/conditionalAccess/policies/$id" }
      Remove-Seed apps { param($id) Graph DELETE "/applications/$id" }
      Remove-Seed groups { param($id) Graph DELETE "/groups/$id" }
      Remove-Seed guests { param($id) Graph DELETE "/users/$id" }
      Remove-Seed users { param($id) Graph DELETE "/users/$id" }
      $state.files = @{}
      $state.done = @{}
      Save-State
      return
    }
    if ($Only -contains 'Users') { Add-Users }
    if ($Only -contains 'Sites') { Add-Sites $me }
    if ($Only -contains 'Apps') { Add-Apps }
    if ($Only -contains 'Policies') { Add-Policies $me }
    if ($Only -contains 'Mailbox') { Add-MailboxData }
    if ($Only -contains 'Mail') { Send-ExternalMail }
  }
  finally { $null = Disconnect-MgGraph -ErrorAction SilentlyContinue }
}

if ($Part -eq 'Exchange') { Invoke-ExchangePart } else { Invoke-GraphPart }
Write-Host "`n$($script:failures ? "$($script:failures) step(s) failed. Fix the cause and run the same command again; finished items are skipped." : 'Done.')"
exit ($script:failures ? 1 : 0)
