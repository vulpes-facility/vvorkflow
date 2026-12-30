//! The menu bar of macOS (`docs/architecture.md`, "Menus"): until the web
//! UI gives its menus, the default menu of Tauri with Close Window on
//! `Cmd+Shift+W`, so that `Cmd+W` reaches the web UI, which closes the
//! active tab; then the menus of the web UI.

use serde::Deserialize;
use tauri::menu::{
    AboutMetadata, HELP_SUBMENU_ID, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu,
    WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};

const CLOSE_WINDOW: &str = "close-window";

/// The event that tells the web UI the command of a chosen item.
const MENU_COMMAND: &str = "menu-command";

/// A menu of the web UI (`apps/desktop/src/shared/api/menu.ts`).
#[derive(Debug, Deserialize)]
pub struct MenuSpec {
    label: String,
    items: Vec<ItemSpec>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ItemSpec {
    Command {
        id: String,
        name: String,
        shortcut: Option<String>,
        enabled: bool,
    },
    Submenu {
        id: String,
        name: String,
        enabled: bool,
        items: Vec<ItemSpec>,
    },
    Edit {
        action: EditAction,
    },
    System {
        item: SystemItem,
    },
    Separator,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum EditAction {
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum SystemItem {
    About,
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    Minimize,
    Zoom,
    Fullscreen,
}

/// The accelerator of Tauri for a shortcut of the web UI, such as
/// `CmdOrCtrl+Shift+T` for `mod+shift+t`. The key `Plus` of the web UI is the
/// character `+`, which is Shift and `=` on the keyboard of the accelerators,
/// and the characters `~` and `_`, which a key with Shift prints, are the
/// keys of the backquote and of `-`. The web UI sends no chord.
fn accelerator(shortcut: &str) -> String {
    let mut parts: Vec<String> = shortcut
        .split('+')
        .map(|part| match part {
            "mod" => "CmdOrCtrl".to_owned(),
            "cmd" => "Cmd".to_owned(),
            "shift" => "Shift".to_owned(),
            "alt" => "Alt".to_owned(),
            "ctrl" => "Ctrl".to_owned(),
            "," => "Comma".to_owned(),
            "=" => "Equal".to_owned(),
            "-" | "_" => "Minus".to_owned(),
            "`" | "~" => "Backquote".to_owned(),
            "\\" => "Backslash".to_owned(),
            "Plus" => "Equal".to_owned(),
            key => key.to_uppercase(),
        })
        .collect();
    if shortcut.ends_with("+Plus") && !shortcut.contains("shift+") {
        parts.insert(parts.len() - 1, "Shift".to_owned());
    }
    parts.join("+")
}

fn about_metadata<R: Runtime>(app: &AppHandle<R>) -> AboutMetadata<'static> {
    let info = app.package_info();
    let config = app.config();
    AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config
            .bundle
            .publisher
            .clone()
            .map(|publisher| vec![publisher]),
        ..Default::default()
    }
}

fn quit_item<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<MenuItem<R>> {
    MenuItem::with_id(
        app,
        "quit-app",
        format!("Quit {}", app.package_info().name),
        true,
        Some("CmdOrCtrl+Q"),
    )
}

/// Bound the nesting from the web UI before constructing native items.
/// The top-level menu (for example File) has depth zero.
fn check_depth(items: &[ItemSpec], depth: usize) -> std::io::Result<()> {
    if depth > 4 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "A menu can have at most four levels of submenus.",
        ));
    }
    for item in items {
        if let ItemSpec::Submenu { items, .. } = item {
            check_depth(items, depth + 1)?;
        }
    }
    Ok(())
}

