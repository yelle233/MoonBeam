# File associations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve #92 without claiming the user's default programs or requiring them to flip a switch after upgrading.

**Architecture:** Split the macOS declarations from opt-in desktop associations. Capture verified legacy ownership in NSIS before the old uninstaller runs, recheck and clean afterwards. The settings save path applies current-user changes before accepting the preference.

**Tech Stack:** electron-builder 26.18.1, NSIS, Windows PowerShell, XDG MIME Apps, TypeScript, React, Node test and Vite.

## Global Constraints

- Default off. No version comparison, global default changes, UserChoice writes, extension key deletion, ShellNew edits or new dependencies. Do not touch actual file associations during local tests.
- The switch controls the five candidate registrations, not the system default, file imports or the library. Preserve third-party choices and unsupported-platform behavior.

---

### Task 1: Deliver one opt-in registration lifecycle

- [x] Add `tests/fileAssociations.test.mjs` to `package.json`. Call `NsisTarget.prototype.computeFinalScript` with the actual Windows associations and assert `assert.doesNotMatch(script, /!insertmacro APP_ASSOCIATE /i)`; keep the five macOS declarations. Run `node --test tests/fileAssociations.test.mjs` to see the old failure.
- [x] In `electron-builder.yml` move `fileAssociations` under `mac`, drop global Linux MIME declarations and configure `nsis.include: build/file-associations.nsh`. Use `customInit`, `customInstall`, `customUnInstall` for capture, verified cleanup and uninstall, in that order. Verify scope, installed command, description, unchanged legacy value, backup success and repeated upgrades. Never use a generic class name as sole evidence.
- [x] In `src/main/fileAssociations.ts` expose `applyFileAssociations(enabled: boolean): Promise<FileAssociationUndo>` and isolate Windows registration and the Linux user-level MIME editor. Test with temporary files, explicit command inputs and an isolated fake or temporary registry. Assert `assert.equal(next.includes('other.desktop;'), true)` and ensure `[Default Applications]` never changes. Test enable, disable, repetition, errors and conflicts.
- [x] In `src/main/settings.ts`, `src/shared/types.ts`, `src/main/ipc.ts` and `src/renderer/src/components/SettingsModal.tsx`, round-trip `fileAssociationsEnabled` through `settings:save`. Use `raw.fileAssociationsEnabled === true`. Verify `aria-checked` starts false, cancel is harmless, saving persists only successful changes and unsupported platforms show guidance. Add the Android instructions in `src/mobile/components/MobileSettings.tsx`.
- [x] Run `node --test tests/fileAssociations.test.mjs` and `npm run typecheck`. Review the NSIS installation and removal hooks and run `npm test`, `npm run build`, `npm run build:mobile`, `git diff --check` before `git commit -m 'fix: make file associations opt-in and repair verified Windows overrides (#92)'`. Native Windows acceptance remains the VM run in the design.

## Status (not a final acceptance)

- Checked items are implemented with tests. Linux behavior was exercised here: the real writer with a fake HOME and XDG tree, observed through gio mime (no candidate, then registered and recommended, then absent; default unchanged).
- Compile-only here: build/file-associations.nsh compiles with makensis 3.09 in both installer and uninstaller builds under -WX, including the customHeader legacy-conflict gate. Runtime NSIS behavior is not executed.
- If the old uninstaller may delete a conflicting class, stop the upgrade before it runs. A matching MoonBeam command and description or multiple legacy `OpenWithProgids` entries can trigger this precaution. The named entries alone never authorize cleanup.
- Native Windows tests did not run in this environment: the PowerShell apply/undo journal, the Windows lifecycle test, and the stale-class repair test. Both are skipped on Linux. They need a Windows machine.
- Requires a Windows VM: UserChoice and OpenWith behavior against a real registry, and a real installer upgrade with capture, repair, retarget, and the collision gate.
- Final Linux checks: typecheck, full suite with NSIS compilation (279 passed, 2 Windows-only skips), desktop and mobile builds.
