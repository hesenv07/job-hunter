#!/bin/zsh
# Job Hunter: Gmail App Password setup. The password is typed into a macOS prompt, never echoed or stored in a file.
set -u
cd "$(dirname "$0")/.." || exit 1
export PATH=/opt/homebrew/opt/node@22/bin:$PATH

cat <<'TXT'
== Gmail qurulumu / Gmail setup ==

AZ: 1) Google hesabında 2 addımlı doğrulamanı (2-Step Verification) aktiv et:
       https://myaccount.google.com/security
    2) Sonra "App Password" yarat: https://myaccount.google.com/apppasswords
       (ad: Job Hunter). Google 16 simvollu şifrə göstərəcək (məs. abcd efgh ijkl mnop).
    3) Bu skript şifrəni macOS Keychain-ə yazır; sənə terminalda gizli sorğu çıxacaq (görünmür).

EN: 1) Turn on 2-Step Verification: https://myaccount.google.com/security
    2) Create an App Password at https://myaccount.google.com/apppasswords (name: Job Hunter).
       Google shows a 16-character password.
    3) This script stores it in the macOS Keychain; you will get a hidden prompt (nothing is echoed).

TXT
printf "Gmail ünvanı / Gmail address: "
read -r addr
if [[ ! "$addr" =~ '^[^@ ]+@[^@ ]+\.[^@ ]+$' ]]; then
  echo "FAIL: düzgün ünvan deyil / not a valid address"; exit 1
fi

# No -w value: macOS prompts for the password itself (it is never shown on screen or in shell history).
security add-generic-password -U -s job-hunter-gmail -a "$addr" -w || { echo "FAIL: Keychain"; exit 1; }

npx tsx src/mail/verify.ts --save-address "$addr" || exit 1
echo "Giriş yoxlanılır / Verifying SMTP + IMAP login ..."
npx tsx src/mail/verify.ts
