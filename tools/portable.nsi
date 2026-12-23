; XR SensLab tek dosyalık başlatıcı.
; İlk çalıştırmada uygulamayı %LOCALAPPDATA%\XR-SensLab\app-<sürüm> içine bir kez açar,
; sonraki açılışlarda doğrudan oradan başlatır (her seferinde ~350 MB açma beklemesi olmaz).
Unicode true
!include "LogicLib.nsh"
!include "FileFunc.nsh"

SetCompressor /SOLID lzma
SetCompressorDictSize 64
CRCCheck off

!define EXE "XR SensLab.exe"
Name "XR SensLab"
Caption "XR SensLab ilk açılışa hazırlanıyor"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
AutoCloseWindow true
ShowInstDetails nevershow
BrandingText " "
LoadLanguageFile "${NSISDIR}\Contrib\Language files\Turkish.nlf"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_TURKISH} "ProductName" "XR SensLab"
VIAddVersionKey /LANG=${LANG_TURKISH} "FileDescription" "XR SensLab"
VIAddVersionKey /LANG=${LANG_TURKISH} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_TURKISH} "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_TURKISH} "LegalCopyright" "Copyright 2026 Xyron, Apache License 2.0"

Var Root
Var Args

Page instfiles

Function Launch
  ${GetParameters} $Args
  Exec '"$INSTDIR\${EXE}" $Args'
FunctionEnd

Function .onInit
  StrCpy $Root "$LOCALAPPDATA\XR-SensLab"
  StrCpy $INSTDIR "$Root\app-${BUILD_ID}"
  ${If} ${FileExists} "$INSTDIR\.ready"
  ${AndIf} ${FileExists} "$INSTDIR\${EXE}"
    Call Launch
    Quit
  ${EndIf}
  ; Çift tıklamada iki kopya aynı anda açmaya çalışmasın
  System::Call 'kernel32::CreateMutex(p 0, i 0, t "XR-SensLab-unpack") p .r0 ?e'
  Pop $0
  ${If} $0 = 183
    Quit
  ${EndIf}
FunctionEnd

Section
  ; Önce geçici klasöre aç, bitince adını değiştir: yarım kalan açma "hazır" sanılmaz
  StrCpy $1 "$Root\unpack"
  RMDir /r "$1"
  ClearErrors
  SetOutPath "$1"
  File /r "${APP}\*.*"
  FileOpen $2 "$1\.ready" w
  FileClose $2
  SetOutPath "$Root"
  ${If} ${FileExists} "$INSTDIR\*.*"
    RMDir /r "$INSTDIR"
  ${EndIf}
  Rename "$1" "$INSTDIR"
  ${IfNot} ${FileExists} "$INSTDIR\.ready"
    MessageBox MB_ICONSTOP "XR SensLab açılamadı. Diskte en az 500 MB boş yer olduğundan emin olup tekrar dene.$\r$\n$\r$\n$Root" /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
  Call Launch

  ; Eski sürümleri temizle (çalışan sürümün exe'si silinemez, o klasöre dokunulmaz)
  FindFirst $3 $4 "$Root\app-*"
  ${DoWhile} $4 != ""
    ${If} $4 != "app-${BUILD_ID}"
      ClearErrors
      Delete "$Root\$4\${EXE}"
      ${IfNot} ${Errors}
        RMDir /r "$Root\$4"
      ${EndIf}
    ${EndIf}
    FindNext $3 $4
  ${Loop}
  FindClose $3
SectionEnd
