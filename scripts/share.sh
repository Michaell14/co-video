#!/bin/sh
# Tandem: share video projects from this computer, on a Mac or on Linux.
#
#   curl -fsSL @TANDEM_SITE@/share.sh | sh
#   curl -fsSL @TANDEM_SITE@/share.sh | sh -s -- --help
#
# What it does: finds Node.js, or asks and gets it from nodejs.org. Fetches Tandem, which is one
# file. Runs that. Everything goes into ~/.tandem, and nothing is installed anywhere else.
#
# Written for any sh there is (dash, busybox, the old bash of macOS), so without the comforts of
# bash. The build of the site puts its own address in place of the word between at signs.
#
#   TANDEM_HOME        another folder than ~/.tandem, which has to be new or empty
#   TANDEM_SITE        where Tandem itself comes from
#   TANDEM_NODE_DIST   where Node.js comes from

# The braces are for a download that was cut off: sh reads up to the last one before it runs any
# of this, and does not run half of it.
{

# Somebody may have switched these on for every shell there is, or with `sh -eu`. With the first one
# this would end without a word where it looks for a program that is not there.
set +efu

say() {
  printf '%s\n' "$@"
}

fail() {
  say "$@" >&2
  exit 1
}

have() {
  command -v "$1" >/dev/null 2>&1
}

# download <address> <file> [bar]: the words of curl and wget help few people, so there are none.
# With `bar` curl shows how far it is, for what takes longer, and then does say why it failed.
# An address with https never leads to one without it, where anybody on the way could change things.
#
# It runs beside this shell, which waits for it. A shell that is busy with a program looks at a signal
# only once that has ended, and `clean` has to be able to end it.
download() {
  if [ "$loader" = curl ]; then
    case $1 in https://*) schemes='=https' ;; *) schemes='=http,https' ;; esac
    if [ "${3-}" = bar ] && [ -t 2 ]; then bar=-#; else bar=-s; fi
    # Given up when nothing arrives for half a minute, however long the whole of it takes.
    curl -fL "$bar" --proto "$schemes" --proto-redir "$schemes" \
      --connect-timeout 20 --speed-limit 1 --speed-time 30 -o "$2" "$1" </dev/null &
    no_room=23
  else
    # The one of GNU keeps a list of sites in the home folder, where nothing else is to change. The one
    # of busybox does not, and does not know the word for it either.
    case $(wget --help 2>&1 </dev/null) in *hsts*) list=--no-hsts ;; *) list=-q ;; esac
    # By itself it tries twenty times, which can take ten minutes. And when the window is closed it goes
    # on without one, until `clean` ends it. Had it no place for what it has to say, it would make one
    # then, in whatever folder it was started from.
    wget -q "$list" -S -o "$2.log" -t 1 -T 30 -O "$2" "$1" </dev/null >/dev/null 2>&1 &
    no_room=3
  fi
  wait "$!"
  code=$?
  ended=$!
  # The code that says that the file could not be written. Its folder was made a moment ago.
  if [ "$code" = "$no_room" ]; then
    fail 'What was downloaded could not be written to the disk. Is it full? Make some room, and start' \
      'this again.'
  fi
  # wget cannot be told where not to go. But it has written down where it was sent.
  if [ "$loader" = wget ]; then
    case $1 in
      https://*) if grep -qi '^ *location: *http:' "$2.log" 2>/dev/null; then return 1; fi ;;
    esac
  fi
  return "$code"
}

# Leaves nothing half-made behind. A window that closes tells us so more than once, and people press
# Ctrl+C more than once, neither of which may keep this from its work. Whatever comes before its first
# line has been run starts it over, and it does no harm to do it twice.
#
# The shell itself has the number of the last download from the moment it is there. Noted down by a
# line of ours it could still be missing when a signal comes in between.
clean() {
  trap '' INT TERM HUP
  if [ "$!" != "$ended" ]; then
    kill "$!"
    wait "$!"
  fi 2>/dev/null
  ended=$!
  if [ -n "$part" ]; then rm -rf "$part"; fi
  part=
}

