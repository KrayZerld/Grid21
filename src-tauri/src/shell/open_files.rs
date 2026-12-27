use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

const BATCH_LIMIT: usize = 20;
const QUEUE_LIMIT: usize = 100;

fn key(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}

// Lexical normalization only. Never touch the filesystem in the instance callback.
fn parse(
    args: impl IntoIterator<Item = impl AsRef<OsStr>>,
    cwd: &Path,
    is_allowed_ext: fn(&str) -> bool,
) -> Vec<String> {
    let mut paths = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut literal = false;
    for arg in args.into_iter().skip(1) {
        let Some(arg) = arg.as_ref().to_str() else {
            continue;
        };
        if !literal && arg.starts_with('-') {
            literal = arg == "--";
            continue;
        }
        if arg.is_empty() {
            continue;
        }
        let joined = cwd.join(arg);
        if !joined.is_absolute() {
            continue;
        }
        let mut path = PathBuf::new();
        for part in joined.components() {
            match part {
                Component::CurDir => (),
                Component::ParentDir => {
                    path.pop();
                }
                _ => path.push(part),
            }
        }
        if !path
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(is_allowed_ext)
        {
            continue;
        }
        if let Some(s) = path.to_str() {
            if seen.insert(key(s)) {
                paths.push(s.to_owned());
            }
        }
        if paths.len() == BATCH_LIMIT {
            break;
        }
    }
    paths
}

pub struct PendingOpenFiles {
    queue: Mutex<Vec<String>>,
    is_allowed_ext: fn(&str) -> bool,
}

impl PendingOpenFiles {
    pub fn new(is_allowed_ext: fn(&str) -> bool) -> Self {
        Self {
            queue: Mutex::new(Vec::new()),
            is_allowed_ext,
        }
    }

    pub fn enqueue(&self, args: impl IntoIterator<Item = impl AsRef<OsStr>>, cwd: &Path) {
        let batch = parse(args, cwd, self.is_allowed_ext);
        let mut queue = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        let mut seen: std::collections::HashSet<_> = queue.iter().map(|p| key(p)).collect();
        for path in batch {
            if queue.len() == QUEUE_LIMIT {
                break;
            }
            if seen.insert(key(&path)) {
                queue.push(path);
            }
        }
    }

    pub fn take(&self) -> Vec<String> {
        let mut paths = std::mem::take(&mut *self.queue.lock().unwrap_or_else(|e| e.into_inner()));
        paths.retain(|path| Path::new(path).is_file());
        paths
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_allowed_ext(ext: &str) -> bool {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "csv" | "tsv" | "txt" | "xlsx" | "xls" | "xlsm" | "parquet"
        )
    }

    #[test]
    fn arguments_and_normalization() {
        let cwd = std::env::current_dir().unwrap();
        let files = parse(
            [
                "app.csv",
                "-no.csv",
                "",
                "x.exe",
                "a/../x.CSV",
                "./x.CSV",
                "--",
                "-ok.XlsM",
            ],
            &cwd,
            test_allowed_ext,
        );
        assert_eq!(
            files,
            [cwd.join("x.CSV"), cwd.join("-ok.XlsM")]
                .map(|p| p.into_os_string().into_string().unwrap())
        );
        #[cfg(windows)]
        assert_eq!(
            parse(["app", "Ä.csv", "ä.CSV"], &cwd, test_allowed_ext).len(),
            1
        );
    }

    #[test]
    fn bounded_fifo() {
        let cwd = std::env::current_dir().unwrap();
        let q = PendingOpenFiles::new(test_allowed_ext);
        for i in 0..7 {
            let args = (0..30).map(|j| format!("{i}-{j}.txt")).collect::<Vec<_>>();
            q.enqueue(&args, &cwd);
            q.enqueue(&args, &cwd);
            assert_eq!(q.queue.lock().unwrap().len(), ((i + 1) * 20).min(100));
        }
        assert!(q.queue.lock().unwrap()[99].ends_with("4-20.txt"));
    }

    #[test]
    fn drain_only_regular_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("数据.csv");
        std::fs::write(&file, "").unwrap();
        std::fs::create_dir(dir.path().join("folder.txt")).unwrap();
        let q = PendingOpenFiles::new(test_allowed_ext);
        q.enqueue(["app", "missing.tsv", "数据.csv", "folder.txt"], dir.path());
        assert_eq!(q.take(), [file.to_str().unwrap()]);
        assert!(q.take().is_empty());
    }
}
