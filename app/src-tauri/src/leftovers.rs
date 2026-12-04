//! Children left behind by a previous run (SIGKILL, crash) and how to reap them.
//!
//! Each supervisor records the child it spawns in `children.json` in the app
//! data dir (pid, process group, start time, exe). At startup, before any
//! supervisor looks at its port, [`reap_at_startup`] stops every recorded
//! process that is still the same process (pid, start time and exe all match),
//! so a reused pid is never touched.

use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// File name inside the app data dir.
pub const FILE_NAME: &str = "children.json";

/// How long a terminated leftover gets before SIGKILL.
pub const TERM_WAIT: Duration = Duration::from_secs(3);

/// One supervised child.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChildRecord {
    /// `bridge` or `mcp`.
    pub role: String,
    /// Process id.
    pub pid: u32,
    /// Process group, if the child leads its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pgid: Option<i32>,
    /// Field 22 of `/proc/<pid>/stat` (clock ticks since boot).
    pub start_time: u64,
    /// Target of `/proc/<pid>/exe`.
    pub exe: String,
}

/// Where the records live.
pub fn file_path(app_data: &Path) -> PathBuf {
    app_data.join(FILE_NAME)
}

/// Fields after the `comm` of a `/proc/<pid>/stat` line (state is index 0).
fn stat_tail(stat: &str) -> Option<Vec<&str>> {
    let end = stat.rfind(')')?;
    Some(stat[end + 1..].split_whitespace().collect())
}

/// Process start time (field 22), parsing from the last `)` so odd `comm`
/// values cannot shift the fields.
pub fn parse_start_time(stat: &str) -> Option<u64> {
    // Field 3 (state) is index 0, so field 22 is index 19.
    stat_tail(stat)?.get(19)?.parse().ok()
}

/// Parent pid (field 4).
pub fn parse_ppid(stat: &str) -> Option<u32> {
    stat_tail(stat)?.get(1)?.parse().ok()
}

/// Build a record for a live process by reading `/proc_root/<pid>`.
pub fn capture(role: &str, pid: u32, pgid: Option<i32>, proc_root: &Path) -> Option<ChildRecord> {
    let dir = proc_root.join(pid.to_string());
    let start_time = parse_start_time(&std::fs::read_to_string(dir.join("stat")).ok()?)?;
    let exe = std::fs::read_link(dir.join("exe")).ok()?;
    Some(ChildRecord {
        role: role.to_string(),
        pid,
        pgid,
        start_time,
        exe: exe.to_string_lossy().into_owned(),
    })
}

