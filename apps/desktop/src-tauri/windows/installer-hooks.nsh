; The engine of the earlier version runs on after an update
; (docs/architecture.md, "Engine versions", rule 9). Windows lets no
; installer write over a program or DLL in use. Keep the current sessions
; running and let engine_file::clean remove the files after they close.

!macro VVORKFLOW_MOVE_ASIDE filename
  ${If} ${FileExists} "$INSTDIR\${filename}"
    Push $R0
    StrCpy $R0 0
    ${While} ${FileExists} "$INSTDIR\vvorkflow-server.$R0.old"
      IntOp $R0 $R0 + 1
    ${EndWhile}
    Rename "$INSTDIR\${filename}" "$INSTDIR\vvorkflow-server.$R0.old"
    Pop $R0
    ${If} ${FileExists} "$INSTDIR\${filename}"
      MessageBox MB_OK|MB_ICONSTOP "Cannot move $INSTDIR\${filename}. Check write access and retry the update." /SD IDOK
      SetErrorLevel 32
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; The updater starts this installer before the desktop process exits.
  ; Test write access without creating or truncating the executable.
  ${If} $UpdateMode = 1
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    Push $R0
    Push $R1
    Push $R2
    StrCpy $R0 60
    ${Do}
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${MAINBINARYNAME}.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p.R1 ?e'
      Pop $R2
      ${If} $R1 P<> -1
        System::Call 'kernel32::CloseHandle(p R1)'
        ${ExitDo}
      ${EndIf}
      IntOp $R0 $R0 - 1
      ${If} $R0 = 0
        MessageBox MB_OK|MB_ICONSTOP "Windows cannot open $INSTDIR\${MAINBINARYNAME}.exe for writing (error $R2). Close all vvorkflow windows and retry the update. If this persists, check write access to the installation folder." /SD IDOK
        SetErrorLevel 32
        Quit
      ${EndIf}
      Sleep 250
    ${Loop}
    Pop $R2
    Pop $R1
    Pop $R0
  ${EndIf}

  Delete "$INSTDIR\vvorkflow-server.*.old"
  !insertmacro VVORKFLOW_MOVE_ASIDE "conpty.dll"
  !insertmacro VVORKFLOW_MOVE_ASIDE "OpenConsole.exe"
  !insertmacro VVORKFLOW_MOVE_ASIDE "vvorkflow-server.exe"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\vvorkflow-server.*.old"
!macroend
