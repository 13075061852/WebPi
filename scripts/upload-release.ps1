$ErrorActionPreference = 'Stop'
# Check native exit codes explicitly, including when pwsh enables this preference.
$PSNativeCommandUseErrorActionPreference = $false
$maxAttempts = 3

function Read-GitHubJson([string[]] $Arguments) {
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    $raw = & gh @Arguments
    if ($LASTEXITCODE -eq 0) { return (($raw -join [Environment]::NewLine) | ConvertFrom-Json) }
    if ($attempt -lt $maxAttempts) { Start-Sleep -Seconds $attempt }
  }
  throw 'Cannot inspect GitHub release metadata; retained local and uploaded assets can be reused'
}

function Assert-Draft($Release) {
  if ($Release.tag_name -ne $tag -or $Release.draft -ne $true) {
    throw 'This tag is already published or the destination changed; published assets must never be overwritten'
  }
}

function Read-Draft {
  $release = Read-GitHubJson -Arguments @('api', "repos/$repository/releases/$releaseId")
  Assert-Draft $release
  if ($release.id -ne $releaseId) { throw 'Release identity changed unexpectedly' }
  return $release
}

function Find-Asset($Release, [string] $Name) {
  $matches = @($Release.assets | Where-Object { $_.name -ceq $Name })
  if ($matches.Count -gt 1) { throw "Duplicate remote assets: $Name" }
  if ($matches.Count -eq 1) { return $matches[0] }
  return $null
}

function Test-VerifiedAsset($Remote, $Local) {
  return ($null -ne $Remote -and $Remote.state -ceq 'uploaded' -and
    $Remote.size -eq $Local.size -and $Remote.digest -ieq "sha256:$($Local.sha256)")
}

function Get-RemoteTagCommit {
  $ref = Read-GitHubJson -Arguments @('api', "repos/$repository/git/ref/tags/$tag")
  if ($ref.ref -cne "refs/tags/$tag") { throw 'Unexpected remote tag reference' }
  $object = $ref.object
  # Lightweight tags point straight at the commit. Peel annotated tags too.
  for ($depth = 0; $depth -lt 8; $depth++) {
    if ($object.sha -cnotmatch '^[0-9a-f]{40}$') { break }
    if ($object.type -ceq 'commit') { return $object.sha }
    if ($object.type -cne 'tag') { break }
    $annotation = Read-GitHubJson -Arguments @('api', "repos/$repository/git/tags/$($object.sha)")
    if ($annotation.sha -cne $object.sha) { throw 'Unexpected annotated tag identity' }
    $object = $annotation.object
  }
  throw 'Remote tag does not resolve to a commit'
}

function Assert-CloudUpload {
  # Only release.yml's manual upload job receives windows-verified-installer
  # without release-local.json. Confirm the invocation against GitHub, not
  # just an environment flag. Build already compares shipped inputs to the tag.
  if ($env:GITHUB_ACTIONS -cne 'true' -or $env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or
      $env:GITHUB_JOB -cne 'upload' -or $env:GITHUB_WORKFLOW_REF -cnotlike "$repository/.github/workflows/release.yml@refs/*" -or
      $env:GITHUB_RUN_ID -notmatch '^[1-9][0-9]*$' -or $env:GITHUB_RUN_ATTEMPT -notmatch '^[1-9][0-9]*$' -or
      $env:GITHUB_SHA -cnotmatch '^[0-9a-f]{40}$' -or -not $env:GITHUB_EVENT_PATH) {
    throw 'Missing release-local.json; run release:local before uploading'
  }
  $event = Get-Content -LiteralPath $env:GITHUB_EVENT_PATH -Encoding UTF8 -Raw | ConvertFrom-Json
  if ($event.inputs.tag -cne $tag -or $event.repository.full_name -cne $repository) { throw 'Unexpected release dispatch' }
  $run = Read-GitHubJson -Arguments @('api', "repos/$repository/actions/runs/$env:GITHUB_RUN_ID")
  if ($run.repository.full_name -cne $repository -or $run.path -cne '.github/workflows/release.yml' -or
      $run.event -cne 'workflow_dispatch' -or $run.head_sha -cne $env:GITHUB_SHA -or
      [string]$run.id -cne $env:GITHUB_RUN_ID -or [string]$run.run_attempt -cne $env:GITHUB_RUN_ATTEMPT -or
      $run.status -cne 'in_progress') { throw 'Cannot verify the current release workflow run' }
}

