; customHeader runs after allowOnlyOneInstallerInstance.nsh in both compiler
; passes. Keep the original _CHECK_APP_RUNNING prompts, waits and retry loop.
; Capability detection is part of the query, not two extra PowerShell starts.
!macroundef IS_POWERSHELL_AVAILABLE
!macro IS_POWERSHELL_AVAILABLE
!macroend

Var PiHaloProcessResult

; Only 10 (busy) and 11 (clear) prove that the query ran to completion.
; Pass the directory as data, never as PowerShell source. A trailing separator
; distinguishes an installed helper from another copy in "Pi Halo Test".
!macro PiHaloProcessQuery ACTION
  Push $0
  Push $1
  StrCpy $PiHaloProcessResult "error"
  ReadEnvStr $1 "PI_HALO_NSIS_ROOT"
  Push $INSTDIR
  System::Call 'kernel32::SetEnvironmentVariableW(w "PI_HALO_NSIS_ROOT",w s)i.r0'
  ${If} $0 != 0
    StrCpy $0 `$$ErrorActionPreference='Stop';try{`
    StrCpy $0 `$0if((Get-ExecutionPolicy -Scope Process) -eq 'Restricted'){exit 2};`
    StrCpy $0 `$0$$d=[IO.Path]::GetFullPath($$env:PI_HALO_NSIS_ROOT).TrimEnd('\')+'\';`
    StrCpy $0 `$0if($$d -eq [IO.Path]::GetPathRoot($$d)){exit 2};`
    StrCpy $0 `$0$$p=Get-CimInstance Win32_Process -Property ProcessId,ExecutablePath,Name -OperationTimeoutSec 8;`
    StrCpy $0 `$0if(!$$p){exit 2};`
    StrCpy $0 `$0$$hit=@($$p|Where-Object {$$_.ProcessId -ne $pid -and $$_.ProcessId -ne $$PID -and $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d,'OrdinalIgnoreCase')});`
    StrCpy $0 `$0if(!$$hit){if($$p|Where-Object {!$$_.ExecutablePath -and $$_.Name -eq '${APP_EXECUTABLE_FILENAME}'}){exit 2};exit 11};`
    StrCpy $0 `$0${ACTION};exit 10}catch{exit 2}`
    nsExec::Exec /TIMEOUT=15000 '"$PowerShellPath" -NoLogo -NoProfile -NonInteractive -Command "$0"'
    Pop $PiHaloProcessResult
    ${If} $1 == ""
      System::Call 'kernel32::SetEnvironmentVariableW(w "PI_HALO_NSIS_ROOT",p 0)'
    ${Else}
      System::Call 'kernel32::SetEnvironmentVariableW(w "PI_HALO_NSIS_ROOT",w r1)'
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $1
  Pop $0
!macroend

!macroundef FIND_PROCESS
!macro FIND_PROCESS _FILE _RETURN
  !insertmacro PiHaloProcessQuery ""
  ${If} $PiHaloProcessResult == "10"
    StrCpy ${_RETURN} 0
  ${ElseIf} $PiHaloProcessResult == "11"
    StrCpy ${_RETURN} 1
  ${Else}
    ; PowerShell/CIM may be disabled. The bundled native name check can
    ; establish absence (603), but cannot authorize killing another install.
    ${Do}
      ${nsProcess::FindProcess} "${_FILE}" $PiHaloProcessResult
      ${If} $PiHaloProcessResult == 603
        StrCpy ${_RETURN} 1
        ${ExitDo}
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +3
      SetErrorLevel 2
      Quit
    ${Loop}
  ${EndIf}
!macroend

!macroundef KILL_PROCESS
; Never terminate an arbitrary process in a custom destination. The old
; uninstaller can run before initMultiUser, so check both locations without
; changing shell context or using either registration as a fallback directory.
!define PI_HALO_OWNED `$$hit|Where-Object {$$x=$$_.ExecutablePath.Substring($$d.Length);$$x -eq '${APP_EXECUTABLE_FILENAME}' -or $$x -match '^resources\\(elevate\.exe$$|(app\.asar\.unpacked|desktop-tools)\\)'}`
!macro KILL_PROCESS _FILE _FORCE
  Push $0
  Push $1
  ${If} $INSTDIR != ""
  ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $1 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $0 == $INSTDIR
    ${OrIf} $1 == $INSTDIR
      ; Re-query immediately before each stock close attempt.
      !if ${_FORCE} == 1
        !insertmacro PiHaloProcessQuery `${PI_HALO_OWNED}|ForEach-Object {Stop-Process -Id $$_.ProcessId -Force}`
      !else
        !insertmacro PiHaloProcessQuery `${PI_HALO_OWNED}|ForEach-Object {Stop-Process -Id $$_.ProcessId}`
      !endif
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $1
  Pop $0
!macroend
