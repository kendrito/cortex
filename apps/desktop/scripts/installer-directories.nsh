!include "LogicLib.nsh"

Var cortexFinalDirectory
Var cortexNewDirectory
Var cortexOldDirectory
Var cortexOldMoved
Var cortexNewMoved
Var cortexDirectoryError
Var cortexDirectorySource
Var cortexDirectoryDestination
Var cortexRestoreError
Var cortexDirectoryLogDirectory
Var cortexRecoveryStopped

; MoveFileEx preserves the destination and exposes the Windows error before rollback changes it.
; Open files inside a directory can make its rename return access denied (5).
!macro cortexDirectoryOperation SOURCE DESTINATION RESULT PHASE
  Push $0
  Push $1
  Push $2
  StrCpy $0 0
  ${Do}
    ${If} "${DESTINATION}" == ""
      System::Call 'kernel32::RemoveDirectoryW(w "${SOURCE}") i.r1 ?e'
    ${Else}
      System::Call 'kernel32::MoveFileExW(w "${SOURCE}", w "${DESTINATION}", i 0) i.r1 ?e'
    ${EndIf}
    Pop ${RESULT}
    ${If} "${DESTINATION}" == ""
      ${If} ${RESULT} == 2
      ${OrIf} ${RESULT} == 3
        StrCpy $1 1
      ${EndIf}
    ${EndIf}
    ${If} $1 != 0
      StrCpy ${RESULT} 0
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $2 "$PLUGINSDIR\directory-operations.log" a
    ${IfNot} ${Errors}
      FileSeek $2 0 END
      FileWrite $2 "${PHASE}: Windows error: ${RESULT}$\r$\n"
      FileClose $2
    ${EndIf}
    ${If} ${RESULT} != 5
    ${AndIf} ${RESULT} != 32
    ${AndIf} ${RESULT} != 33
      ${ExitDo}
    ${EndIf}
    IntOp $0 $0 + 1
    ${If} $0 >= 10
      ${ExitDo}
    ${EndIf}
    IntOp $1 $0 * 250
    Sleep $1
  ${Loop}
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro cortexReportDirectoryFailure
  ${If} $cortexRestoreError != 0
    StrCpy $cortexRecoveryStopped "1"
  ${EndIf}
  !ifmacrodef customInstallerDirectoryFailed
    !insertmacro customInstallerDirectoryFailed
  !else
    DetailPrint "Directory operation failed ($cortexDirectoryError): $cortexDirectorySource -> $cortexDirectoryDestination; restore error: $cortexRestoreError"
  !endif
!macroend

!macro cortexExtractPayload FILE
  !ifmacrodef customInstallerExtract
    !insertmacro customInstallerExtract "${FILE}"
  !else
    nsExec::ExecToStack '"$PLUGINSDIR\cortex-7za.exe" x -y -bd -bb0 "-o$INSTDIR" "${FILE}"'
    Pop $R0
    Pop $R1
  !endif
  ${If} $R0 != 0
    DetailPrint $R1
    Call cortexRollbackDirectories
    !ifmacrodef customInstallerExtractFailed
      !insertmacro customInstallerExtractFailed "${FILE}"
    !else
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK
    !endif
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro cortexStageApplication
  !ifdef CORTEX_INSTALLER_LOG_DIR
    ; electron-builder defines the cache name after including our function bodies, before this section expands.
    StrCpy $cortexDirectoryLogDirectory "${CORTEX_INSTALLER_LOG_DIR}"
  !endif
  StrCpy $cortexFinalDirectory $INSTDIR
  System::Call 'ole32::CoCreateGuid(g .r0) i .r1'
  ${If} $1 != 0
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $cortexNewDirectory "$INSTDIR.new-$0"
  StrCpy $cortexOldDirectory "$INSTDIR.old-$0"
  StrCpy $cortexOldMoved ""
  StrCpy $cortexNewMoved ""
  StrCpy $cortexDirectoryError 0
  StrCpy $cortexRestoreError 0
  StrCpy $cortexRecoveryStopped ""
  ClearErrors
  CreateDirectory $cortexNewDirectory
  ${If} ${Errors}
    SetErrorLevel 2
    Quit
  ${EndIf}
  File /oname=$PLUGINSDIR\cortex-7za.exe "${CORTEX_SEVENZIP_PATH}"
  StrCpy $INSTDIR $cortexNewDirectory
  SetOutPath $INSTDIR
  !insertmacro installApplicationFiles
  !ifdef CORTEX_SEVENZIP_LICENSE_DIR
    File /oname=7zip-installer-LICENSE.txt "${CORTEX_SEVENZIP_LICENSE_DIR}\LICENSE.txt"
    File /oname=7zip-installer-COPYING.txt "${CORTEX_SEVENZIP_LICENSE_DIR}\COPYING"
  !endif
  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif
  StrCpy $INSTDIR $cortexFinalDirectory
  SetOutPath $PLUGINSDIR
