use crate::{GitError, GitResult};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{self, Read};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct RemoteCancellation {
    requested: AtomicBool,
    finished: AtomicBool,
}

impl RemoteCancellation {
    pub fn is_requested(&self) -> bool {
        self.requested.load(Ordering::SeqCst)
    }
    pub fn check(&self) -> GitResult<()> {
        if self.is_requested() {
            Err(GitError::Cancelled)
        } else {
            Ok(())
        }
    }
    pub fn request(&self) -> bool {
        if self.finished.load(Ordering::SeqCst) {
            return false;
        }
        self.requested.store(true, Ordering::SeqCst);
        true
    }
}

type OperationKey = (String, String);
static OPERATIONS: OnceLock<Mutex<HashMap<OperationKey, Arc<RemoteCancellation>>>> =
    OnceLock::new();

fn operations() -> &'static Mutex<HashMap<OperationKey, Arc<RemoteCancellation>>> {
    OPERATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Registration precedes credential lookup, and is removed even on errors/panics.
pub struct RemoteOperation {
    key: OperationKey,
    pub cancellation: Arc<RemoteCancellation>,
}

impl RemoteOperation {
    pub fn register(repo_path: String, operation_id: String) -> GitResult<Self> {
        let key = (repo_path, operation_id);
        let mut active = operations().lock().unwrap();
        if active.contains_key(&key) {
            return Err(GitError::Invalid("operation already running".into()));
        }
        let cancellation = Arc::new(RemoteCancellation::default());
        active.insert(key.clone(), cancellation.clone());
        Ok(Self { key, cancellation })
    }
}

impl Drop for RemoteOperation {
    fn drop(&mut self) {
        self.cancellation.finished.store(true, Ordering::SeqCst);
        operations().lock().unwrap().remove(&self.key);
    }
}

