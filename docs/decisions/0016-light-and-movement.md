# 0016: Light and movement in the bar and on the card

**Date:** 1 January 2027
**Decided by:** the owner

After trying version 0.3.2, the owner wants two things to look more futuristic and to move: the card for approvals with its button "Hold to allow", and the quick bar. They also saw that the round ends of the bar had broken pixels.

**Was this planned for another phase?** Only in part. The specification has the button that fills (15.7), soft shadows around the bar and the cards (15.4) and, in Phase 5, real glass and a review of every screen against the pictures of the design. Light that runs and a button that looks like this stood nowhere. So it is made now, for what exists already, and Phase 5 builds its screens in the same style.

## What is different from the specification

| Where | The specification | Now |
|---|---|---|
| The bar opens (15.7) | It fades in and rises by 8 px, in 120 ms | It comes out of its orb and unfolds to the right in 400 ms, with a light at its end. It can be seen and typed into from the first moment |
| The bar closes | Not described | It folds back into its orb in 160 ms. The window that the user came from has the keyboard again at once |
| Around the bar | Nothing | A thin light. At rest it goes around slowly. While the microphone is open and nobody speaks yet, a faint light runs to the orb. While the user speaks, the sound of the voice runs along the edge to the orb. While the assistant speaks, it comes out of the orb. While it works, two lights go around quickly |
| The small card opens (15.7) | It grows from the orb in 180 ms | It grows from the orb in 360 ms, and a light goes around it |
| The button for an approval (15.4) | Filled with amber, 48 px high, with a ring that fills | A ring of amber light, 52 px high. While it is held, a bright wave fills it, sparks leave it, and the light climbs around the card |
| After an approval | The card goes at once | For a third of a second, the button says "Allowed" and the card goes back into the orb. Then the action begins. Cancel and Esc still count in this moment. If the PC is still busy with something else, the card comes back and says "Allowed. It begins as soon as the PC has finished something else", and Cancel still works until it begins |

## What stays as it is

- Holding takes 0.8 seconds, and a short press does nothing. The keyboard, the two presses for a screen reader, and "a spoken yes approves nothing" (10.4) are untouched. What is drawn cannot allow anything.
- Amber is only for approvals and warnings. The other light has the colour of the character (15.2).
- Where Windows has its animations switched off, nothing moves: no light, no sparks, and two presses in place of holding (13.12). With high contrast, everything is solid and has clear lines.
- "Idle is calm" (15.7), and idle costs nearly nothing (13.10): after 20 seconds in which nothing happens, the light goes to sleep. Where Windows has to draw without a graphics card, it draws half as often. Everywhere else, it moves with every picture that the screen can show. Up to version 0.4.0 it was half as often on every PC, by mistake, and the owner saw that.
- In game mode (Phase 5), the bar has no light, as 13.7 says.

## The broken pixels

Windows cut the bar, the card, the bubble and the chip out along whole pixels, exactly on their thin round line. So parts of the line were missing. Now each of these windows is a little larger than what one sees in it, as the orb always was, and the page itself draws the soft edge. A click on the light beside the bar closes the bar, like every click elsewhere.

## Known, and left as it is

- A click on the faint light beside the card, up to 16 px from its edge, goes to the card and not to the window below. Esc would then mean Cancel, which is the safe side.
- On a laptop screen with larger letters, the card can lie over the right end of the bar and of its answer. That was so before, and the review of all screens in Phase 5 has to look at it.

## Smooth on every screen

The owner has a screen that shows more than 60 pictures a second, and the opening of the bar looked as if it had 30. Since version 0.4.1, whatever opens, closes or comes up only slides, grows or fades. The graphics card can do that alone, with every picture of the screen, whatever the page has to do meanwhile. New screens are made the same way: nothing that moves may change a width, a height or a clipped edge. A test in the browser looks at it.