!macroend

Function .onGUIEnd
  Call cortexCleanupDirectories
FunctionEnd

Function cortexCleanupDirectories
  ${If} $cortexRecoveryStopped == "1"
    Return
  ${EndIf}
  ${If} $cortexFinalDirectory != ""
    Call cortexRollbackDirectories
  ${EndIf}
FunctionEnd

; Only directories created or renamed by this installer are removed during rollback.
Function cortexRollbackDirectories
  SetOutPath $PLUGINSDIR
  ${If} $cortexNewMoved == "1"
    RMDir /r "\\?\$cortexFinalDirectory"
    StrCpy $cortexNewMoved ""
  ${EndIf}
  ${If} $cortexOldMoved == "1"
    !insertmacro cortexDirectoryOperation "$cortexOldDirectory" "$cortexFinalDirectory" $cortexRestoreError "restore"
    ${If} $cortexRestoreError != 0
      ; Leave the complete backup in place if another process prevents restoration.
      DetailPrint $cortexOldDirectory
      RMDir /r "\\?\$cortexNewDirectory"
      Return
    ${EndIf}
    StrCpy $cortexOldMoved ""
  ${EndIf}
  ${If} $cortexNewDirectory != ""
    RMDir /r "\\?\$cortexNewDirectory"
  ${EndIf}
  StrCpy $INSTDIR $cortexFinalDirectory
FunctionEnd

Function cortexPromoteDirectories
  !ifmacrodef InstallerPublishStage
    !insertmacro InstallerPublishStage 2
  !endif
  ; SetOutPath opens a directory handle; release it before either rename.
  SetOutPath $PLUGINSDIR
  ClearErrors
  ${If} ${FileExists} "$cortexFinalDirectory\*.*"
    StrCpy $cortexDirectorySource $cortexFinalDirectory
    StrCpy $cortexDirectoryDestination $cortexOldDirectory
    !insertmacro cortexDirectoryOperation "$cortexDirectorySource" "$cortexDirectoryDestination" $cortexDirectoryError "backup"
    ${If} $cortexDirectoryError != 0
      Call cortexRollbackDirectories
      !insertmacro cortexReportDirectoryFailure
      SetErrors
      Return
    ${EndIf}
    StrCpy $cortexOldMoved "1"
  ${Else}
    ; NSIS can create the destination before the install section starts.
    StrCpy $cortexDirectorySource $cortexFinalDirectory
    StrCpy $cortexDirectoryDestination ""
    !insertmacro cortexDirectoryOperation "$cortexDirectorySource" "" $cortexDirectoryError "remove-empty"
    ${If} $cortexDirectoryError != 0
      Call cortexRollbackDirectories
      !insertmacro cortexReportDirectoryFailure
      SetErrors
      Return
    ${EndIf}
  ${EndIf}
  ClearErrors
  StrCpy $cortexDirectorySource $cortexNewDirectory
  StrCpy $cortexDirectoryDestination $cortexFinalDirectory
  !insertmacro cortexDirectoryOperation "$cortexDirectorySource" "$cortexDirectoryDestination" $cortexDirectoryError "promote"
  ${If} $cortexDirectoryError != 0
    Call cortexRollbackDirectories
    !insertmacro cortexReportDirectoryFailure
    SetErrors
    Return
  ${EndIf}
  StrCpy $cortexNewMoved "1"
  SetOutPath $cortexFinalDirectory
  !ifmacrodef InstallerPublishStage
    !insertmacro InstallerPublishStage 3
  !endif
  ClearErrors
FunctionEnd

!macro cortexFinishDirectories
  StrCpy $cortexNewMoved ""
  ${If} $cortexOldMoved == "1"
    RMDir /r "\\?\$cortexOldDirectory"
    StrCpy $cortexOldMoved ""
  ${EndIf}
!macroend