function Get-PreparedCommit {
  $path = 'test/results/release-local.json'
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    Assert-CloudUpload
    return
  }
  $prepared = Get-Content -LiteralPath $path -Encoding UTF8 -Raw | ConvertFrom-Json
  if ($prepared.passed -isnot [bool] -or -not $prepared.passed -or
      $prepared.commit -cnotmatch '^[0-9a-f]{40}$' -or $prepared.version -cne $report.version -or
      $prepared.ci.headSha -cne $prepared.commit -or $prepared.ci.status -cne 'completed' -or
      $prepared.ci.conclusion -cne 'success') { throw 'Missing or failed release-local preparation or CI for this commit' }
  $verified = $prepared.artifacts
  if ($verified.version -cne $report.version -or @($verified.assets).Count -ne 3 -or
      @(Compare-Object -ReferenceObject $names -DifferenceObject @($verified.assets) -CaseSensitive).Count -ne 0) {
    throw 'Prepared release-local artifact list differs from release-artifacts.json'
  }
  foreach ($key in @('executable', 'blockmap', 'latest')) {
    if ($verified.$key.file -cne $report.$key.file -or $verified.$key.sha256 -ine $report.$key.sha256) {
      throw "Prepared release-local artifact mismatch: $key"
    }
  }
  return $prepared.commit
}

