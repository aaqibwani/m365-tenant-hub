# Runs inside the existing Exchange session. Only selected settings leave the worker.
function Get-HubRedirectDomain($Target, [hashtable]$Cache) {
  $key = $null
  $address = "$Target"
  if ($Target.ExternalEmailAddress) { $address = "$($Target.ExternalEmailAddress)" }
  elseif ($Target.PrimarySmtpAddress) { $address = "$($Target.PrimarySmtpAddress)" }
  if ($address -notmatch '@') {
    if ([string]::IsNullOrWhiteSpace($address)) { return '?' }
    if ($Cache.ContainsKey($address)) { return $Cache[$address] }
    if ($Cache.Count -ge 100) { return '?' }
    $key = $address
    try {
      $recipient = @(Get-Recipient -Identity $key -ResultSize 2 -ErrorAction Stop)
      if ($recipient.Count -ne 1) { throw 'Ambiguous recipient' }
      $address = if ($recipient[0].ExternalEmailAddress) { "$($recipient[0].ExternalEmailAddress)" }
                 else { "$($recipient[0].PrimarySmtpAddress)" }
    } catch { $address = '' }
  }
  $domain = if ($address.Trim() -match '^[^@\s]+@([^@\s]+)$') { $Matches[1] } else { '?' }
  if ($key) { $Cache[$key] = $domain }
  return $domain
}

function Get-HubConfiguration([array]$Transport, [array]$Domains) {
  $cache = @{}
  $data = @{}
  if ($script:skipped -notcontains 'domains') {
    $data.accepteddomain = @($Domains | ForEach-Object { @{ Identity = $_ } })
  }
  if ($script:skipped -notcontains 'rules') {
    $data.transportrule = @(Try-Run 'transportrule' {
      foreach ($rule in $Transport) {
        $row = @{ Name = "$($rule.Name)"; Mode = "$($rule.Mode)" }
        if ("$($rule.State)" -in 'Enabled', 'Disabled') { $row.Enabled = "$($rule.State)" -eq 'Enabled' }
        if ($rule.PSObject.Properties['SetSCL']) { $row.SetSCL = $rule.SetSCL }
        if ($rule.PSObject.Properties['SenderDomainIs']) {
          $row.SenderDomainIs = @($rule.SenderDomainIs | Where-Object { $_ } | ForEach-Object { "$_" })
        }
        if ($rule.PSObject.Properties['RedirectMessageTo']) {
          $row.RedirectDomains = @(
            if ($row.Enabled -and $row.Mode -eq 'Enforce') {
              foreach ($target in $rule.RedirectMessageTo) { Get-HubRedirectDomain $target $cache }
            }
          )
        }
        $row
      }
    } @())
  }
  $data.hostedconnectionfilterpolicy = @(Try-Run 'hostedconnectionfilterpolicy' {
    Get-HostedConnectionFilterPolicy | Select-Object Name, EnableSafeList, @{
      n = 'IPAllowCount'; e = { if ($_.PSObject.Properties['IPAllowList']) { @($_.IPAllowList | Where-Object { $_ }).Count } }
    }
  } @())
  $data.hostedoutboundspamfilterpolicy = @(Try-Run 'hostedoutboundspamfilterpolicy' {
    Get-HostedOutboundSpamFilterPolicy | Select-Object Name, IsDefault, @{ n = 'AutoForwardingMode'; e = { "$($_.AutoForwardingMode)" } },
      RecipientLimitExternalPerHour, RecipientLimitInternalPerHour, RecipientLimitPerDay, NotifyOutboundSpam,
      @{ n = 'ActionWhenThresholdReached'; e = { "$($_.ActionWhenThresholdReached)" } },
      @{ n = 'NotificationCount'; e = {
        if ($_.PSObject.Properties['NotifyOutboundSpamRecipients']) {
          @($_.NotifyOutboundSpamRecipients | Where-Object { -not [string]::IsNullOrWhiteSpace("$_") }).Count
        }
      } }
  } @())
  $data.remotedomain = @(Try-Run 'remotedomain' {
    Get-RemoteDomain -ResultSize Unlimited | Select-Object Name, AutoForwardEnabled
  } @())
  $data.hostedcontentfilterpolicy = @(Try-Run 'hostedcontentfilterpolicy' {
    Get-HostedContentFilterPolicy | Select-Object Name, SpamZapEnabled, PhishZapEnabled,
      @{ n = 'AllowedSenderCount'; e = { if ($_.PSObject.Properties['AllowedSenders']) { @($_.AllowedSenders | Where-Object { $_ }).Count } } },
      @{ n = 'AllowedDomainCount'; e = { if ($_.PSObject.Properties['AllowedSenderDomains']) { @($_.AllowedSenderDomains | Where-Object { $_ }).Count } } },
      @{ n = 'HighConfidencePhishAction'; e = { "$($_.HighConfidencePhishAction)" } }
  } @())
  $data.organizationconfig = @(Try-Run 'organizationconfig' {
    Get-OrganizationConfig | Select-Object RejectDirectSend, AuditDisabled, MailTipsAllTipsEnabled, OAuth2ClientProfileEnabled
  } @())
  $data.transportconfig = @(Try-Run 'transportconfig' { Get-TransportConfig | Select-Object SmtpClientAuthenticationDisabled } @())
  $data.externalinoutlook = @(Try-Run 'externalinoutlook' { Get-ExternalInOutlook | Select-Object Enabled } @())
  $data.malwarefilterpolicy = @(Try-Run 'malwarefilterpolicy' {
    Get-MalwareFilterPolicy | Select-Object Name, EnableFileFilter, ZapEnabled
  } @())
  $data.antiphishpolicy = @(Try-Run 'antiphishpolicy' {
    Get-AntiPhishPolicy | Select-Object Name, EnableSpoofIntelligence, EnableMailboxIntelligence, EnableOrganizationDomainsProtection
  } @())
  $data.safelinkspolicy = @(Try-Run 'safelinkspolicy' {
    Get-SafeLinksPolicy | Select-Object Name, EnableSafeLinksForEmail, EnableSafeLinksForOffice, EnableSafeLinksForTeams, AllowClickThrough, TrackClicks
  } @())
  $data.safeattachmentpolicy = @(Try-Run 'safeattachmentpolicy' {
    Get-SafeAttachmentPolicy | Select-Object Name, Enable, @{ n = 'Action'; e = { "$($_.Action)" } }
  } @())
  $data.atppolicyforo365 = @(Try-Run 'atppolicyforo365' { Get-AtpPolicyForO365 | Select-Object EnableATPForSPOTeamsODB } @())
  return $data
}
