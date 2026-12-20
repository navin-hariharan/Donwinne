; Windows installer: an edition page after the folder page. The answer goes to edition.txt next to the
; app, which the app takes over on its next start (src/updater.ts); Help > Edition changes it later.
; Updates installed by the app (--updated) skip the page and keep the edition.

!ifndef BUILD_UNINSTALLER
  !include nsDialogs.nsh
  !include LogicLib.nsh

  Var editionChoice
  Var editionProduction
  Var editionExperimental

  ; Experimental builds (versions like 0.4.6-experimental.12) offer Experimental first.
  !searchparse /noerrors "${VERSION}" "-experimental" EDITION_EXPERIMENTAL_BUILD

  !macro customPageAfterChangeDir
    Page custom editionPageShow editionPageLeave

    Function editionPageShow
      ${if} ${isUpdated}
        Abort
      ${endif}
      !insertmacro MUI_HEADER_TEXT "Choose an edition" "You can change it later in the app under Help > Edition."
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      ${NSD_CreateRadioButton} 0 0 100% 12u "&Production"
      Pop $editionProduction
      ${NSD_CreateLabel} 12u 14u 95% 24u "Petri nets, and time and rates. Updates come from production releases."
      Pop $0
      ${NSD_CreateRadioButton} 0 46u 100% 12u "&Experimental"
      Pop $editionExperimental
      ${NSD_CreateLabel} 12u 60u 95% 24u "Every net class and tool, including those still being worked on. Updates come from experimental builds."
      Pop $0
      ${If} $editionChoice == "experimental"
        ${NSD_Check} $editionExperimental
      ${ElseIf} $editionChoice == "production"
        ${NSD_Check} $editionProduction
      ${Else}
        !ifdef EDITION_EXPERIMENTAL_BUILD
          ${NSD_Check} $editionExperimental
        !else
          ${NSD_Check} $editionProduction
        !endif
      ${EndIf}
      nsDialogs::Show
    FunctionEnd

    Function editionPageLeave
      ${NSD_GetState} $editionExperimental $0
      ${If} $0 == ${BST_CHECKED}
        StrCpy $editionChoice "experimental"
      ${Else}
        StrCpy $editionChoice "production"
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customInstall
    ; Empty when the page was not shown (an update, or a silent install): the edition stays as it was.
    ${If} $editionChoice != ""
      FileOpen $0 "$INSTDIR\edition.txt" w
      FileWrite $0 $editionChoice
      FileClose $0
    ${EndIf}
  !macroend
!endif
