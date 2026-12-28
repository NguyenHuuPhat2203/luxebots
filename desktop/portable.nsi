# The portable package: one file to open. The first time it unpacks the app into the folder luxebots-portable beside
# itself and starts it; after that it only starts it. A file of another build replaces the app there and leaves its data.
# build.ts passes APP (the packed app), OUT, BUILD (which build this is), VERSION and ICON.

Unicode true
Name "luxebots"
Caption "luxebots"
BrandingText " "
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
ManifestDPIAware true
AllowSkipFiles off
AutoCloseWindow true
ShowInstDetails nevershow
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "luxebots"
VIAddVersionKey FileDescription "luxebots"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright "luxebots"

!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "${INSTALLED}" # removeInstalled, written by build.ts
!define EXE "$INSTDIR\luxebots.exe"
!define MARK "$INSTDIR\portable.build" # the build that is unpacked there; empty while one is being unpacked

Page instfiles

!macro say TEXT
  MessageBox MB_OK|MB_ICONEXCLAMATION "${TEXT}" /SD IDOK
  Quit
!macroend

Function start
  SetOutPath "$INSTDIR"
  ${GetParameters} $0
  Exec '"${EXE}" $0'
FunctionEnd

Function .onInit
  System::Call 'kernel32::CreateMutex(p 0, i 0, t "luxebots-portable") p .r1 ?e'
  Pop $0
  ${if} $0 = 183 # opened twice: the first one goes on
    Quit
  ${endIf}
  StrCpy $INSTDIR "$EXEDIR\luxebots-portable"

  ${if} ${FileExists} "${MARK}"
    FileOpen $1 "${MARK}" r
    FileRead $1 $2
    FileClose $1
    ${if} $2 == "${BUILD}"
    ${andIf} ${FileExists} "${EXE}"
      Call start
      Quit
    ${endIf}
  ${elseIf} ${FileExists} "$INSTDIR\*.*"
  ${andIfNot} ${FileExists} "${EXE}"
  ${andIfNot} ${FileExists} "$INSTDIR\data\home\*.*"
    ${DirState} "$INSTDIR" $0
    ${if} $0 = 1
      !insertmacro say "$INSTDIR already holds other files. Move luxebots to another folder and open it there."
    ${endIf}
  ${endIf}

  ${if} ${FileExists} "${EXE}"
    ClearErrors
    Delete "${EXE}"
    ${if} ${Errors}
      !insertmacro say "luxebots is running. Choose Quit and stop all agents in the menu of its icon beside the clock, then open this file again."
    ${endIf}
  ${endIf}
  CreateDirectory "$INSTDIR"
  ClearErrors
  FileOpen $1 "${MARK}" w
  ${if} ${Errors}
    !insertmacro say "luxebots cannot write in $EXEDIR, and it keeps its data there. Move it to a folder of yours and open it there."
  ${endIf}
  FileClose $1
FunctionEnd

Section
  DetailPrint "Getting luxebots ready. This happens once."
  SetDetailsPrint none
  !insertmacro removeInstalled
  SetOutPath "$INSTDIR"
  ClearErrors
  File /r "${APP}\*.*"
  ${if} ${Errors}
    !insertmacro say "luxebots could not be unpacked. Is there room on the disk? It needs about 600 MB."
  ${endIf}
  FileOpen $1 "${MARK}" w
  FileWrite $1 "${BUILD}"
  FileClose $1
  Call start
SectionEnd
