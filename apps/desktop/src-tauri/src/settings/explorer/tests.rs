use super::super::SettingsFile;
use super::*;
use serde_json::{Value, json};

fn change(engine: &str, key: &str, action: Value) -> Value {
    json!({"engine": engine, "workspace": key, "repository": "repo", "action": action})
}

fn sync(paths: &[&str]) -> Value {
    json!({"kind": "sync", "paths": paths})
}

fn hide(path: &str) -> Value {
    json!({"kind":"visibility","path":path,"hidden":true})
}

fn update(file: &SettingsFile, action: Value) {
    file.update(
        json!({"explorerViews":[change("local", "folder", action)]}),
        Some("one"),
    )
    .unwrap();
}

fn rows(file: &SettingsFile) -> Vec<(String, bool)> {
    file.read()
        .explorer_views
        .pop()
        .unwrap()
        .rows
        .into_iter()
        .filter(|row| row.missing.is_none())
        .map(|row| (row.path, row.hidden))
        .collect()
}

#[test]
fn windows_merge_moves_and_visibility_and_reopen_a_folder_without_writing_a_workspace() {
    let base = tempfile::tempdir().unwrap();
    let path = base.path().join("settings.json");
    let file = SettingsFile::load(path.clone());
    update(&file, sync(&["a", "b", "c"]));
    std::thread::scope(|scope| {
        scope.spawn(|| update(&file, hide("b")));
        scope.spawn(|| update(&file, json!({"kind":"move","path":"c","target":"a","edge":"before","neighbors":["a","b","c"]})));
        scope.spawn(|| {
            file.update(json!({"editorTabSize":4}), Some("two"))
                .unwrap()
        });
    });
    update(&file, sync(&["0", "a", "c"]));
    update(&file, sync(&["0", "a", "b", "c"]));
    let again = SettingsFile::load(path);
    assert_eq!(
        rows(&again),
        [
            ("c".into(), false),
            ("a".into(), false),
            ("b".into(), true),
            ("0".into(), false)
        ]
    );
    assert_eq!(again.read().editor_tab_size, Some(4));
    assert_eq!(std::fs::read_dir(base.path()).unwrap().count(), 1);
}

#[test]
fn missing_targets_use_the_adjacent_live_rows_and_disappearing_sources_do_nothing() {
    let base = tempfile::tempdir().unwrap();
    let file = SettingsFile::load(base.path().join("settings.json"));
    update(&file, sync(&["a", "b", "c", "d"]));
    update(&file, sync(&["a", "c", "d"]));
    let move_row = |path: &str, edge: &str| {
        update(
            &file,
            json!({"kind":"move","path":path,"target":"b","edge":edge,"neighbors":["a","b","c","d"]}),
        )
    };
    move_row("d", "before");
    assert_eq!(
        rows(&file),
        [
            ("a".into(), false),
            ("d".into(), false),
            ("c".into(), false)
        ]
    );
    move_row("c", "after");
    move_row("absent", "after");
    assert_eq!(
        rows(&file),
        [
            ("a".into(), false),
            ("c".into(), false),
            ("d".into(), false)
        ]
    );
}

#[test]
fn forget_only_the_selected_scope_and_refuse_whole_view_replacements() {
    let base = tempfile::tempdir().unwrap();
    let path = base.path().join("settings.json");
    let file = SettingsFile::load(path.clone());
    let changes = [
        change("local", "folder", sync(&["a"])),
        change("pc", "folder", sync(&["a"])),
        change("local", "other", sync(&["a"])),
    ];
    file.update(json!({"explorerViews":changes}), None).unwrap();
    update(&file, hide("a"));
    let old = file.read();
    assert!(
        file.update(json!({"explorerViews":old.explorer_views}), None)
            .is_err()
    );
    assert!(file.update(json!({"explorerViews":null}), None).is_err());
    assert_eq!(file.read(), old);
    file.forget_workspace(None, "folder").unwrap();
    update(&file, hide("a"));
    assert_eq!(file.read().explorer_views.len(), 2);
    file.forget_engine("pc").unwrap();
    let settings = SettingsFile::load(path).read();
    assert_eq!(settings.explorer_views.len(), 1);
    assert_eq!(settings.explorer_views[0].workspace, "other");
    assert!(!settings.explorer_views[0].rows[0].hidden);
}

#[test]
fn evict_the_oldest_views_and_missing_paths_first() {
    let mut views = Vec::new();
    for i in 0..=MAX_VIEWS {
        apply(
            &mut views,
            json!([change("local", &i.to_string(), sync(&["a"]))]),
        )
        .unwrap();
    }
    assert_eq!(views.len(), MAX_VIEWS);
    assert_eq!(views[0].workspace, "1");
    for i in 0..=MAX_MISSING {
        views[0].sync(vec![format!("tree-{i}")]);
    }
    let rows = &views[0].rows;
    assert_eq!(rows.len(), MAX_MISSING + 1);
    assert_eq!(rows[0].path, "tree-0");
}
