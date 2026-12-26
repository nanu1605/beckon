# Says a text with one of the voices that Windows brings along, into a WAV file. So no recording of a person has to be in this
# public repository. Runs in the older PowerShell of Windows: powershell -File voice.ps1 "Open Chrome" C:\somewhere\open.wav
param(
  [Parameter(Mandatory)][string]$Text,
  [Parameter(Mandatory)][string]$File,
  [string]$Voice = 'Microsoft Zira Desktop', # or 'Microsoft David Desktop'. Both speak English, and there are no others
  [int]$Rate = 48000 # samples in a second
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$speaker.SelectVoice($Voice)
$speaker.SetOutputToWaveFile($File, (New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo $Rate, Sixteen, Mono))
$speaker.Speak($Text)
$speaker.Dispose()