pub fn cancel_operation(repo_path: &str, operation_id: &str) -> bool {
    operations()
        .lock()
        .unwrap()
        .get(&(repo_path.to_string(), operation_id.to_string()))
        .is_some_and(|operation| operation.request())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteStage {
    Connecting,
    CountingObjects,
    CompressingObjects,
    WritingObjects,
    ProcessingRemote,
    ReceivingObjects,
    UnpackingObjects,
    IndexingObjects,
    ResolvingDeltas,
    UpdatingRefs,
    UpdatingFiles,
    Merging,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RemoteProgress {
    pub stage: RemoteStage,
    pub current: usize,
    pub total: usize,
    /// Percentage of the current stage; unknown while connecting/merging.
    pub percentage: Option<usize>,
    pub bytes: usize,
}

pub(crate) struct ProgressReporter {
    callback: Box<dyn FnMut(RemoteProgress) + Send>,
    last: Option<RemoteProgress>,
    last_emit: Instant,
}

impl ProgressReporter {
    pub(crate) fn new(callback: impl FnMut(RemoteProgress) + Send + 'static) -> Self {
        Self {
            callback: Box::new(callback),
            last: None,
            last_emit: Instant::now(),
        }
    }

    pub(crate) fn emit(&mut self, stage: RemoteStage, current: usize, total: usize, bytes: usize) {
        let progress = RemoteProgress {
            stage,
            current,
            total,
            bytes,
            percentage: (total > 0)
                .then(|| ((current as u128 * 100) / total as u128).min(100) as usize),
        };
        if self.last.as_ref() == Some(&progress) {
            return;
        }
        let stage_changed = self.last.as_ref().map_or(true, |last| last.stage != stage);
        let completed = progress.percentage == Some(100)
            && self
                .last
                .as_ref()
                .map_or(true, |last| last.percentage != Some(100));
        // Git can report thousands of objects per second. Limit IPC/UI updates.
        if stage_changed || completed || self.last_emit.elapsed() >= Duration::from_millis(100) {
            self.last = Some(progress.clone());
            self.last_emit = Instant::now();
            (self.callback)(progress);
        }
    }

    pub(crate) fn record(&mut self, record: &[u8]) {
        let text = String::from_utf8_lossy(record);
        if text.starts_with("Total ") {
            self.emit(RemoteStage::ProcessingRemote, 0, 0, 0);
        } else if text.starts_with("From ") {
            self.emit(RemoteStage::UpdatingRefs, 0, 0, 0);
        } else if text.starts_with("Updating ")
            || text.starts_with("Fast-forward")
            || text.starts_with("Merge made by ")
        {
            self.emit(RemoteStage::Merging, 0, 0, 0);
        }
        if let Some(progress) = parse_progress(&text) {
            self.emit(
                progress.stage,
                progress.current,
                progress.total,
                progress.bytes,
            );
        }
    }

    pub(crate) fn transfer(&mut self, stats: &git2::Progress<'_>) {
        if stats.received_objects() < stats.total_objects() {
            self.emit(
                RemoteStage::ReceivingObjects,
                stats.received_objects(),
                stats.total_objects(),
                stats.received_bytes(),
            );
        } else if stats.indexed_deltas() < stats.total_deltas() {
            self.emit(
                RemoteStage::ResolvingDeltas,
                stats.indexed_deltas(),
                stats.total_deltas(),
                stats.received_bytes(),
            );
        } else {
            self.emit(
                RemoteStage::IndexingObjects,
                stats.indexed_objects(),
                stats.total_objects(),
                stats.received_bytes(),
            );
        }
    }
}

fn parse_progress(line: &str) -> Option<RemoteProgress> {
    let stages = [
        ("Counting objects:", RemoteStage::CountingObjects),
        ("Compressing objects:", RemoteStage::CompressingObjects),
        ("Writing objects:", RemoteStage::WritingObjects),
        ("Receiving objects:", RemoteStage::ReceivingObjects),
        ("Unpacking objects:", RemoteStage::UnpackingObjects),
        ("Indexing objects:", RemoteStage::IndexingObjects),
        ("Resolving deltas:", RemoteStage::ResolvingDeltas),
        ("Updating files:", RemoteStage::UpdatingFiles),
    ];
    for (label, stage) in stages {
        if let Some((_, tail)) = line.split_once(label) {
            let (_, counts) = tail.split_once('(')?;
            let (counts, _) = counts.split_once(')')?;
            let (current, total) = counts.split_once('/')?;
            let current: usize = current.trim().parse().ok()?;
            let total: usize = total.trim().parse().ok()?;
            if total == 0 || current > total {
                return None;
            }
            return Some(RemoteProgress {
                stage,
                current,
                total,
                percentage: Some(((current as u128 * 100) / total as u128) as usize),
                bytes: 0,
            });
        }
    }
    None
}

/// Git uses both CR and LF for progress. Bound each record and retained output.
fn read_records(mut reader: impl Read, mut on_record: impl FnMut(&[u8])) -> io::Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut record = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let count = reader.read(&mut chunk)?;
        if count == 0 {
            break;
        }
        output.extend_from_slice(&chunk[..count]);
        if output.len() > 65536 {
            output.drain(..output.len() - 65536);
        }
        for &byte in &chunk[..count] {
            if byte == b'\r' || byte == b'\n' {
                if !record.is_empty() {
                    on_record(&record);
                    record.clear();
                }
            } else if record.len() < 16384 {
                record.push(byte);
            }
        }
    }
    if !record.is_empty() {
        on_record(&record);
    }
    Ok(output)
}

