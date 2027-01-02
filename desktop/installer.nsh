
!include "FileFunc.nsh"
!include "${PROJECT_DIR}\..\release\desktop\installed.nsh"
!pragma warning disable 6020
!define DRIVE_ROOT_LENGTH 3

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customPageAfterChangeDir
  AllowRootDirInstall true
  Function folderPre
    ${if} $perUserInstallationFolder != ""
    ${andIf} ${FileExists} "$perUserInstallationFolder\${APP_EXECUTABLE_FILENAME}"
      Abort
    ${endIf}
  FunctionEnd

  Function folderTaken
    StrCpy $0 "0"
    ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${orIf} ${FileExists} "$INSTDIR\data\home\*.*"
      Return
    ${endIf}
    FindFirst $1 $2 "$INSTDIR\*.*"
    ${doWhile} $2 != ""
      ${if} $2 != "."
      ${andIf} $2 != ".."
        StrCpy $0 "1"
        ${exitDo}
      ${endIf}
      FindNext $1 $2
    ${loop}
    FindClose $1
  FunctionEnd

  Function folderOwn
    StrLen $3 $INSTDIR
    ${if} $3 <= ${DRIVE_ROOT_LENGTH}
      StrCpy $INSTDIR $INSTDIR 2
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${endIf}
    Call folderTaken
    ${if} $0 == "1"
      ${GetFileName} "$INSTDIR" $3
      ${if} $3 != "${APP_FILENAME}"
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
        Call folderTaken
      ${endIf}
    ${endIf}
  FunctionEnd

  Function folderLeave
    Call folderOwn
    ${if} $0 == "1"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$INSTDIR already holds other files. Choose another folder." /SD IDOK
      Abort
    ${endIf}

    CreateDirectory "$INSTDIR"
    ClearErrors
    FileOpen $1 "$INSTDIR\luxebots.try" w
    ${if} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "luxebots cannot write in $INSTDIR, and it keeps its data there. Choose another folder." /SD IDOK
      Abort
    ${endIf}
    FileClose $1
    Delete "$INSTDIR\luxebots.try"
    RMDir "$INSTDIR"
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE folderPre
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE folderLeave
  !insertmacro MUI_PAGE_DIRECTORY
  !define MUI_PAGE_CUSTOMFUNCTION_PRE folderOwn
!macroend

!macro customInstall
  RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  ${endIf}
!macroend

!macro customRemoveFiles
  SetOutPath $TEMP
  !insertmacro removeInstalled
  Delete "$INSTDIR\uninstallerIcon.ico"
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  RMDir "$INSTDIR"
!macroend
