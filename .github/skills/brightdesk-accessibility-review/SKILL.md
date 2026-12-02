---
name: brightdesk-accessibility-review
description: Use when changing or reviewing Brightdesk user interfaces, navigation, editors, forms, dialogs, controls, keyboard behaviour, or visual presentation.
---

# Brightdesk interface accessibility review

Use WCAG 2.2 AA as the target for customer-facing interfaces, while following the target repository's framework and platform guidance. Check desktop and platform-specific requirements; do not add a mobile experience where the repository's approved scope is desktop-only.

## Keyboard and focus

- Every action should be usable by keyboard, in a logical order, without a keyboard trap.
- Focus must be real, visible, and follow the active control or region. Do not rely on a painted highlight that assistive technology cannot follow.
- Dialogs and menus should receive focus correctly, close predictably, and return focus to the invoking control.
- Drag-only actions should have a non-drag alternative unless dragging is the essential purpose.

## Names and feedback

- Every control should expose an accurate role, accessible name, state, and value.
- The accessible name should agree with the visible label and should not rely on colour or icon shape alone.
- State changes, save results, errors, and completed operations that occur away from focus should be announced in a way assistive technology can receive.
- Editable pages, grids, canvases, and other drawn surfaces need an accessible representation of their content and editing state.

## Visual access

- Aim for at least 4.5:1 contrast for normal text and 3:1 for controls and focus indicators.
- Do not use colour as the only way to communicate status or meaning.
- Check light and dark themes, visible focus, text sizing, reduced motion, and usable target sizes.

## Evidence

For a meaningful UI change, check keyboard operation and the platform accessibility tree. Where the change affects screen-reader behaviour, focus management, announcements, or editable surfaces, use an appropriate platform-level check or human assistive-technology test. A screenshot or a syntactically valid accessibility tree alone does not prove that the feature works with a screen reader.

Record what was actually checked and what still needs a human test. Do not claim full accessibility conformance from a partial review.