$tag = $env:RELEASE_TAG
$repository = $env:GITHUB_REPOSITORY
if ($repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw 'GITHUB_REPOSITORY must be owner/repository' }
$report = Get-Content -LiteralPath 'test/results/release-artifacts.json' -Encoding UTF8 -Raw | ConvertFrom-Json
if ($tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+$' -or $tag -cne "v$($report.version)") { throw 'Verified source version differs from the release tag' }
$items = @($report.executable, $report.blockmap, $report.latest)
$names = @($items | ForEach-Object { $_.file })
$installer = "Pi-Halo-Setup-$($report.version).exe"
if ($names[0] -cne $installer -or $names[1] -cne "$installer.blockmap" -or $names[2] -cne 'latest.yml' -or
    @($report.assets).Count -ne 3 -or @($names | Select-Object -Unique).Count -ne 3 -or
    @(Compare-Object -ReferenceObject $names -DifferenceObject @($report.assets) -CaseSensitive).Count -ne 0) {
  throw 'Expected exactly the verified EXE, blockmap, and latest.yml'
}
$localAssets = foreach ($item in $items) {
  if (-not $item.file -or $item.file -match '[/\\:]' -or $item.file -in @('.', '..')) { throw 'Unsafe asset path' }
  if ($item.sha256 -notmatch '^[a-fA-F0-9]{64}$') { throw "Invalid artifact digest: $($item.file)" }
  $file = Join-Path 'dist' $item.file
  $local = Get-Item -LiteralPath $file
  if ($local.PSIsContainer -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ine $item.sha256) {
    throw "Artifact hash mismatch: $file"
  }
  [PSCustomObject]@{ name = $item.file; file = $file; sha256 = $item.sha256; size = $local.Length }
}

if ($env:HALO_EXPECTED_SIGNER_SUBJECT) {
  & (Join-Path $PSScriptRoot 'verify-windows-signatures.ps1') -Paths @($localAssets[0].file) -ExpectedSubject $env:HALO_EXPECTED_SIGNER_SUBJECT
}
$preparedCommit = Get-PreparedCommit
if ($preparedCommit -and (Get-RemoteTagCommit) -cne $preparedCommit) {
  throw 'Remote tag commit differs from release-local.json; do not move the tag'
}

# Read every release page so an existing published tag is never mistaken for a new draft.
$pages = Read-GitHubJson -Arguments @('api', '--paginate', '--slurp', "repos/$repository/releases?per_page=100")
$matching = @($pages | ForEach-Object { $_ } | Where-Object { $_.tag_name -eq $tag })
if ($matching.Count -gt 1) { throw 'Duplicate releases exist for this tag; resolve them before uploading' }
if ($matching.Count -eq 1) { Assert-Draft $matching[0] }
else {
  & gh release create $tag --repo $repository --draft --verify-tag --title "Pi Halo $($report.version)" --notes 'Verified Windows installer; final publication pending.'
  # An interrupted response may still have created the draft. Re-read before any retry.
  $pages = Read-GitHubJson -Arguments @('api', '--paginate', '--slurp', "repos/$repository/releases?per_page=100")
  $matching = @($pages | ForEach-Object { $_ } | Where-Object { $_.tag_name -eq $tag })
  if ($matching.Count -ne 1) { throw 'Cannot identify the draft release after creation; retry with retained artifacts' }
  Assert-Draft $matching[0]
}
$releaseId = $matching[0].id
if (-not $releaseId) { throw 'Missing draft release identity' }
$snapshot = Read-Draft
$uploadedCount = 0
$skippedCount = 0
foreach ($local in $localAssets) {
  $remote = Find-Asset $snapshot $local.name
  if (Test-VerifiedAsset $remote $local) {
    Write-Output "Reusing verified remote asset: $($local.name)"
    $skippedCount++
    continue
  }
  $verified = $false
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    # Recheck immediately before each mutation, including failed-upload retries.
    $snapshot = Read-Draft
    $remote = Find-Asset $snapshot $local.name
    if (Test-VerifiedAsset $remote $local) { $verified = $true; break }
    $arguments = @('release', 'upload', $tag, $local.file, '--repo', $repository)
    if ($null -ne $remote) { $arguments += '--clobber' }
    Write-Output "Uploading $($local.name) (attempt $attempt/$maxAttempts)"
    & gh @arguments
    $uploadExit = $LASTEXITCODE
    # Never blindly resend: the server may have accepted the file before the connection failed.
    $snapshot = Read-Draft
    $remote = Find-Asset $snapshot $local.name
    if ($null -ne $remote -and $remote.state -ceq 'uploaded' -and $remote.size -eq $local.size -and -not $remote.digest) {
      # Wait for metadata only; do not retransmit a large EXE merely because its digest is delayed.
      for ($poll = 1; $poll -le $maxAttempts -and -not $remote.digest; $poll++) {
        Start-Sleep -Seconds $poll
        $snapshot = Read-Draft
        $remote = Find-Asset $snapshot $local.name
      }
      if ($null -ne $remote -and -not $remote.digest) { throw "GitHub has not supplied a digest for $($local.name); retry verification later with retained artifacts" }
    }
    if (Test-VerifiedAsset $remote $local) { $verified = $true; $uploadedCount++; break }
    if ($attempt -lt $maxAttempts) {
      Write-Warning "Asset not verified after upload (exit $uploadExit): $($local.name); retrying only this asset"
      Start-Sleep -Seconds $attempt
    }
  }
  if (-not $verified) { throw "Release asset failed digest/size/state verification after $maxAttempts attempts: $($local.name)" }
}

$snapshot = Read-Draft
foreach ($local in $localAssets) {
  if (-not (Test-VerifiedAsset (Find-Asset $snapshot $local.name) $local)) {
    throw "Final remote asset verification failed: $($local.name)"
  }
}
if ($preparedCommit -and (Get-RemoteTagCommit) -cne $preparedCommit) {
  throw 'Remote tag commit changed during upload; do not publish this draft'
}
Write-Output "Verified all three assets in draft $tag (uploaded: $uploadedCount; reused: $skippedCount)"
