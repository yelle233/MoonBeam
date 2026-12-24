; MoonBeam file associations (#92).
; The app registers its own opt-in associations. The installer only repairs the
; legacy generic defaults it can verify it owns, re-targets MoonBeam.<ext>
; entries that exactly point at a previous install path, and removes only exact
; MoonBeam.<ext> entries on a real uninstall. It never writes UserChoice.
; If a provably old MoonBeam install would delete a file type that another app now owns,
; the upgrade stops before the old uninstaller runs, because that uninstaller deletes whole classes.

!define MB_FA_HIVE_HKCU 0x80000001
!define MB_FA_HIVE_HKLM 0x80000002
!define MB_FA_ERROR_FILE_NOT_FOUND 2

!ifndef BUILD_UNINSTALLER
  Var MB_FA_Backup
  Var MB_FA_OldHkcuLocation
  Var MB_FA_OldHklmLocation
  Var MB_FA_LegacyHKCU
  Var MB_FA_LegacyHKLM
  Var MB_FA_ConflictHKCU
  Var MB_FA_ConflictHKLM
!endif

; $OUTVAR = 1 only when the class key is absent (RegOpenKeyExW returns ERROR_FILE_NOT_FOUND).
; $8 and $9 are preserved, so the caller's registers are not disturbed.
!macro MB_FA_CLASS_MISSING HIVE CLASS OUTVAR
  Push $8
  Push $9
  StrCpy ${OUTVAR} "0"
  System::Call 'advapi32::RegOpenKeyExW(p ${HIVE}, w "Software\Classes\${CLASS}", i 0, i 0x20119, *p .r8)i.r9'
  ${If} $9 == ${MB_FA_ERROR_FILE_NOT_FOUND}
    StrCpy ${OUTVAR} "1"
  ${EndIf}
  ${If} $9 == 0
    System::Call 'advapi32::RegCloseKey(p $8)'
  ${EndIf}
  Pop $9
  Pop $8
!macroend

; A single generic OpenWith name can be unrelated. Require at least two
; different formats unless we verified MoonBeam's actual open command.
!macro MB_FA_NOTE_LEGACY ROOT WEIGHT
  !if "${ROOT}" == "HKCU"
    IntOp $MB_FA_LegacyHKCU $MB_FA_LegacyHKCU + ${WEIGHT}
  !else
    IntOp $MB_FA_LegacyHKLM $MB_FA_LegacyHKLM + ${WEIGHT}
  !endif
!macroend

!macro MB_FA_NOTE_CONFLICT ROOT CLASS
  !if "${ROOT}" == "HKCU"
    StrCpy $MB_FA_ConflictHKCU "${CLASS}"
  !else
    StrCpy $MB_FA_ConflictHKLM "${CLASS}"
  !endif
!macroend

; Read-only evidence collected before the old uninstaller runs. Nothing is changed here.
; Legacy: an old class or a group of the old installer's named OpenWith entries.
; Conflict: a class in that scope that is neither the verified legacy class nor absent.
!macro MB_FA_CAPTURE ROOT EXT CLASS
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  ReadRegStr $R0 ${ROOT} "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ReadRegStr $R1 ${ROOT} "Software\Classes\${CLASS}" ""
  ReadRegStr $R2 ${ROOT} "Software\Classes\${CLASS}\shell\open\command" ""
  ReadRegStr $R3 ${ROOT} "Software\Classes\.${EXT}" ""
  ReadRegStr $R4 ${ROOT} "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  StrCpy $R5 0
  ${If} $R0 != ""
  ${AndIf} $R1 == "${CLASS} (MoonBeam)"
    ${If} $R2 == "$R0\${APP_EXECUTABLE_FILENAME} $\"%1$\""
    ${OrIf} $R2 == "$\"$R0\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\""
      StrCpy $R5 1
    ${EndIf}
  ${EndIf}
  ${If} $R0 != ""
  ${AndIf} $R4 != ""
    ${If} $R5 == 1
      !insertmacro MB_FA_NOTE_LEGACY ${ROOT} 2
      ${If} $R3 == "${CLASS}"
        WriteINIStr "$PLUGINSDIR\mb-fa.ini" "${ROOT}.${EXT}" "Prev" "${CLASS}"
      ${EndIf}
    ${Else}
      ; A reclaimed class no longer carries our command. The old installer also
      ; left a REG_NONE on each extension. These can veto an unsafe
      ; uninstall, but never authorize deletion of an extension default.
      Push $9
      System::Call 'advapi32::RegGetValueW(p ${MB_FA_HIVE_${ROOT}}, w "Software\Classes\.${EXT}\OpenWithProgids", w "${CLASS}", i 0x10001, p 0, p 0, p 0)i.r9'
      ${If} $9 == 0
        !insertmacro MB_FA_NOTE_LEGACY ${ROOT} 1
      ${EndIf}
      Pop $9
      !insertmacro MB_FA_CLASS_MISSING ${MB_FA_HIVE_${ROOT}} "${CLASS}" $R6
      ${If} $R6 != "1"
        !insertmacro MB_FA_NOTE_CONFLICT ${ROOT} "${CLASS}"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

; Creates the single backup INI for this run, only when a repair is actually needed.
!macro MB_FA_BACKUP_OPEN
  ${If} $MB_FA_Backup == ""
    CreateDirectory "$APPDATA\MoonBeam\FileAssociationBackups"
    ClearErrors
    GetTempFileName $MB_FA_Backup "$APPDATA\MoonBeam\FileAssociationBackups"
    ${If} ${Errors}
      StrCpy $MB_FA_Backup ""
    ${EndIf}
    ${IfNot} ${FileExists} "$MB_FA_Backup"
      StrCpy $MB_FA_Backup ""
    ${EndIf}
  ${EndIf}
!macroend

!macro MB_FA_REPAIR ROOT EXT CLASS
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  ReadINIStr $R0 "$PLUGINSDIR\mb-fa.ini" "${ROOT}.${EXT}" "Prev"
  ${If} $R0 == "${CLASS}"
    ReadRegStr $R1 ${ROOT} "Software\Classes\.${EXT}" ""
    ReadRegStr $R2 HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.${EXT}\UserChoice" "ProgId"
    !insertmacro MB_FA_CLASS_MISSING ${MB_FA_HIVE_${ROOT}} "${CLASS}" $R3
    ${If} $R1 == "${CLASS}"
    ${AndIf} $R2 != "${CLASS}"
    ${AndIf} $R3 == "1"
      !insertmacro MB_FA_BACKUP_OPEN
      ${If} $MB_FA_Backup != ""
        WriteINIStr $MB_FA_Backup "${ROOT}.${EXT}" "scope" "${ROOT}"
        WriteINIStr $MB_FA_Backup "${ROOT}.${EXT}" "extension" "${EXT}"
        WriteINIStr $MB_FA_Backup "${ROOT}.${EXT}" "previousDefault" "${CLASS}"
        ReadINIStr $R4 $MB_FA_Backup "${ROOT}.${EXT}" "scope"
        ReadINIStr $R0 $MB_FA_Backup "${ROOT}.${EXT}" "extension"
        ReadINIStr $R5 $MB_FA_Backup "${ROOT}.${EXT}" "previousDefault"
        ${If} $R4 == "${ROOT}"
        ${AndIf} $R0 == "${EXT}"
        ${AndIf} $R5 == "${CLASS}"
          ; Re-read immediately before deletion so a change made meanwhile is left alone.
          ReadRegStr $R1 ${ROOT} "Software\Classes\.${EXT}" ""
          ${If} $R1 == "${CLASS}"
            ClearErrors
            DeleteRegValue ${ROOT} "Software\Classes\.${EXT}" ""
            ${IfNot} ${Errors}
              System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

; Re-targets only HKCU MoonBeam.<ext> entries whose command exactly points at LOCATION (a previous install path).
!macro MB_FA_RETARGET LOCATION EXT CLASS
  Push $R0
  ${If} ${LOCATION} != ""
  ${AndIf} ${LOCATION} != $INSTDIR
    ReadRegStr $R0 HKCU "Software\Classes\MoonBeam.${EXT}\shell\open\command" ""
    ${If} $R0 == "$\"${LOCATION}\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\""
      WriteRegStr HKCU "Software\Classes\MoonBeam.${EXT}\shell\open\command" "" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\""
      WriteRegStr HKCU "Software\Classes\MoonBeam.${EXT}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
    ${EndIf}
  ${EndIf}
  Pop $R0
!macroend

; Removes only an exact MoonBeam.<ext> ProgID that points at this installed executable.
!macro MB_FA_UNINSTALL ROOT EXT CLASS
  Push $R0
  ReadRegStr $R0 HKCU "Software\Classes\MoonBeam.${EXT}\shell\open\command" ""
  ${If} $R0 == "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\""
    DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "MoonBeam.${EXT}"
    DeleteRegKey HKCU "Software\Classes\MoonBeam.${EXT}"
  ${EndIf}
  Pop $R0
!macroend

!macro MB_FA_EACH OP ROOT
  !insertmacro ${OP} ${ROOT} pdf 'PDF Document'
  !insertmacro ${OP} ${ROOT} md 'Markdown Document'
  !insertmacro ${OP} ${ROOT} docx 'Word Document'
  !insertmacro ${OP} ${ROOT} epub 'EPUB Ebook'
  !insertmacro ${OP} ${ROOT} txt 'Text Document'
!macroend

; Stops the upgrade when a verified legacy scope has a class now owned by another app.
!macro MB_FA_GATE LEGACY CONFLICT
  ${If} ${LEGACY} >= 2
  ${AndIf} ${CONFLICT} != ""
    MessageBox MB_OK|MB_ICONSTOP "旧版月光卸载程序可能删除其他应用使用的文件类型：${CONFLICT}。为保护现有关联，本次安装已停止。请联系月光维护者。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Section "-Check previous associations"
      !insertmacro MB_FA_GATE $MB_FA_LegacyHKCU $MB_FA_ConflictHKCU
      ${If} $installMode == "all"
        !insertmacro MB_FA_GATE $MB_FA_LegacyHKLM $MB_FA_ConflictHKLM
      ${ElseIf} ${Silent}
      ${AndIf} $MB_FA_OldHklmLocation != ""
        !insertmacro MB_FA_GATE $MB_FA_LegacyHKLM $MB_FA_ConflictHKLM
      ${EndIf}
    SectionEnd
  !endif
!macroend

!macro customInit
  InitPluginsDir
  ReadRegStr $MB_FA_OldHkcuLocation HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ReadRegStr $MB_FA_OldHklmLocation HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  StrCpy $MB_FA_LegacyHKCU 0
  StrCpy $MB_FA_LegacyHKLM 0
  StrCpy $MB_FA_ConflictHKCU ""
  StrCpy $MB_FA_ConflictHKLM ""
  !insertmacro MB_FA_EACH MB_FA_CAPTURE HKCU
  !insertmacro MB_FA_EACH MB_FA_CAPTURE HKLM
  ClearErrors
!macroend

!macro customInstall
  !insertmacro MB_FA_EACH MB_FA_REPAIR HKCU
  ${If} $installMode == "all"
    !insertmacro MB_FA_EACH MB_FA_REPAIR HKLM
  ${EndIf}
  !insertmacro MB_FA_EACH MB_FA_RETARGET $MB_FA_OldHkcuLocation
  ${If} $installMode == "all"
    !insertmacro MB_FA_EACH MB_FA_RETARGET $MB_FA_OldHklmLocation
  ${EndIf}
  ClearErrors
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro MB_FA_EACH MB_FA_UNINSTALL HKCU
  ${EndIf}
  ClearErrors
!macroend
