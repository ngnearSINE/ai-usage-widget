# Changelog

What's new in each version of AI Usage Widget. When the app is set to English, these notes appear in the About & updates window, and they're added below the Korean notes on the GitHub Releases page.

Korean notes: [CHANGELOG.md](CHANGELOG.md)

## 1.9.0

- **See which account to use now**: accounts of the same service sit side by side, and the best one to use now is marked **Pick**. A card that has run out shows when it refills and a button that opens the account to continue with. Turn this off under **Multiple accounts** in Settings → Display.
- **Find a command (Ctrl+K) and Show shortcuts (?)**: type the name of a service, design or setting to run it right away. You can switch themes here too.
- **Hold Ctrl and drag a corner to change the scale**: text and cards grow and shrink with the window or widget, from 80 to 150%.
- **Hide emails**: shortens emails and account names on cards, the tray and notifications while you share your screen. It's under **Multiple accounts** in Settings → Display.
- **Clearer reset times**: the actual time and the time left are shown together, like "today 15:00 · in 3h".
- **Light theme by default**: new installs start in the light theme. If you already use the app, your theme stays as it is. The dark theme is now a neutral gray without the blue tint.
- **Tidier settings**: there is a new menu on the left. **Language** moved to the **General** tab, and removing a service can be reversed with **Undo**.
- **Small cards are easier to read**: numbers no longer get cut off on very small cards, and a card tells you when a limit it can't show is running low.
- **Moving and paging cards**: dragging a card previews where it will land. When cards take several pages, turn them with the mouse wheel or PageUp/PageDown, and pick cards with Tab and Enter.
- **Usage statistics**: larger text and scales that are easier to read.
- **Readable taskbar dock**: fixed text on the dock being nearly invisible in the light theme. The dock now follows how light or dark your taskbar is.
- **Services stay connected**: fixed the Gemini CLI card disappearing every time the app restarted, a frozen Codex connection not recovering until the app was restarted, and a CLI possibly being signed out when renewed sign-in information couldn't be written to its file.
- Fixed a card saying both limits were fine while one was running low.
- Fixed the statistics window showing only its top part when maximized, a hidden widget still receiving clicks, and one failed attempt to dock switching your setting to window mode.
- **Lighter**: apps started with another data folder are looked for every 15 minutes instead of 2. To add one right away, use **Add an account from a folder** in Settings → Services. Reading a large Cursor state file no longer makes the app stutter.
- **Safer View as web page**: folder paths on this PC and emails are no longer sent, and sign-in is paused for a while after several wrong passwords.

## 1.8.1

- **Ubuntu (Linux) files are included again**: in 1.8.0 a build-time test failed only on Linux, so only the Windows files were published. This version has both Windows and Ubuntu files. Features are the same as 1.8.0 (automatic discovery of Claude and Cursor profiles started with another data folder, adding an account from a folder, multiple Cursor accounts, double-click the tray icon to find the window, and more — see 1.8.0 below).
- Data folders read from command lines are now recognized the same way for Windows and Unix paths, whatever the operating system.

## 1.8.0

- **Apps started with extra accounts are found automatically**: if you run the Claude desktop app or Cursor with a separate data folder (`--user-data-dir`) per account, those profiles show up as cards with nothing to set up. Same-name folders next to the default one (such as `Claude-Account2`) are found right away; a profile elsewhere is found within 2 minutes while the app runs with it, and stays checked after the app closes. Profiles are recognized by the sign-in inside the folder, not its name, so profiles made by any launcher or shortcut work. The same account shares one card.
- **Multiple Cursor accounts**: Cursor gets a card per signed-in user across its profiles (when you use a Cursor card).
- **Add an account from a folder**: under Settings → Services → **Add an account from a folder**, choose a folder and the app works out whether it's an app profile, a parent folder holding several profiles, or another Codex·Grok·Claude Code login folder, and adds it the right way. A parent folder keeps being checked, so profiles added later are found too.
- **Managing app profile folders**: the collapsed **App profile folders** section in Settings → Services shows the profiles found and where, with a switch per profile, removing folders you added, and **Deep search** to scan your whole user folder.
- **Double-click the tray icon to find the window**: it shows the window (the dock in dock mode) and the whole window flashes softly once. A hidden window comes back too. Turn it off with **Show where the window is on tray double-click** under Settings → Display → Window.
- **Lighter Cursor checks**: Cursor's state file, which can be hundreds of MB, is only read again when it changes.

## 1.7.1

- **Stays on top of full-screen apps**: with Always on top turned on, the window no longer slips behind another app's full-screen view such as a video or game. If a full-screen app covers it, it comes straight back to the front without taking focus from that app. It doesn't cover Windows screens such as Start or Task View. (Games running in exclusive full-screen mode take over the display, so no window can appear above them.)
- **Turning off Always on top takes effect right away**: fixed a case where it could briefly act as if it were still on just after you turned it off.

## 1.7.0

- **English support**: the app now comes in English. On first launch it starts in English unless the Windows display language is Korean (on Linux it follows the system language). Switch anytime from **언어 / Language** in the ☰ menu, the tray menu or at the top of Settings → Display; every window changes right away, no restart needed. An English README and an English user guide (PDF) are included.
- **The window no longer disappears on its own**: it goes away only when you hide it with Hide to tray, the show/hide shortcut or the tray menu. If Windows minimizes it, it comes straight back without taking focus from what you're typing in.
- **Hiding for full-screen apps is now a setting**: hiding the window while a full-screen app is open on the same monitor is now off by default. Turn it on with **Hide while a full-screen app is open** in Settings → Display → Window.
- **Show/hide shortcut**: pressing it while the window is minimized brings it right back.
