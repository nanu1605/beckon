//! The field with the cursor: whether it takes text at all, whether it is for a password, and what Shift + Enter does in it.
//!
//! Fields of Windows itself say so in their style. Everything else is asked through UI Automation. That goes to the other program
//! and can wait for it, so it runs on a thread of its own.

use std::{thread::sleep, time::Duration};

use windows::{
    Win32::{
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            Variant::VT_BOOL,
        },
        UI::{
            Accessibility::{
                CUIAutomation8, IUIAutomation2, UIA_AriaPropertiesPropertyId, UIA_ButtonControlTypeId,
                UIA_CONTROLTYPE_ID, UIA_CheckBoxControlTypeId, UIA_ClassNamePropertyId, UIA_ComboBoxControlTypeId,
                UIA_ControlTypePropertyId, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
                UIA_HyperlinkControlTypeId, UIA_IsPasswordPropertyId, UIA_ListControlTypeId, UIA_ListItemControlTypeId,
                UIA_MenuControlTypeId, UIA_MenuItemControlTypeId, UIA_RadioButtonControlTypeId,
                UIA_SliderControlTypeId, UIA_SpinnerControlTypeId, UIA_SplitButtonControlTypeId, UIA_TabControlTypeId,
                UIA_TabItemControlTypeId, UIA_TreeControlTypeId, UIA_TreeItemControlTypeId,
                UIA_ValueIsReadOnlyPropertyId,
            },
            WindowsAndMessaging::{
                ES_MULTILINE, ES_PASSWORD, ES_READONLY, ES_WANTRETURN, GWL_STYLE, GetWindowLongPtrW,
            },
        },
    },
    core::{Error, Result},
};

use super::target::{Target, class_of};
use crate::{
    letters::{Field, Program, is_plain_field, takes_whole_texts},
    shell::with_com,
};

/// How long the other program may take in all. A browser needs most of it the first time.
const PATIENCE: Duration = Duration::from_secs(2);
/// How long a single question may take, in milliseconds. Windows' own limits are 2 and 20 seconds.
const LONGEST_ANSWER: u32 = 600;
/// A browser gets its page ready for such questions only when the first one comes. Until then, it names the page or the window,
/// not the field in it. So it is asked more often.
const AGAIN_AFTER: Duration = Duration::from_millis(150);
const TIMES: usize = 2;
const TIMES_FOR_A_PAGE: usize = 8;

/// Where Shift + Enter does something. These are the terminal of Windows, the one inside Visual Studio Code and others
/// (xterm.js), the code editors Monaco (also Visual Studio Code), CodeMirror (Jupyter) and Ace, and the cells of Google Sheets.
const NOT_ONLY_A_NEW_LINE: [&str; 7] = [
    "TermControl",
    "ace_text-input",
    "cell-input",
    "cm-content",
    "monaco",
    "native-edit-context",
    "xterm-helper-textarea",
];

/// A number field is a "spinner", and the search field of a page often a "combo box".
const FIELDS: [UIA_CONTROLTYPE_ID; 4] =
    [UIA_ComboBoxControlTypeId, UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_SpinnerControlTypeId];
/// Where letters would choose something, and a space or Enter would press it.
const NO_FIELDS: [UIA_CONTROLTYPE_ID; 14] = [
    UIA_ButtonControlTypeId,
    UIA_CheckBoxControlTypeId,
    UIA_HyperlinkControlTypeId,
    UIA_ListControlTypeId,
    UIA_ListItemControlTypeId,
    UIA_MenuControlTypeId,
    UIA_MenuItemControlTypeId,
    UIA_RadioButtonControlTypeId,
    UIA_SliderControlTypeId,
    UIA_SplitButtonControlTypeId,
    UIA_TabControlTypeId,
    UIA_TabItemControlTypeId,
    UIA_TreeControlTypeId,
    UIA_TreeItemControlTypeId,
];

/// Looks at the field with the keyboard. Nothing if its program does not answer.
pub fn look(target: &Target) -> Option<Field> {
    by_its_class(target).or_else(|| {
        let times = if target.has_to_know { TIMES_FOR_A_PAGE } else { TIMES };
        with_com(PATIENCE, move || ask(times).ok()).flatten()
    })
}

/// Fields that need not be asked, which is quicker, and works also if the program is busy.
fn by_its_class(target: &Target) -> Option<Field> {
    let class = class_of(target.focus);
    let for_writing = target.program == Program::Document;
    if class == "Scintilla" {
        // The editor inside Notepad++ and others. It says nothing about itself.
        return Some(Field { password: false, takes_text: Some(true), new_lines: Some(for_writing) });
    }
    // SAFETY: Windows checks the handle itself.
    let style = unsafe { GetWindowLongPtrW(target.focus, GWL_STYLE) };
    let has = |flag: i32| style & flag as isize != 0;
    if takes_whole_texts(&class) {
        // The page of the Notepad of Windows 11. It is for nothing but writing, so nobody has to be asked. If Notepad shows a message in
        // front of it, the message has the keyboard.
        return Some(Field {
            password: has(ES_PASSWORD),
            takes_text: Some(!has(ES_READONLY)),
            new_lines: Some(for_writing),
        });
    }
    if !is_plain_field(&class) {
        return None;
    }
    // Where a window has buttons, Enter presses the main one, unless the field says that it wants Enter itself. Notepad has none,
    // and its field says nothing.
    let new_lines = has(ES_MULTILINE) && (has(ES_WANTRETURN) || for_writing);
    Some(Field { password: has(ES_PASSWORD), takes_text: Some(!has(ES_READONLY)), new_lines: Some(new_lines) })
}

/// The last answer counts. It is an error only if there was none at all.
fn ask(times: usize) -> Result<Field> {
    // SAFETY: COM is ready on this thread, the object frees itself, and the limits are plain numbers.
    let windows = unsafe {
        let windows: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        windows.SetConnectionTimeout(LONGEST_ANSWER)?;
        windows.SetTransactionTimeout(LONGEST_ANSWER)?;
        windows
    };
    let mut answer = Err(Error::empty());
    for time in 0..times {
        if time > 0 {
            sleep(AGAIN_AFTER);
        }
        answer = ask_once(&windows).or(answer);
        if answer.as_ref().is_ok_and(|field| field.password || field.takes_text == Some(true)) {
            break;
        }
    }
    answer
}

/// Asks for everything at once, so that it is one question to the other program and not five. Never for the text itself: Electron
/// would then tell its program that a screen reader is running, and Visual Studio Code asks the user about it.
fn ask_once(windows: &IUIAutomation2) -> Result<Field> {
    let wanted = [
        UIA_ControlTypePropertyId,
        UIA_IsPasswordPropertyId,
        UIA_ValueIsReadOnlyPropertyId,
        UIA_AriaPropertiesPropertyId,
        UIA_ClassNamePropertyId,
    ];
    // SAFETY: these objects belong to this thread, and every text and value that comes back is freed by its owner.
    let (kind, class, aria, password, read_only) = unsafe {
        let all = windows.CreateCacheRequest()?;
        for property in wanted {
            all.AddProperty(property)?;
        }
        let field = windows.GetFocusedElementBuildCache(&all)?;
        (
            field.CachedControlType()?,
            field.CachedClassName().unwrap_or_default().to_string(),
            field.CachedAriaProperties().unwrap_or_default().to_string(),
            field.CachedIsPassword()?.as_bool(),
            // Without `true`, Windows itself would answer "read-only" for every program that says nothing about it.
            field.GetCachedPropertyValueEx(UIA_ValueIsReadOnlyPropertyId, true).ok(),
        )
    };
    let read_only = read_only.filter(|value| value.vt() == VT_BOOL).and_then(|value| bool::try_from(&value).ok());
    // Chromium adds the first to everything on a page that cannot be changed, and the second to every field with several lines.
    let (fixed, several) = (aria.contains("readonly=true"), aria.contains("multiline=true"));
    let takes_text = if read_only == Some(true) || fixed {
        Some(false)
    } else if kind == UIA_ComboBoxControlTypeId && read_only.is_none() {
        // A list to choose from, without a field.
        Some(false)
    } else if several || FIELDS.contains(&kind) || class == "TermControl" {
        Some(true)
    } else {
        NO_FIELDS.contains(&kind).then_some(false)
    };
    // In a search field with suggestions, Shift + Enter can start the search.
    let new_lines = if aria.contains("multiline=false")
        || kind == UIA_ComboBoxControlTypeId
        || NOT_ONLY_A_NEW_LINE.iter().any(|name| class.contains(name))
    {
        Some(false)
    } else {
        (several || kind == UIA_DocumentControlTypeId).then_some(true)
    };
    Ok(Field { password, takes_text, new_lines })
}