fn append_items<R: Runtime>(
    app: &AppHandle<R>,
    submenu: &Submenu<R>,
    items: &[ItemSpec],
) -> tauri::Result<()> {
    for item in items {
        match item {
            ItemSpec::Submenu {
                id,
                name,
                enabled,
                items,
            } => {
                let child = Submenu::with_id(app, id, name, *enabled)?;
                append_items(app, &child, items)?;
                submenu.append(&child)?;
            }
            ItemSpec::Command {
                id,
                name,
                shortcut,
                enabled,
            } => submenu.append(&MenuItem::with_id(
                app,
                id,
                name,
                *enabled,
                shortcut.as_deref().map(accelerator),
            )?)?,
            ItemSpec::Edit { action } => submenu.append(&match action {
                EditAction::Undo => PredefinedMenuItem::undo(app, None)?,
                EditAction::Redo => PredefinedMenuItem::redo(app, None)?,
                EditAction::Cut => PredefinedMenuItem::cut(app, None)?,
                EditAction::Copy => PredefinedMenuItem::copy(app, None)?,
                EditAction::Paste => PredefinedMenuItem::paste(app, None)?,
                EditAction::SelectAll => PredefinedMenuItem::select_all(app, None)?,
            })?,
            // Quit must pass through the same workspace checkpoint as Close Window.
            ItemSpec::System {
                item: SystemItem::Quit,
            } => submenu.append(&quit_item(app)?)?,
            ItemSpec::System { item } => submenu.append(&match item {
                SystemItem::About => {
                    PredefinedMenuItem::about(app, None, Some(about_metadata(app)))?
                }
                SystemItem::Services => PredefinedMenuItem::services(app, None)?,
                SystemItem::Hide => PredefinedMenuItem::hide(app, None)?,
                SystemItem::HideOthers => PredefinedMenuItem::hide_others(app, None)?,
                SystemItem::ShowAll => PredefinedMenuItem::show_all(app, None)?,
                SystemItem::Quit => unreachable!(),
                SystemItem::Minimize => PredefinedMenuItem::minimize(app, None)?,
                SystemItem::Zoom => PredefinedMenuItem::maximize(app, None)?,
                SystemItem::Fullscreen => PredefinedMenuItem::fullscreen(app, None)?,
            })?,
            ItemSpec::Separator => submenu.append(&PredefinedMenuItem::separator(app)?)?,
        }
    }
    Ok(())
}

/// The menu bar of the menus of the web UI.
pub fn from_specs<R: Runtime>(app: &AppHandle<R>, menus: &[MenuSpec]) -> tauri::Result<Menu<R>> {
    let bar = Menu::new(app)?;
    for spec in menus {
        let submenu = match spec.label.as_str() {
            "Window" => Submenu::with_id(app, WINDOW_SUBMENU_ID, &spec.label, true)?,
            "Help" => Submenu::with_id(app, HELP_SUBMENU_ID, &spec.label, true)?,
            _ => Submenu::new(app, &spec.label, true)?,
        };
        check_depth(&spec.items, 0)?;
        append_items(app, &submenu, &spec.items)?;
        bar.append(&submenu)?;
    }
    Ok(bar)
}

/// The menu bar of the app until the web UI gives its menus.
#[cfg(target_os = "macos")]
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let info = app.package_info();
    let about = about_metadata(app);
    let close_window = || {
        MenuItem::with_id(
            app,
            CLOSE_WINDOW,
            "Close Window",
            true,
            Some("CmdOrCtrl+Shift+W"),
        )
    };
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                info.name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(app, None, Some(about))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::services(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &quit_item(app)?,
                ],
            )?,
            &Submenu::with_items(app, "File", true, &[&close_window()?])?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[&PredefinedMenuItem::fullscreen(app, None)?],
            )?,
            &Submenu::with_id_and_items(
                app,
                WINDOW_SUBMENU_ID,
                "Window",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &close_window()?,
                ],
            )?,
            &Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[])?,
        ],
    )
}

