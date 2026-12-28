# What luxebots changes in electron-builder's installer: it asks where to install, and an update or an
# uninstall removes only what it installed, so the data beside the program (and whatever else is there) stays.

!include "FileFunc.nsh"
!include "${PROJECT_DIR}\..\release\desktop\installed.nsh" # removeInstalled, written by build.ts
# its own way to remove files is not used
!pragma warning disable 6020

# always for this user alone: luxebots writes beside itself, which "all users" (Program Files) does not let it
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customPageAfterChangeDir
  AllowRootDirInstall true # else Next is greyed on "D:\" with no word why; folderOwn makes it D:\luxebots
  # an update goes where luxebots is, with its data
  Function folderPre
    ${if} $perUserInstallationFolder != ""
    ${andIf} ${FileExists} "$perUserInstallationFolder\${APP_EXECUTABLE_FILENAME}"
      Abort
    ${endIf}
  FunctionEnd

  # $0 = "1" when $INSTDIR holds files that are not luxebots'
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

  # a folder with other files in it gets one for luxebots; $0 as above, for the folder it ends with
  Function folderOwn
    StrLen $3 $INSTDIR
    ${if} $3 <= 3 # a drive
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
    RMDir "$INSTDIR" # only an empty one goes: the user may still cancel
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE folderPre
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE folderLeave
  !insertmacro MUI_PAGE_DIRECTORY
  # NSIS sets $INSTDIR to what was typed after the function above, so it is settled as the next page begins
  !define MUI_PAGE_CUSTOMFUNCTION_PRE folderOwn
!macroend

!macro customInstall
  # the copy of the installer that electron-builder keeps for its updater, which luxebots does not use
  RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}" # Start with Windows
  ${endIf}
!macroend

!macro customRemoveFiles
  SetOutPath $TEMP
  !insertmacro removeInstalled
  Delete "$INSTDIR\uninstallerIcon.ico"
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  RMDir "$INSTDIR" # stays while the data is in it
!macroend