/// Read the records; a missing or unreadable file is an empty list.
pub fn load(path: &Path) -> Vec<ChildRecord> {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Write the records atomically with owner-only permissions.
pub fn save(path: &Path, records: &[ChildRecord]) -> io::Result<()> {
    use std::io::Write;
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(records).map_err(io::Error::other)?;
    {
        let mut f = wa_core::fsx::private_write(&tmp)?;
        f.write_all(&body)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

static FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Add (or replace, by pid) a record.
pub fn add(path: &Path, rec: ChildRecord) -> io::Result<()> {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = load(path);
    all.retain(|r| r.pid != rec.pid);
    all.push(rec);
    save(path, &all)
}

/// Drop the record for `pid`, if any.
pub fn remove(path: &Path, pid: u32) -> io::Result<()> {
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = load(path);
    let before = all.len();
    all.retain(|r| r.pid != pid);
    if all.len() == before {
        return Ok(());
    }
    save(path, &all)
}

/// How a signal is sent: `(target, group, force)`. `group` means the target
/// is a process group id; `force` means SIGKILL instead of SIGTERM.
pub type KillFn<'a> = &'a dyn Fn(i32, bool, bool);

fn proc_ppid_is_other_wa_desk(proc_root: &Path, pid: u32, own_pid: u32) -> bool {
    let Some(ppid) = std::fs::read_to_string(proc_root.join(pid.to_string()).join("stat"))
        .ok()
        .and_then(|s| parse_ppid(&s))
    else {
        return false;
    };
    if ppid == own_pid || ppid <= 1 {
        return false;
    }
    std::fs::read_link(proc_root.join(ppid.to_string()).join("exe"))
        .ok()
        .is_some_and(|p| {
            p.to_string_lossy()
                .trim_end_matches(" (deleted)")
                .ends_with("wa-desk")
        })
}

/// True if `rec` still names the very process it was recorded for.
pub fn is_same_process(rec: &ChildRecord, proc_root: &Path) -> bool {
    match capture(&rec.role, rec.pid, rec.pgid, proc_root) {
        Some(now) => now.start_time == rec.start_time && now.exe == rec.exe,
        None => false,
    }
}

/// Stop every record that is still alive and unchanged. Returns the roles
/// that were stopped. `own_pid` is this process (its children are never ours
/// to reap here).
pub fn reap(
    records: &[ChildRecord],
    proc_root: &Path,
    own_pid: u32,
    kill: KillFn<'_>,
    wait: Duration,
) -> Vec<String> {
    let mut stopped = Vec::new();
    for rec in records {
        if !is_same_process(rec, proc_root)
            || proc_ppid_is_other_wa_desk(proc_root, rec.pid, own_pid)
        {
            continue;
        }
        let (target, group) = match rec.pgid {
            Some(g) if g > 1 => (g, true),
            _ => (rec.pid as i32, false),
        };
        kill(target, group, false);
        let deadline = Instant::now() + wait;
        while is_same_process(rec, proc_root) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        if is_same_process(rec, proc_root) {
            kill(target, group, true);
        }
        tracing::info!(
            pid = rec.pid,
            "stopped leftover {} from a previous run",
            rec.role
        );
        stopped.push(rec.role.clone());
    }
    stopped
}

/// Real signal sender.
#[cfg(unix)]
pub fn real_kill(target: i32, group: bool, force: bool) {
    use nix::sys::signal::{Signal, kill, killpg};
    use nix::unistd::Pid;
    let sig = if force {
        Signal::SIGKILL
    } else {
        Signal::SIGTERM
    };
    let p = Pid::from_raw(target);
    let _ = if group { killpg(p, sig) } else { kill(p, sig) };
}

/// Reap leftovers recorded in `app_data`, then clear the file. Linux only.
pub fn reap_at_startup(app_data: &Path) {
    #[cfg(all(unix, target_os = "linux"))]
    {
        let path = file_path(app_data);
        let records = load(&path);
        if records.is_empty() {
            return;
        }
        reap(
            &records,
            Path::new("/proc"),
            std::process::id(),
            &real_kill,
            TERM_WAIT,
        );
        if let Err(e) = save(&path, &[]) {
            tracing::warn!(error = %e, "could not clear the child record file");
        }
    }
    #[cfg(not(all(unix, target_os = "linux")))]
    let _ = app_data;
}

/// Record a freshly spawned child (Linux only; best effort).
pub fn record_child(app_data_file: &Path, role: &str, pid: u32, pgid: Option<i32>) {
    #[cfg(target_os = "linux")]
    if let Some(rec) = capture(role, pid, pgid, Path::new("/proc"))
        && let Err(e) = add(app_data_file, rec)
    {
        tracing::warn!(error = %e, "could not record the {role} child");
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (app_data_file, role, pid, pgid);
}

#[cfg(test)]
mod tests {
    use super::*;

    const STAT: &str = "123 (we ird) name) S 77 123 123 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 5 0 987654 1000 10 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0";

    #[test]
    fn parses_stat_with_parens_in_comm() {
        assert_eq!(parse_start_time(STAT), Some(987_654));
        assert_eq!(parse_ppid(STAT), Some(77));
        assert_eq!(parse_start_time("garbage"), None);
        assert_eq!(parse_ppid("1 (x) S"), None);
    }

    #[cfg(unix)]
    fn fake(root: &Path, pid: u32, ppid: u32, start: u64, exe: &str) {
        let d = root.join(pid.to_string());
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(
            d.join("stat"),
            format!("{pid} (x y) S {ppid} 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 {start} 0 0 0"),
        )
        .unwrap();
        let _ = std::fs::remove_file(d.join("exe"));
        std::os::unix::fs::symlink(exe, d.join("exe")).unwrap();
    }

    fn rec(pid: u32, pgid: Option<i32>, start: u64, exe: &str) -> ChildRecord {
        ChildRecord {
            role: "bridge".into(),
            pid,
            pgid,
            start_time: start,
            exe: exe.into(),
        }
    }

    #[test]
    fn records_roundtrip_add_remove() {
        let dir = tempfile::tempdir().unwrap();
        let p = file_path(dir.path());
        assert!(load(&p).is_empty());
        add(&p, rec(5, Some(5), 1, "/a")).unwrap();
        add(&p, rec(6, None, 2, "/b")).unwrap();
        assert_eq!(load(&p).len(), 2);
        remove(&p, 5).unwrap();
        assert_eq!(load(&p), vec![rec(6, None, 2, "/b")]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&p).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[cfg(unix)]
    #[test]
    fn reap_matches_only_identical_process() {
        let root = tempfile::tempdir().unwrap();
        fake(root.path(), 10, 1, 500, "/usr/bin/wa-bridge");
        fake(root.path(), 11, 1, 500, "/usr/bin/wa-bridge");
        fake(root.path(), 12, 1, 500, "/usr/bin/wa-bridge");
        fake(root.path(), 13, 99, 500, "/usr/bin/wa-bridge");
        fake(root.path(), 99, 1, 1, "/usr/bin/wa-desk");
        let calls = std::cell::RefCell::new(Vec::new());
        let kill = |t: i32, g: bool, f: bool| {
            calls.borrow_mut().push((t, g, f));
        };
        let recs = vec![
            rec(10, Some(10), 500, "/usr/bin/wa-bridge"), // match, group
            rec(11, None, 501, "/usr/bin/wa-bridge"),     // start mismatch
            rec(12, None, 500, "/usr/bin/other"),         // exe mismatch
            rec(13, None, 500, "/usr/bin/wa-bridge"),     // owned by other wa-desk
            rec(14, None, 500, "/usr/bin/wa-bridge"),     // gone
        ];
        let out = reap(&recs, root.path(), 4242, &kill, Duration::from_millis(100));
        assert_eq!(out, vec!["bridge"]);
        // Fake process never exits: SIGTERM then SIGKILL, both to the group.
        assert_eq!(*calls.borrow(), vec![(10, true, false), (10, true, true)]);
    }

    #[cfg(target_os = "linux")]
    fn spawn_sleep() -> std::process::Child {
        use std::os::unix::process::CommandExt;
        std::process::Command::new("sleep")
            .arg("30")
            .process_group(0)
            .spawn()
            .unwrap()
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reaps_a_real_process() {
        let mut child = spawn_sleep();
        let pid = child.id();
        let r = capture("mcp", pid, Some(pid as i32), Path::new("/proc")).unwrap();
        // The child is ours, so it stays a zombie in /proc until waited on.
        let kill = real_kill;
        let h = std::thread::spawn({
            let r = r.clone();
            move || {
                reap(
                    &[r],
                    Path::new("/proc"),
                    std::process::id(),
                    &kill,
                    Duration::from_secs(3),
                )
            }
        });
        // Reap the zombie so /proc/<pid> disappears.
        let _ = child.wait();
        let out = h.join().unwrap();
        assert_eq!(out, vec!["mcp"]);
        assert!(!is_same_process(&r, Path::new("/proc")));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn does_not_kill_on_start_time_mismatch() {
        let mut child = spawn_sleep();
        let pid = child.id();
        let mut r = capture("mcp", pid, Some(pid as i32), Path::new("/proc")).unwrap();
        r.start_time += 1;
        let out = reap(
            &[r],
            Path::new("/proc"),
            std::process::id(),
            &real_kill,
            Duration::from_millis(100),
        );
        assert!(out.is_empty());
        assert!(child.try_wait().unwrap().is_none(), "still running");
        let _ = child.kill();
        let _ = child.wait();
    }
}
