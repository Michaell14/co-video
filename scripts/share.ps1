# Tandem: share video projects from this computer, on Windows.
#
#   irm @TANDEM_SITE@/share.ps1 | iex
#   & ([scriptblock]::Create((irm @TANDEM_SITE@/share.ps1))) --help
#
# What it does: finds Node.js, or asks and gets it from nodejs.org. Fetches Tandem, which is one
# file. Runs that. Everything goes into .tandem in your user folder, and nothing is installed
# anywhere else.
#
# Works with Windows PowerShell 5.1, which every Windows has, and with PowerShell 7. The build of
# the site puts its own address in place of the word between at signs.
#
#   TANDEM_HOME        another folder than .tandem in the user folder, which has to be new or empty
#   TANDEM_SITE        where Tandem itself comes from
#   TANDEM_NODE_DIST   where Node.js comes from
#
# To whoever changes this:
# - It is run as text, inside the window of the person. `exit` would close that window. Whatever
#   ends this early is a `return`, and what is set here is set in a scope of its own.
# - A default Windows runs no script files, and that includes those PowerShell itself brings along,
#   such as Expand-Archive and Get-FileHash of 5.1. What they do is done by way of .NET instead.
# - 5.1 has no `?:`, no `??` and no `&&`. It turns what a program writes to its error output into an
#   error of its own as soon as that is redirected, so it is not redirected.
# - Nothing but plain ASCII, as 5.1 guesses the encoding.

