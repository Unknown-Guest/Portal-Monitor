; The sensor service, and putting Windows back the way it was on uninstall.
; The service only reads. It is installed under Program Files, which only an admin can change.

!macro stopSensors
  nsExec::Exec '"$SYSDIR\sc.exe" stop PortalMonitorSensors'
  Pop $0
  Sleep 1500
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM PortalMonitorSensors.exe'
  Pop $0
!macroend

; Runs before an update or reinstall replaces files.
!macro customInit
  !insertmacro stopSensors
!macroend

!macro customInstall
  nsExec::Exec '"$SYSDIR\sc.exe" delete PortalMonitorSensors'
  Pop $0
  nsExec::Exec '"$SYSDIR\sc.exe" create PortalMonitorSensors binPath= "\"$INSTDIR\resources\sensors\PortalMonitorSensors.exe\" --service" start= auto DisplayName= "Portal Monitor Sensors"'
  Pop $0
  nsExec::Exec '"$SYSDIR\sc.exe" description PortalMonitorSensors "Reads usage and temperatures for Portal Monitor."'
  Pop $0
  nsExec::Exec '"$SYSDIR\sc.exe" failure PortalMonitorSensors reset= 86400 actions= restart/5000/restart/30000//0'
  Pop $0
  nsExec::Exec '"$SYSDIR\sc.exe" start PortalMonitorSensors'
  Pop $0
!macroend

!macro customUnInstall
  !insertmacro stopSensors
  ; An update uninstalls the old copy first; the person's choices must survive that.
  ${ifNot} ${isUpdated}
    nsExec::Exec '"$SYSDIR\sc.exe" delete PortalMonitorSensors'
    Pop $0
    ; Ctrl+Shift+Esc goes back to Task Manager, or to whatever had it before.
    nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\restore-taskmgr.ps1"'
    Pop $0
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "app.portal.monitor"
  ${endIf}
!macroend