pub(crate) fn run_git_with_progress(
    cmd: &mut Command,
    progress: Arc<Mutex<ProgressReporter>>,
    cancellation: Arc<RemoteCancellation>,
) -> GitResult<Output> {
    cancellation.check()?;
    // Machine-readable English progress, independent of the user's Git locale.
    cmd.env("LC_ALL", "C").env("LANG", "C");
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    // Drain both pipes concurrently so a large pull diffstat cannot deadlock Git.
    let stdout_progress = progress.clone();
    let stdout_reader = std::thread::spawn(move || {
        read_records(stdout, |record| {
            stdout_progress.lock().unwrap().record(record)
        })
    });
    let stderr_reader = std::thread::spawn(move || {
        read_records(stderr, |record| progress.lock().unwrap().record(record))
    });
    let mut cancelled = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Err(error) => break Err(error),
            Ok(None) => {}
        }
        if cancellation.is_requested() {
            cancelled = true;
            // The Child handle stays owned here: never kill a stored/reused PID.
            #[cfg(windows)]
            let _ = crate::silent_command("taskkill")
                .args(["/F", "/T", "/PID", &child.id().to_string()])
                .output();
            #[cfg(unix)]
            let _ = crate::silent_command("kill")
                .args(["-KILL", "--", &format!("-{}", child.id())])
                .output();
            let _ = child.kill();
            break child.wait();
        }
        std::thread::sleep(Duration::from_millis(30));
    };
    let stdout = stdout_reader
        .join()
        .map_err(|_| io::Error::other("Git output reader panicked"))?;
    let stderr = stderr_reader
        .join()
        .map_err(|_| io::Error::other("Git progress reader panicked"))?;
    if cancelled {
        return Err(GitError::Cancelled);
    }
    Ok(Output {
        status: status?,
        stdout: stdout?,
        stderr: stderr?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_is_scoped_and_registration_is_removed_on_drop() {
        let operation = RemoteOperation::register("repo-a".into(), "test-cancel-a".into()).unwrap();
        let other = RemoteOperation::register("repo-b".into(), "test-cancel-b".into()).unwrap();
        assert!(!cancel_operation("repo-b", "test-cancel-a"));
        assert!(cancel_operation("repo-a", "test-cancel-a"));
        assert!(operation.cancellation.is_requested());
        assert!(!other.cancellation.is_requested());
        assert!(RemoteOperation::register("repo-a".into(), "test-cancel-a".into()).is_err());
        let token = operation.cancellation.clone();
        drop(operation);
        assert!(!cancel_operation("repo-a", "test-cancel-a"));
        assert!(!token.request());
    }

    #[test]
    fn parses_real_git_stages_and_rejects_unrelated_or_invalid_output() {
        let p = parse_progress("remote: Compressing objects:  42% (42/100), done.").unwrap();
        assert_eq!(
            (p.stage, p.percentage),
            (RemoteStage::CompressingObjects, Some(42))
        );
        let p = parse_progress("Receiving objects: 100% (2456/2456), 12.3 MiB | 2.0 MiB/s, done.")
            .unwrap();
        assert_eq!((p.current, p.total), (2456, 2456));
        assert_eq!(
            parse_progress("Resolving deltas: 50% (1/2)")
                .unwrap()
                .percentage,
            Some(50)
        );
        assert_eq!(
            parse_progress("Updating files: 10% (1/10)").unwrap().stage,
            RemoteStage::UpdatingFiles
        );
        for line in [
            "fatal: authentication failed",
            "Receiving objects: (2/0)",
            "Receiving objects: (3/2)",
            "remote: hello (1/2)",
        ] {
            assert!(parse_progress(line).is_none());
        }
    }

    #[test]
    fn reads_cr_lf_and_final_record_with_bounded_buffers() {
        let mut records = Vec::new();
        read_records(&b"first\rsecond\r\nthird\nlast"[..], |r| {
            records.push(r.to_vec())
        })
        .unwrap();
        assert_eq!(
            records,
            [
                b"first".to_vec(),
                b"second".to_vec(),
                b"third".to_vec(),
                b"last".to_vec()
            ]
        );
        let output = read_records(&vec![b'x'; 100000][..], |r| assert!(r.len() <= 16384)).unwrap();
        assert_eq!(output.len(), 65536);
    }

    #[test]
    fn throttles_object_updates_but_keeps_stage_changes_and_completion() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let mut reporter = ProgressReporter::new(move |p| sink.lock().unwrap().push(p));
        reporter.emit(RemoteStage::Connecting, 0, 0, 0);
        for i in 0..10000 {
            reporter.emit(RemoteStage::ReceivingObjects, i, 10000, 0);
        }
        reporter.emit(RemoteStage::ReceivingObjects, 10000, 10000, 0);
        reporter.emit(RemoteStage::ResolvingDeltas, 0, 10, 0);
        let events = events.lock().unwrap();
        assert!(events.len() < 20);
        assert_eq!(events[0].percentage, None);
        assert!(events.iter().any(|p| p.percentage == Some(100)));
        assert_eq!(events.last().unwrap().stage, RemoteStage::ResolvingDeltas);
    }
}