/// Closes the focused window for Close Window, through its close request,
/// which asks first about unsaved edits, quits the app for Quit, does the
/// actions of the tray, and tells the web UI each other command.
pub fn on_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    if id == "quit-app" {
        super::tray::quit(app);
    } else if id == CLOSE_WINDOW {
        if let Some(window) = app.get_focused_window() {
            let _ = window.close();
        }
    } else if !super::tray::on_menu(app, id)
        && let Some(window) = app.get_focused_window()
    {
        let _ = app.emit_to(window.label(), MENU_COMMAND, id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shortcut_of_the_web_ui_is_an_accelerator_of_tauri() {
        assert_eq!(accelerator("mod+shift+t"), "CmdOrCtrl+Shift+T");
        assert_eq!(accelerator("mod+,"), "CmdOrCtrl+Comma");
        assert_eq!(accelerator("mod+w"), "CmdOrCtrl+W");
        assert_eq!(accelerator("cmd+="), "Cmd+Equal");
        assert_eq!(accelerator("cmd+Plus"), "Cmd+Shift+Equal");
        assert_eq!(accelerator("cmd+shift+Plus"), "Cmd+Shift+Equal");
        assert_eq!(accelerator("cmd+-"), "Cmd+Minus");
        assert_eq!(accelerator("cmd+0"), "Cmd+0");
    }

    /// Tauri drops an accelerator that muda cannot parse, with no error.
    #[test]
    fn the_menu_accelerators_parse() {
        use muda::accelerator::{Accelerator, Code, Modifiers};
        let parse = |shortcut: &str| accelerator(shortcut).parse::<Accelerator>().unwrap();
        let cases = [
            ("cmd+=", Modifiers::META, Code::Equal),
            ("cmd+Plus", Modifiers::META | Modifiers::SHIFT, Code::Equal),
            (
                "cmd+shift+Plus",
                Modifiers::META | Modifiers::SHIFT,
                Code::Equal,
            ),
            ("cmd+-", Modifiers::META, Code::Minus),
            ("cmd+0", Modifiers::META, Code::Digit0),
            ("cmd+k", Modifiers::META, Code::KeyK),
            (
                "ctrl+shift+k",
                Modifiers::CONTROL | Modifiers::SHIFT,
                Code::KeyK,
            ),
            ("mod+shift+t", Modifiers::empty(), Code::KeyT),
            (
                "mod+shift+v",
                muda::accelerator::CMD_OR_CTRL | Modifiers::SHIFT,
                Code::KeyV,
            ),
            (
                "ctrl+shift+~",
                Modifiers::CONTROL | Modifiers::SHIFT,
                Code::Backquote,
            ),
            (
                "ctrl+shift+_",
                Modifiers::CONTROL | Modifiers::SHIFT,
                Code::Minus,
            ),
            ("ctrl+-", Modifiers::CONTROL, Code::Minus),
            ("mod+\\", Modifiers::empty(), Code::Backslash),
            ("ctrl+r", Modifiers::CONTROL, Code::KeyR),
            ("mod+1", Modifiers::empty(), Code::Digit1),
        ];
        for (shortcut, modifiers, code) in cases {
            let parsed = parse(shortcut);
            assert_eq!(parsed.key(), code, "{shortcut}");
            if !modifiers.is_empty() {
                assert_eq!(parsed.modifiers(), modifiers, "{shortcut}");
            }
        }
    }

    #[test]
    fn open_recent_keeps_the_command_id_and_the_shortcut_of_more() {
        let menu: MenuSpec = serde_json::from_str(r#"{"label":"File","items":[
            {"kind":"submenu","id":"open-recent","name":"Open Recent","enabled":true,"items":[
                {"kind":"command","id":"open-recent:0","name":"Notes","enabled":false},
                {"kind":"separator"},
                {"kind":"command","id":"switch-workspace","name":"More…","enabled":true,"shortcut":"ctrl+r"}
            ]}
        ]}"#).unwrap();
        check_depth(&menu.items, 0).unwrap();
        let ItemSpec::Submenu {
            items,
            enabled: true,
            ..
        } = &menu.items[0]
        else {
            panic!("expected a submenu")
        };
        assert!(
            matches!(&items[0], ItemSpec::Command{id,enabled:false,..} if id == "open-recent:0")
        );
        assert!(matches!(&items[1], ItemSpec::Separator));
        assert!(
            matches!(&items[2], ItemSpec::Command{id,shortcut:Some(key),..} if id == "switch-workspace" && accelerator(key) == "Ctrl+R")
        );
    }

    #[test]
    fn four_submenus_are_allowed_but_a_fifth_is_refused() {
        let mut items = vec![ItemSpec::Separator];
        for level in 1..=5 {
            items = vec![ItemSpec::Submenu {
                id: level.to_string(),
                name: "Nested".to_owned(),
                enabled: true,
                items,
            }];
            assert_eq!(check_depth(&items, 0).is_ok(), level <= 4);
        }
    }

    #[test]
    fn the_menus_of_the_web_ui_parse() {
        let menus: Vec<MenuSpec> = serde_json::from_str(
            r#"[{"label":"File","items":[
                {"kind":"command","id":"save","name":"Save","shortcut":"mod+s","enabled":false},
                {"kind":"separator"},
                {"kind":"edit","action":"selectAll","name":"Select all"},
                {"kind":"system","item":"hideOthers"}
            ]}]"#,
        )
        .unwrap();
        assert_eq!(menus[0].items.len(), 4);
        assert!(matches!(
            &menus[0].items[0],
            ItemSpec::Command { enabled: false, .. }
        ));
    }
}