# The braces are for a download that was cut off: without the last one PowerShell runs none of this.
& {
  param([string[]]$Given)

  Set-StrictMode -Off
  $ErrorActionPreference = 'Stop'
  # 7.4 can make an error of its own of a program that ends with another code than 0.
  $PSNativeCommandUseErrorActionPreference = $false
  # The bar of 5.1 makes a download many times slower.
  $ProgressPreference = 'SilentlyContinue'

  # Whether there is a Node.js at this path that is new enough and runs here.
  function Test-Node([string]$Path) {
    try {
      $version = [string](& $Path --version)
      if ($version -match '^v(\d+)\.') { return ([int]$Matches[1] -ge 20) }
    } catch { }
    return $false
  }

  function Get-Sha256([string]$Path) {
    $hash = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($Path)
    try {
      return [System.BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
    } finally {
      $stream.Dispose()
      $hash.Dispose()
    }
  }

  # Whether this is all of Tandem. The last line tells a whole file from half of one, and from the
  # page of a hotel's Wi-Fi.
  function Test-Whole([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $lines = [System.IO.File]::ReadAllLines($Path)
    return ($lines.Length -gt 0 -and $lines[$lines.Length - 1] -ceq '// tandem-share-end')
  }

  # Whether what is in this folder was put there by Tandem. TANDEM_HOME can name any folder there is, and
  # in this one a whole folder called node is replaced, and people hear that they can delete it.
  function Test-Ours([string]$Path) {
    foreach ($file in 'app\share.mjs', 'tunnel.log') {
      if (Test-Path -LiteralPath (Join-Path $Path $file) -PathType Leaf) { return $true }
    }
    # Or it is empty, or a start that did not get far has left something.
    $names = @(Get-ChildItem -LiteralPath $Path -Force -ErrorAction SilentlyContinue |
        ForEach-Object { $_.Name })
    foreach ($inner in 'app', 'node') {
      $names += @(Get-ChildItem -LiteralPath (Join-Path $Path $inner) -Force -ErrorAction SilentlyContinue |
          ForEach-Object { $inner + '\' + $_.Name })
    }
    foreach ($name in $names) {
      if ($name -notmatch '^(app|node|node\\(node\.exe|LICENSE)|part\..+|desktop\.ini)$') { return $false }
    }
    return $true
  }

  # Whether the arguments leave the web address to cloudflared, and there is none yet.
  function Test-NeedsCloudflared([string[]]$Words, [string]$Folder) {
    $before = ''
    foreach ($word in $Words) {
      if ($word -match '^(--url(=.*)?|--help|-h|--version|-v)$') { return $false }
      if ($word -like '--tunnel=*' -and $word -ne '--tunnel=cloudflare') { return $false }
      if ($before -eq '--tunnel' -and $word -ne 'cloudflare') { return $false }
      $before = $word
    }
    if (Get-Command 'cloudflared.exe' -CommandType Application -ErrorAction SilentlyContinue) { return $false }
    return -not (Test-Path -LiteralPath (Join-Path $Folder 'bin\cloudflared.exe') -PathType Leaf)
  }

  if ($PSVersionTable.PSVersion.Major -ge 6 -and -not $IsWindows) {
    Write-Host 'This is the line for Windows. On a Mac or on Linux, enter this one in a'
    Write-Host 'terminal:'
    Write-Host '  curl -fsSL @TANDEM_SITE@/share.sh | sh'
    return
  }

  $words = @($Given | Where-Object { $_ })
  if ($words.Count -gt 0 -and $words[0] -eq '--') { $words = @($words | Select-Object -Skip 1) }

  $site = '@TANDEM_SITE@'
  if ($env:TANDEM_SITE) { $site = $env:TANDEM_SITE }
  $site = $site.TrimEnd('/')
  if ($site.StartsWith('@')) {
    Write-Host 'This copy of the script does not know its site. Get it from there, or set'
    Write-Host 'TANDEM_SITE.'
    return
  }

  # Not called $home. PowerShell has one of its own, and it cannot be set.
  $folder = Join-Path $env:USERPROFILE '.tandem'
  if ($env:TANDEM_HOME) {
    $folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:TANDEM_HOME)
    if (-not (Test-Ours $folder)) {
      Write-Host "There are other things in $folder already,"
      Write-Host 'and Tandem needs a folder of its own.'
      Write-Host 'Set TANDEM_HOME to one that is empty, or that does not exist yet.'
      return
    }
  }

  # What was set before in this window is set again at the end.
  $againBefore = $env:TANDEM_AGAIN
  $part = $null
  try {
    # How the command names itself where it tells somebody to start it with an option.
    $env:TANDEM_AGAIN = "& ([scriptblock]::Create((irm $site/share.ps1)))"

    # 5.1 may still offer only versions of TLS that no site takes any more.
    if ($PSVersionTable.PSVersion.Major -lt 6) {
      $manager = [System.Net.ServicePointManager]
      $manager::SecurityProtocol = $manager::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12
    }

    $ours = Join-Path $folder 'node\node.exe'
    $node = $null
    $candidates = @(Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue |
        ForEach-Object { $_.Path })
    foreach ($candidate in ($candidates + $ours)) {
      if (-not [System.IO.Path]::IsPathRooted($candidate)) { continue }
      if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
      if (Test-Node $candidate) {
        $node = $candidate
        break
      }
    }

    $target = $null
    $both = $false
    if (-not $node) {
      # A 32-bit PowerShell on a 64-bit Windows has the real processor in the second one.
      $machine = $env:PROCESSOR_ARCHITECTURE
      if ($env:PROCESSOR_ARCHITEW6432) { $machine = $env:PROCESSOR_ARCHITEW6432 }
      if ($machine -eq 'AMD64') { $target = 'win-x64' }
      if ($machine -eq 'ARM64') { $target = 'win-arm64' }
      if (-not $target) {
        Write-Host "There is no ready-made Node.js for this kind of computer ($machine)."
        Write-Host 'Tandem needs a 64-bit Windows.'
        return
      }

      $both = Test-NeedsCloudflared $words $folder
      if (-not (($words -ceq '--yes') -or ($words -ceq '-y'))) {
        Write-Host ''
        if ($both) {
          Write-Host 'Tandem needs two programs, once. Both are free and need no account:'
          Write-Host '- Node.js, which runs it, from nodejs.org. About 50 MB.'
          Write-Host '- cloudflared, from Cloudflare. It gives this computer a web address that your'
          Write-Host '  friends can open. About 40 MB.'
          Write-Host 'While you share, what you and your friends send each other passes through'
          Write-Host 'Cloudflare, under its terms: https://www.cloudflare.com/website-terms/'
          $question = 'Download them?'
        } else {
          Write-Host 'Tandem needs one more program, once: Node.js, which runs it.'
          Write-Host 'It comes from nodejs.org, is free and needs no account. About 50 MB.'
          $question = 'Download it?'
        }
        Write-Host ''
        if ($words -match '^--data(=|$)') {
          Write-Host "Everything but your projects goes into $folder."
        } else {
          Write-Host "Everything goes into $folder, your projects as well."
        }
        Write-Host 'Nothing else on your computer changes. To remove it later, delete that folder.'
        $answer = $null
        try {
          if (-not [System.Console]::IsInputRedirected) {
            $answer = Read-Host "$question Press Enter for yes, or type n for no"
          }
        } catch { }
        if ($null -eq $answer) {
          Write-Host 'There is nobody here to ask. To allow it:'
          Write-Host "  $env:TANDEM_AGAIN --yes"
          if ($words.Count -gt 0) { Write-Host 'The options you have given go behind that.' }
          return
        }
        if ($answer.Trim() -notmatch '^(y|yes)?$') {
          Write-Host 'Nothing was downloaded. You can install Node.js yourself (https://nodejs.org),'
          Write-Host 'and then start this again.'
          return
        }
      }
    }

    # Closing the window ends this at once, with no chance to clean up. What a start before this one had
    # half made then goes now, but nothing of today: another window may be busy with that.
    Get-ChildItem -LiteralPath $folder -Filter 'part.*' -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) } |
      Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

    $part = Join-Path $folder ('part.' + [System.Guid]::NewGuid().ToString('N'))
    [System.IO.Directory]::CreateDirectory($part) | Out-Null

    if (-not $node) {
      $dist = 'https://nodejs.org/dist'
      if ($env:TANDEM_NODE_DIST) { $dist = $env:TANDEM_NODE_DIST.TrimEnd('/') }
      $dist = "$dist/latest-v24.x"
      Write-Host 'Downloading Node.js. This takes a while...'
      # The list has the name of the newest version as well as what each file must hash to.
      $published = $null
      $archive = $null
      $zipFile = Join-Path $part 'node.zip'
      try {
        $sums = Join-Path $part 'sums'
        Invoke-WebRequest -UseBasicParsing -Uri "$dist/SHASUMS256.txt" -OutFile $sums
        $wanted = '^([0-9a-f]{64})\s+(node-v[0-9.]+-' + $target + '\.zip)$'
        foreach ($line in [System.IO.File]::ReadAllLines($sums)) {
          if ($line -match $wanted) {
            $published = $Matches[1]
            $archive = $Matches[2]
            break
          }
        }
        if (-not $archive) { throw 'the list of files does not name it' }
        Invoke-WebRequest -UseBasicParsing -Uri "$dist/$archive" -OutFile $zipFile
      } catch {
        Write-Host "Node.js could not be downloaded: $($_.Exception.Message)"
        Write-Host 'Try again in a moment. Or install Node.js yourself: https://nodejs.org'
        return
      }
      if ((Get-Sha256 $zipFile) -ne $published) {
        Write-Host 'The file that arrived is not the one nodejs.org has published, so nothing of it'
        Write-Host 'was kept. Try again in a moment. If it happens again, something on the way'
        Write-Host 'changes your downloads.'
        return
      }
      # Another window may have been quicker. Its Node.js is running by then, and Windows lets nobody
      # remove a program that runs.
      if (-not (Test-Node $ours)) {
        # Of the thousands of files in there only the program itself, and its licence. Right to their
        # place: a virus scanner may keep hold of a program that is new, and it cannot be moved then.
        # Should this be cut off, the next start finds that it does not run, and gets it again.
        $place = Join-Path $folder 'node'
        if (Test-Path -LiteralPath $place) { Remove-Item -LiteralPath $place -Recurse -Force }
        [System.IO.Directory]::CreateDirectory($place) | Out-Null
        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [System.IO.Compression.ZipFile]::OpenRead($zipFile)
        try {
          foreach ($entry in $zip.Entries) {
            if ($entry.FullName -match '^[^/\\]+[/\\](node\.exe|LICENSE)$') {
              $to = Join-Path $place $Matches[1]
              [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $to, $true)
            }
          }
        } finally {
          $zip.Dispose()
        }
      }
      if (-not (Test-Node $ours)) {
        Write-Host 'The Node.js from nodejs.org does not run on this computer. The system may be'
        Write-Host 'too old for it.'
        Write-Host 'Install Node.js 20 or newer yourself (https://nodejs.org), then try again.'
        return
      }
      $node = $ours
      # A yes to both programs is not asked for a second time.
      if ($both) { $words = @('--yes') + $words }
    }

    $app = Join-Path $folder 'app\share.mjs'
    $fresh = Join-Path $part 'share.mjs'
    $whole = $false
    $why = $null
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$site/share.mjs" -OutFile $fresh -TimeoutSec 60
      $whole = Test-Whole $fresh
    } catch {
      $why = $_.Exception.Message
    }
    if ($whole) {
      [System.IO.Directory]::CreateDirectory((Join-Path $folder 'app')) | Out-Null
      [System.IO.File]::Copy($fresh, $app, $true)
    } elseif (Test-Whole $app) {
      # Only when it is whole as well: the copying above may have been cut off.
      Write-Host 'The newest Tandem could not be fetched. This starts the one from last time.'
    } else {
      Write-Host "Tandem could not be fetched from $site"
      # It may be the disk that is full, and not the connection.
      if ($why) { Write-Host $why }
      Write-Host 'Is this computer on the internet? Try again in a moment.'
      return
    }
    # What cannot be removed now, as a virus scanner is still reading it, does no harm there.
    Remove-Item -LiteralPath $part -Recurse -Force -ErrorAction SilentlyContinue
    $part = $null

    # Its output is not taken by anything here, so that it has the window to itself: PowerShell
    # then leaves Ctrl+C to it as well, and waits until everything is saved.
    & $node $app @words
  } catch {
    Write-Host "Something went wrong: $($_.Exception.Message)"
  } finally {
    $env:TANDEM_AGAIN = $againBefore
    if ($part) { Remove-Item -LiteralPath $part -Recurse -Force -ErrorAction SilentlyContinue }
  }
} $args
