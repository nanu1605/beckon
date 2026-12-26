@rem Lets the desktop programs of the user who runs this use the microphone, or forbids it, as the switches do that Windows has
@rem for it under Settings, Privacy, Microphone: "microphone.cmd Allow" or "microphone.cmd Deny". The first key is for all
@rem programs, the second one for those that do not come from the Store. It counts at once, without a new start of anything.
@set key=HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone
@reg add %key% /v Value /t REG_SZ /d %1 /f >nul && reg add %key%\NonPackaged /v Value /t REG_SZ /d %1 /f >nul
