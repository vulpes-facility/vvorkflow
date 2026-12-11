; The engine of the earlier version runs on after an update
; (docs/architecture.md, "Engine versions", rule 9). Windows lets no
; installer write over a program that runs, but lets it rename one, so the
; installer moves the program of the engine aside before it writes the new
; one. The app deletes such a file when its engine has ended.

!macro NSIS_HOOK_PREINSTALL
  Delete "$INSTDIR\vvorkflow-server.*.old"
  ${If} ${FileExists} "$INSTDIR\vvorkflow-server.exe"
    Push $R0
    StrCpy $R0 0
    ${While} ${FileExists} "$INSTDIR\vvorkflow-server.$R0.old"
      IntOp $R0 $R0 + 1
    ${EndWhile}
    Rename "$INSTDIR\vvorkflow-server.exe" "$INSTDIR\vvorkflow-server.$R0.old"
    Pop $R0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\vvorkflow-server.*.old"
!macroend