# The SHA-256 of a file, with whichever program this system has for it.
sha256() {
  if have sha256sum; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif have shasum; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    openssl dgst -sha256 -r "$1" | cut -d ' ' -f 1
  fi
}

# Whether what is in $home was put there by Tandem. TANDEM_HOME can name any folder there is, and in this
# one files take the place of others, nobody else may look, and people hear that they can delete it.
is_ours() {
  if [ -f "$home/app/share.mjs" ] || [ -f "$home/tunnel.log" ]; then return; fi
  # Or it is empty, or a start that did not get far has left something. The Finder leaves the last one.
  for thing in "$home"/* "$home"/.[!.]* "$home"/app/* "$home"/node/*; do
    case ${thing#"$home"/} in
      app | node | node/bin | node/LICENSE | part.* | .DS_Store) ;;
      *) if [ -e "$thing" ] || [ -L "$thing" ]; then return 1; fi ;;
    esac
  done
}

# Whether there is a Node.js at this path that is new enough and runs here.
is_node() {
  "$1" -e 'process.exit(process.versions.node.split(".")[0] >= 20 ? 0 : 1)' </dev/null >/dev/null 2>&1
}

# Sets `target` to what nodejs.org calls this kind of computer, or says why there is nothing.
find_target() {
  own='Install Node.js 20 or newer yourself (https://nodejs.org), then start this again.'
  system=$(uname -s)
  machine=$(uname -m)
  case $system in
    Darwin) system=darwin ;;
    Linux) system=linux ;;
    MINGW* | MSYS* | CYGWIN*)
      fail 'This is the line for Mac and Linux. On Windows, open PowerShell and enter this one:' \
        "  irm $site/share.ps1 | iex"
      ;;
    *) fail "This script has no Node.js for this kind of system ($system)." "$own" ;;
  esac
  case $machine in
    x86_64 | amd64) machine=x64 ;;
    arm64 | aarch64) machine=arm64 ;;
    *) fail "This script has no Node.js for this kind of computer ($machine)." "$own" ;;
  esac
  if [ "$system" = darwin ]; then
    # A terminal made for Intel, on a Mac that is not: it is told that this is an Intel Mac.
    if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then machine=arm64; fi
  else
    if [ "$(getconf LONG_BIT 2>/dev/null)" = 32 ]; then
      fail 'This script has no Node.js for a 32-bit system.' "$own"
    fi
    # Alpine and its like. The programs from nodejs.org do not run on them.
    case $(ldd --version 2>&1 </dev/null) in
      *musl*) fail 'The Node.js from nodejs.org does not run on this system (musl).' \
        'Install the one of your system, version 20 or newer, then start this again. On Alpine Linux:' \
        '  apk add nodejs' ;;
    esac
  fi
  target=$system-$machine
}

# Whether the arguments leave the web address to cloudflared, and there is none yet.
needs_cloudflared() {
  before=
  for word in "$@"; do
    case $word in
      --url | --url=* | --help | -h | --version | -v) return 1 ;;
      --tunnel=cloudflare) ;;
      --tunnel=*) return 1 ;;
    esac
    if [ "$before" = --tunnel ] && [ "$word" != cloudflare ]; then return 1; fi
    before=$word
  done
  ! have cloudflared && [ ! -x "$home/bin/cloudflared" ]
}

# Asks for everything that will have to be downloaded, in one question. Returns once it is a yes.
ask() {
  where="Everything goes into $home, your projects as well."
  for word in "$@"; do
    case $word in
      --yes | -y) return ;;
      --data | --data=*) where="Everything but your projects goes into $home." ;;
    esac
  done
  if [ "$terminal" = no ]; then
    say 'Tandem needs Node.js, and there is nobody here to ask whether it may be downloaded.' \
      "To allow it: $TANDEM_AGAIN --yes" >&2
    if [ $# -gt 0 ]; then say 'The options you have given go behind that.' >&2; fi
    exit 1
  fi
  {
    if [ "$both" = yes ]; then
      say '' \
        'Tandem needs two programs, once. Both are free and need no account:' \
        '- Node.js, which runs it, from nodejs.org. About 50 MB.' \
        '- cloudflared, from Cloudflare. It gives this computer a web address that your friends can' \
        '  open. About 40 MB.' \
        'While you share, what you and your friends send each other passes through Cloudflare, under' \
        'its terms: https://www.cloudflare.com/website-terms/'
      question='Download them?'
    else
      say '' \
        'Tandem needs one more program, once: Node.js, which runs it. It is free, needs no account' \
        'and comes from nodejs.org. About 50 MB.'
      question='Download it?'
    fi
    say '' "$where" \
      'Nothing else on your computer changes. To remove it later, delete that folder.'
    printf '%s Press Enter for yes, or type n for no: ' "$question"
  } >/dev/tty
  # Not from the input of this script. That is the script itself.
  read -r answer </dev/tty || answer=n
  case $answer in
    '' | [Yy] | [Yy][Ee][Ss]) ;;
    *) fail '' 'Nothing was downloaded. You can install Node.js yourself (https://nodejs.org), and then' \
      'start this again.' ;;
  esac
}

# Puts a Node.js for `target` at $home/node.
get_node() {
  from=${TANDEM_NODE_DIST:-https://nodejs.org/dist}
  from=${from%/}/latest-v24.x
  again='Try again in a moment. Or install Node.js yourself: https://nodejs.org'
  say 'Downloading Node.js...'
  download "$from/SHASUMS256.txt" "$part/sums" || fail 'Node.js could not be downloaded.' "$again"
  # The list has the name of the newest version as well as what each file must hash to.
  # It becomes the name of a file here, so it has to look like one of theirs from end to end.
  found=$(awk -v target="$target" '
    $2 ~ ("^node-v[0-9.]+-" target "[.]tar[.]gz$") { print $1, $2; exit }
  ' "$part/sums")
  published=${found%% *}
  archive=${found#* }
  [ -n "$found" ] || fail 'Node.js could not be downloaded.' "$again"
  download "$from/$archive" "$part/$archive" bar || fail 'Node.js could not be downloaded.' "$again"
  arrived=$(sha256 "$part/$archive")
  [ -n "$arrived" ] || fail 'Nothing here can check the file that arrived, so nothing of it was kept.' "$own"
  if [ "$arrived" != "$published" ]; then
    fail 'The file that arrived is not the one nodejs.org has published, so nothing of it was kept.' \
      'Try again in a moment. If it happens again, something on the way changes your downloads.'
  fi
  # Of all that is in there only the program itself, which is most of it, and its licence.
  # `o`: root would otherwise give them to the user who has the number of their owner at nodejs.org,
  # and in many a container there is none, so that it would fail.
  folder=${archive%.tar.gz}
  tar -xzof "$part/$archive" -C "$part" "$folder/bin/node" "$folder/LICENSE" </dev/null ||
    fail "Node.js could not be unpacked into $home. Is the disk full?"
  is_node "$part/$folder/bin/node" ||
    fail 'The Node.js from nodejs.org does not run on this computer. The system may be too old for it.' \
      'Install Node.js 20 or newer in another way, then start this again.'
  # Each file in one step, in the place of what may be there. Another start of this may be doing the
  # same at the same time, or be about to run what is there.
  mkdir -p "$home/node/bin" &&
    mv -f "$part/$folder/LICENSE" "$home/node/LICENSE" &&
    mv -f "$part/$folder/bin/node" "$home/node/bin/node" ||
    fail "Node.js could not be put into $home."
}

# Puts the newest Tandem at $home/app/share.mjs, if it can be had.
get_tandem() {
  # The last line tells a whole file from half of one, and from the page of a hotel's Wi-Fi. When there
  # is something else than text in it bash has a remark about that, which nobody needs.
  if download "$site/share.mjs" "$part/share.mjs" &&
    { [ "$(tail -n 1 "$part/share.mjs")" = '// tandem-share-end' ]; } 2>/dev/null; then
    mkdir -p "$home/app" && mv -f "$part/share.mjs" "$home/app/share.mjs" && return
  fi
  if [ -f "$home/app/share.mjs" ]; then
    say 'The newest Tandem could not be fetched. This starts the one from last time.'
  else
    fail "Tandem could not be fetched from $site" \
      'Is this computer on the internet? Try again in a moment.'
  fi
}

main() {
  if [ "${1-}" = -- ]; then shift; fi
  site=${TANDEM_SITE:-@TANDEM_SITE@}
  site=${site%/}
  case $site in
    @*) fail 'This copy of the script does not know its site. Get it from there, or set TANDEM_SITE.' ;;
  esac
  if [ -z "${TANDEM_HOME:-${HOME-}}" ]; then fail 'HOME is not set, so there is nowhere to put anything.'; fi
  home=${TANDEM_HOME:-$HOME/.tandem}
  case $home in /*) ;; *) home=$PWD/$home ;; esac
  case $home in
    *\\*) fail "Tandem cannot be started from a folder with a \\ in its name, such as $home." \
      'Set TANDEM_HOME to another one.' ;;
  esac
  if [ -n "${TANDEM_HOME-}" ] && ! is_ours; then
    fail "There are other things in $home already, and Tandem needs a folder of its own." \
      'Set TANDEM_HOME to one that is empty, or that does not exist yet.'
  fi
  # Ubuntu offers a curl that comes as a snap first. That one may not write into a folder whose name
  # begins with a dot, and what it says then is what it says about a full disk.
  case $(command -v curl) in
    '' | */snap/*) loader=wget ;;
    *) loader=curl ;;
  esac
  if [ "$loader" = wget ] && ! have wget; then
    if have curl; then
      fail 'The curl of this computer came as a snap, and may not write where Tandem is kept. Install' \
        'another one (sudo apt install curl), then start this again.'
    fi
    fail 'This needs curl or wget. Install one of them, then start this again.'
  fi
  # How the command names itself where it tells somebody to start it with an option.
  if [ "$loader" = curl ]; then fetch='curl -fsSL'; else fetch='wget -qO-'; fi
  TANDEM_AGAIN="$fetch $site/share.sh | sh -s --"
  export TANDEM_AGAIN
  # There is a terminal when it can be opened, whatever this script reads from and writes to.
  if (: </dev/tty >/dev/tty) 2>/dev/null; then terminal=yes; else terminal=no; fi

  node=$(command -v node 2>/dev/null)
  if [ -z "$node" ] || ! is_node "$node"; then node=$home/node/bin/node; fi
  get=no
  both=no
  if ! is_node "$node"; then
    get=yes
    find_target
    if needs_cloudflared "$@"; then both=yes; fi
    ask "$@"
  fi

  # Before there is anything to clean up, so that there is no moment in which it would be left.
  part=
  ended=$!
  # `exit` alone would do for a signal, but not for one that comes while the shell is on its way out:
  # it then leaves at once.
  trap clean EXIT
  trap 'clean; exit 130' INT
  trap 'clean; exit 143' TERM
  trap 'clean; exit 129' HUP
  # Only for what is made here. The browser that Tandem opens would pass it on to all it saves.
  mask=$(umask)
  umask 077
  { mkdir -p "$home" && chmod 700 "$home" && part=$(mktemp -d "$home/part.XXXXXX"); } 2>/dev/null ||
    fail "Nothing can be written into $home."
  # A power cut leaves nobody to clear up. What is of today may belong to another window. With `+0` the
  # find of macOS would take that as well: it counts a day that has only begun.
  find "$home"/part.?????? -prune -type d -mtime +1 -exec rm -rf {} + 2>/dev/null

  if [ "$get" = yes ]; then get_node; fi
  # A yes to both programs is not asked for a second time.
  if [ "$both" = yes ]; then set -- --yes "$@"; fi
  get_tandem

  rm -rf "$part"
  umask "$mask"
  trap - EXIT INT TERM HUP
  # In place of this shell, so that Ctrl+C and a closed window reach it directly. Its input is the
  # terminal: ours is the script that was piped in, or nothing.
  if [ "$terminal" = yes ]; then
    exec "$node" "$home/app/share.mjs" "$@" </dev/tty
  else
    exec "$node" "$home/app/share.mjs" "$@" </dev/null
  fi
}

main "$@"
exit

}
