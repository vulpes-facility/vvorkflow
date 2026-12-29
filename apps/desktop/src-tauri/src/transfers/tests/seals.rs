//! Hold each origin check on its blocking worker and let the test
//! release the workers in a specific order.

use super::*;
use std::collections::HashMap;
use std::sync::mpsc;
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

type Decision = mpsc::Sender<bool>;
type Marks = UnboundedReceiver<(String, Decision)>;

fn hold_marks() -> (impl Provenance, Marks) {
    let (tx, rx) = unbounded_channel();
    let mark = move |path: &Path| {
        let name = fs::read_to_string(path).unwrap();
        let (release, wait) = mpsc::channel();
        tx.send((name.clone(), release)).expect("mark receiver");
        match wait.recv_timeout(LIMIT) {
            Ok(true) => Ok(()),
            _ => Err(format!("Failed to mark {name}.")),
        }
    };
    (mark, rx)
}

async fn group(marks: &mut Marks, names: &[&str]) -> HashMap<String, Decision> {
    let mut waiting = HashMap::new();
    for _ in names {
        let (name, release) = timeout(LIMIT, marks.recv())
            .await
            .expect("marks must overlap")
            .unwrap();
        assert!(names.contains(&name.as_str()), "unexpected mark for {name}");
        assert!(waiting.insert(name, release).is_none());
    }
    waiting
}

#[tokio::test]
async fn small_checks_overlap_but_publication_and_failures_follow_selection_order() {
    let test = Test::new().await;
    let names = ["z", "y", "b", "a", "last"];
    for name in names {
        fs::write(test.folder.join(name), name).unwrap();
    }
    let (mark, mut marks) = hold_marks();
    let picker = |_: Picker| vec![test.local.clone()];
    let (report, ()) = tokio::join!(test.start(test.download(&names), &picker, mark), async {
        let checks = group(&mut marks, &names[..SMALL_SEALS]).await;
        checks["a"].send(true).unwrap();
        checks["b"].send(false).unwrap();
        checks["y"].send(false).unwrap();
        assert!(!test.local.join("a").exists());
        checks["z"].send(true).unwrap();
        let last = group(&mut marks, &["last"]).await;
        assert_eq!(fs::read(test.local.join("z")).unwrap(), b"z");
        assert_eq!(fs::read(test.local.join("a")).unwrap(), b"a");
        last["last"].send(true).unwrap();
    });
    assert_eq!(
        (report.files, report.failed, report.skipped),
        (3, 2, 0),
        "{report:?}"
    );
    assert_eq!(
        report
            .issues
            .iter()
            .map(|i| i.path.as_str())
            .collect::<Vec<_>>(),
        ["y", "b"]
    );
    for issue in report.issues {
        assert!(
            issue
                .reason
                .contains(&format!("Failed to mark {}.", issue.path))
        );
        assert!(!test.local.join(issue.path).exists());
    }
    assert_eq!(fs::read(test.local.join("last")).unwrap(), b"last");
    test.released().await;
}

#[tokio::test]
async fn cancel_or_disconnect_during_a_group_keeps_only_published_files() {
    for disconnect in [false, true] {
        let test = Test::new().await;
        let names = ["a", "b", "c", "d", "e", "f", "g", "h", "last"];
        for name in names {
            fs::write(test.folder.join(name), name).unwrap();
        }
        let (mark, mut marks) = hold_marks();
        let picker = |_: Picker| vec![test.local.clone()];
        let (report, waiting) =
            tokio::join!(test.start(test.download(&names), &picker, mark), async {
                let first = group(&mut marks, &names[..SMALL_SEALS]).await;
                for release in first.into_values() {
                    release.send(true).unwrap();
                }
                let active = group(&mut marks, &names[SMALL_SEALS..2 * SMALL_SEALS]).await;
                if disconnect {
                    test.client.set_remote_enabled(false).await;
                } else {
                    let jobs = &test.owner.0;
                    jobs.cancel(&jobs.snapshot().unwrap().id);
                }
                active
            });
        // Already running system calls can return after the job has stopped.
        for release in waiting.into_values() {
            release.send(true).unwrap();
        }
        assert_eq!(report.cancelled, !disconnect, "{report:?}");
        assert_eq!(report.error.is_some(), disconnect, "{report:?}");
        assert_eq!(
            (report.files, report.failed, report.skipped),
            (SMALL_SEALS, 0, 0),
            "{report:?}"
        );
        if disconnect {
            assert!(test.client.transfer_target().await.is_err());
            test.stages_released().await;
        } else {
            test.released().await;
        }
        assert!(timeout(LIMIT, marks.recv()).await.unwrap().is_none());
        for (index, name) in names.into_iter().enumerate() {
            assert_eq!(test.local.join(name).exists(), index < SMALL_SEALS);
        }
        assert_eq!(fs::read_dir(&test.local).unwrap().count(), SMALL_SEALS);
    }
}

#[tokio::test]
async fn two_sealed_files_with_one_name_publish_in_order_and_reuse_the_second_mark() {
    let test = Test::new().await;
    for dir in ["first", "second"] {
        fs::create_dir(test.folder.join(dir)).unwrap();
        fs::write(test.folder.join(dir).join("same"), dir).unwrap();
    }
    let (mark, mut marks) = hold_marks();
    let picker = |_: Picker| vec![test.local.clone()];
    let (report, ()) = tokio::join!(
        test.start(test.download(&["first/same", "second/same"]), &picker, mark),
        async {
            let checks = group(&mut marks, &["first", "second"]).await;
            checks["second"].send(true).unwrap();
            checks["first"].send(true).unwrap();
            let state = test.question().await;
            assert_eq!(state.question.unwrap().name, "same");
            assert_eq!(fs::read(test.local.join("same")).unwrap(), b"first");
            test.answer(Answer::Rename {
                name: "other".into(),
            })
            .await;
        }
    );
    assert_eq!(
        (report.files, report.failed, report.skipped),
        (2, 0, 0),
        "{report:?}"
    );
    assert_eq!(fs::read(test.local.join("other")).unwrap(), b"second");
    assert!(timeout(LIMIT, marks.recv()).await.unwrap().is_none());
    test.released().await;
}
