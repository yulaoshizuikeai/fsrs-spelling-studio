Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = appDir & "\node_modules\electron\dist\electron.exe"
shell.CurrentDirectory = appDir
shell.Run """" & electronExe & """ """ & appDir & """", 1, False
