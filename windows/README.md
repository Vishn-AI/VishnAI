# Vishn for Windows

This package installs the existing private Vishn Founder Workspace as an Edge app window. It does not create a second runtime: the application uses the deployed `vishn-learning-runtime` and its existing persistent storage.

## Install

1. Download this `windows` folder from the VishnAI repository.
2. Open PowerShell in the folder.
3. Run:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\Install-Vishn.ps1
```

4. Launch **Vishn Founder Workspace** from the Desktop or Start Menu.
5. Enter the existing Vishn admin token in the private access panel.

The installer creates shortcuts only. It does not request, generate, transmit or store an admin token. The token is kept in the dedicated local Edge profile's session storage and sent only to the Vishn Worker.

## Uninstall

```powershell
.\Uninstall-Vishn.ps1
```

To also remove the dedicated local Edge profile:

```powershell
.\Uninstall-Vishn.ps1 -RemoveLocalProfile
```

## Operating limits

- Live conversation, research state and remote experiments require an internet connection.
- The cached PWA shell is not an offline research engine.
- Remote execution is limited to the registered VISHN-R001 benchmark.
- The runtime preserves founder approval, experiment artifacts, evaluator results and a bounded daily execution budget.
- This is an Edge application wrapper, not a signed standalone executable or an offline copy of the intelligence runtime.
