#!/bin/bash
set -e

APP_BIN='/opt/${sanitizedProductName}/${executable}'
SANDBOX_BIN='/opt/${sanitizedProductName}/chrome-sandbox'
PROFILE_NAME='${executable}'
PROFILE_PATH="/etc/apparmor.d/$PROFILE_NAME"

if type update-alternatives >/dev/null 2>&1; then
    # Remove previous manual symlink if it isn't managed by update-alternatives
    if [ -L '/usr/bin/${executable}' ] && [ -e '/usr/bin/${executable}' ] && [ "$(readlink '/usr/bin/${executable}')" != '/etc/alternatives/${executable}' ]; then
        rm -f '/usr/bin/${executable}'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' "$APP_BIN" 100 || ln -sf "$APP_BIN" '/usr/bin/${executable}'
else
    ln -sf "$APP_BIN" '/usr/bin/${executable}'
fi

# Install AppArmor profile on Ubuntu 24.04+ / 26.04+ so Chromium userns sandbox works without SUID fallback
APPARMOR_INSTALLED=0
if command -v apparmor_parser >/dev/null 2>&1; then
    TMP_PROFILE="$(mktemp)"
    for abi_ver in 5.0 4.0; do
        cat << EOF > "$TMP_PROFILE"
# This profile allows everything and only exists to give the
# application a name instead of having the label "unconfined"

abi <abi/$abi_ver>,
include <tunables/global>

profile $PROFILE_NAME $APP_BIN flags=(unconfined) {
  userns,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/$PROFILE_NAME>
}
EOF
        if apparmor_parser --skip-kernel-load -Q "$TMP_PROFILE" >/dev/null 2>&1; then
            mkdir -p /etc/apparmor.d
            cp "$TMP_PROFILE" "$PROFILE_PATH"
            chmod 0644 "$PROFILE_PATH"
            if command -v apparmor_status >/dev/null 2>&1 && apparmor_status --enabled >/dev/null 2>&1; then
                if apparmor_parser -r -T -W "$PROFILE_PATH"; then
                    APPARMOR_INSTALLED=1
                fi
            else
                APPARMOR_INSTALLED=1
            fi
            break
        fi
    done
    rm -f "$TMP_PROFILE"
fi

# Determine chrome-sandbox permissions without relying solely on root `unshare` (which passes under Ubuntu 24.04+ AppArmor)
USERNS_RESTRICTED=0
if [ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ] && [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" = "1" ]; then
    USERNS_RESTRICTED=1
fi
if [ -r /proc/sys/kernel/unprivileged_userns_clone ] && [ "$(cat /proc/sys/kernel/unprivileged_userns_clone)" = "0" ]; then
    USERNS_RESTRICTED=1
fi

if [ "$APPARMOR_INSTALLED" = "1" ]; then
    chmod 0755 "$SANDBOX_BIN" || true
elif [ "$USERNS_RESTRICTED" = "1" ]; then
    chmod 4755 "$SANDBOX_BIN" || true
elif ! { [ -L /proc/self/ns/user ] && unshare --user true >/dev/null 2>&1; }; then
    chmod 4755 "$SANDBOX_BIN" || true
else
    chmod 0755 "$SANDBOX_BIN" || true
fi

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi
