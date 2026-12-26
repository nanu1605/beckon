# 0007: The shortcuts, and the look of the small windows

**Date:** 26 December 2026
**Decided by:** the owner. The default for the shortcut was left to Claude Code: "User should be able to customise it. The default you decide."

This settles decisions 7 and 8 of the [spec review](../spec-review.md).

## Shortcuts (7.9)

Every user can change them. The defaults are:

| Shortcut | Specification | Now | Built in |
|---|---|---|---|
| Talk | Ctrl + Alt + Space | **Alt + Shift + Space** | Phase 1 |
| Mute microphone | Ctrl + Alt + M | **Ctrl + Alt + Shift + M** | Phase 2 |
| Stop everything | Ctrl + Alt + Backspace | **Ctrl + Alt + Shift + Backspace** | Phase 2 |

- **Why:** the Claude app opens with Ctrl + Alt + Space, and Windows gives a shortcut to whichever app asks first. The new ones were compared with the shortcut lists of 44 programs, Visual Studio Code and the JetBrains editors. Only the one for mute is in use, by Adobe Illustrator and by WhatsApp in the browser.
- Talk needs one hand, which also helps when it is held while one talks (Phase 2).
- On many keyboards, the right Alt key counts as Ctrl and Alt together. So Ctrl + Alt + Shift + Space opens the bar as well, as long as the user has not chosen another shortcut.
- Alt and Shift alone switch the keyboard language of Windows. Together with Space they must not. The trial on a real Windows checks this, tapped and held, in every order in which the keys can be let go.

## Small windows (13.1, 13.3)

The orb, the quick bar, the answer and the bubble are nearly solid dark green (94%). Windows draws its glass only for the window that one works in, and these never are. The main window keeps the glass.

*Later the same day:* on the owner's PC, the glass of the main window stayed white, and small text on it was hard to read. The window is solid until Phase 5, which brings the glass (19.1). What is known about it stands in the [spec review](../spec-review.md).
