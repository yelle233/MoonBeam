#!/bin/bash
set -e

ACTION="$1"
APP_BIN='/opt/${sanitizedProductName}/${executable}'
PROFILE_NAME='${executable}'
PROFILE_PATH="/etc/apparmor.d/$PROFILE_NAME"
LOCAL_PROFILE_PATH="/etc/apparmor.d/local/$PROFILE_NAME"

# Clean up alternatives, symlinks, and AppArmor profile on remove/purge (not on upgrade)
if [ "$ACTION" = "remove" ] || [ "$ACTION" = "purge" ]; then
    if type update-alternatives >/dev/null 2>&1; then
        update-alternatives --remove '${executable}' "$APP_BIN" || true
    fi
    if [ -L '/usr/bin/${executable}' ]; then
        rm -f '/usr/bin/${executable}' || true
    fi

    if [ -f "$PROFILE_PATH" ]; then
        if command -v apparmor_parser >/dev/null 2>&1 && command -v apparmor_status >/dev/null 2>&1 && apparmor_status --enabled >/dev/null 2>&1; then
            apparmor_parser -R "$PROFILE_PATH" >/dev/null 2>&1 || true
        fi
        rm -f "$PROFILE_PATH"
    fi

    if [ "$ACTION" = "purge" ]; then
        rm -f "$LOCAL_PROFILE_PATH"
        rmdir --ignore-fail-on-non-empty /etc/apparmor.d/local 2>/dev/null || true
    fi

    if hash update-mime-database 2>/dev/null; then
        update-mime-database /usr/share/mime || true
    fi

    if hash update-desktop-database 2>/dev/null; then
        update-desktop-database /usr/share/applications || true
    fi
fi
