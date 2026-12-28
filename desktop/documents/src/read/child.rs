//! Reads a document in a process of its own: the app starts itself a second time, hands the bytes of the file over, and gets the
//! text back page by page.
//!
//! Every library for these formats can be brought down by some file: it unpacks to gigabytes, or draws a page that never ends.
//! That cannot be stopped inside the app, because Rust ends the whole process when the memory is used up. The second process
//! limits itself before it looks at the first byte of the file, so nothing depends on the moment in which the app would do it.
//! It never opens a file itself, and it cannot start another process.

use super::{Kind, Limits, Problem, Text};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::{Duration, Instant};

/// With this word, the app only reads a document. `main` has to look for it before it does anything else.
const WORD: &str = "--read-document";

#[derive(Serialize, Deserialize)]
struct Order {
    kind: Kind,
    limits: Limits,
    memory: usize,
    seconds: u32,
}

/// One line of the answer.
#[derive(Serialize, Deserialize)]
enum Message {
    Part(String),
    End { cut: bool, parts: usize, unreadable: Vec<usize>, old_hindi: bool },
    Problem(Problem),
}

/// How a second process may behave. The values are configuration.
#[derive(Debug, Clone, Copy)]
pub struct Leash {
    pub memory: usize,
    pub time: Duration,
}

impl Default for Leash {
    fn default() -> Self {
        Self { memory: 512 << 20, time: Duration::from_secs(15) }
    }
}

/// The first line of `main`: `if let Some(code) = child::serve() { std::process::exit(code) }`.
pub fn serve() -> Option<i32> {
    (std::env::args_os().nth(1)?.to_str()? == WORD).then_some(())?;
    // The main thread of a Windows program has only one megabyte for calls inside calls. This only sets addresses aside.
    let work = std::thread::Builder::new().stack_size(64 << 20).spawn(answer).ok()?;
    Some(work.join().map_or(3, |done| if done.is_some() { 0 } else { 2 }))
}

fn answer() -> Option<()> {
    let mut input = BufReader::new(std::io::stdin().lock());
    let mut line = String::new();
    input.by_ref().take(4096).read_line(&mut line).ok()?;
    let order: Order = serde_json::from_str(&line).ok()?;
    limit_myself(&order)?;
    let mut bytes = Vec::new();
    input.read_to_end(&mut bytes).ok()?;
    let say = |message: &Message| {
        let mut out = std::io::stdout().lock();
        serde_json::to_writer(&mut out, message).ok()?;
        out.write_all(b"\n").ok()?;
        out.flush().ok()
    };
    let result = super::read(order.kind, bytes, order.limits, &mut |part| {
        say(&Message::Part(part.to_owned()));
    });
    say(&match result {
        Ok(text) => {
            Message::End { cut: text.cut, parts: text.parts, unreadable: text.unreadable, old_hindi: text.old_hindi }
        }
        Err(problem) => Message::Problem(problem),
    })
}

/// What went wrong, for the result of the action.
#[derive(Debug, PartialEq, Eq)]
pub enum Failed {
    Problem(Problem),
    /// The reader broke down or was stopped, and not even one page came.
    Broken,
}

/// Reads a document. This waits, so it belongs on a thread of its own.
pub fn read(program: &Path, kind: Kind, bytes: Vec<u8>, limits: Limits, leash: Leash) -> Result<Text, Failed> {
    let order =
        Order { kind, limits, memory: leash.memory, seconds: u32::try_from(leash.time.as_secs()).unwrap_or(u32::MAX) };
    let mut command = Command::new(program);
    command.arg(WORD).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows::Win32::System::Threading::{BELOW_NORMAL_PRIORITY_CLASS, CREATE_NO_WINDOW};
        // The voice comes first.
        command.creation_flags((CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS).0);
    }
    let mut child = command.spawn().map_err(|_| Failed::Broken)?;
    let (Some(mut input), Some(output)) = (child.stdin.take(), child.stdout.take()) else { return Err(Failed::Broken) };
    // Both directions at the same time: a pipe only holds a few kilobytes, and each side would wait for the other.
    std::thread::spawn(move || {
        // If the reader ends early, this fails, and that is fine.
        let _ = serde_json::to_vec(&order).map(|head| {
            input.write_all(&head).and_then(|()| input.write_all(b"\n")).and_then(|()| input.write_all(&bytes))
        });
    });
    let (send, receive) = channel();
    let longest = limits.words as u64 * 200;
    std::thread::spawn(move || {
        for line in BufReader::new(output.take(longest)).lines() {
            let Some(message) = line.ok().and_then(|l| serde_json::from_str::<Message>(&l).ok()) else { break };
            if send.send(message).is_err() {
                break;
            }
        }
    });
    let end = Instant::now() + leash.time;
    let mut all = Text::default();
    let result = loop {
        match receive.recv_timeout(end.saturating_duration_since(Instant::now())) {
            Ok(Message::Part(part)) => all.text += &part,
            Ok(Message::End { cut, parts, unreadable, old_hindi }) => {
                break Ok(Text { text: std::mem::take(&mut all.text), cut, parts, unreadable, old_hindi });
            }
            Ok(Message::Problem(problem)) => break Err(Failed::Problem(problem)),
            // What came before the reader broke down or ran out of time is still worth something.
            Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) if all.text.is_empty() => {
                break Err(Failed::Broken);
            }
            Err(_) => break Ok(Text { text: std::mem::take(&mut all.text), cut: true, ..Text::default() }),
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    result
}

/// Puts this process into a job of its own, which ends it as soon as it wants too much. A normal account may do that. If it does
/// not work, nothing is read.
#[cfg(windows)]
fn limit_myself(order: &Order) -> Option<()> {
    use windows::Win32::System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SEM_NOGPFAULTERRORBOX, SetErrorMode};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
        JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_PROCESS_MEMORY, JOB_OBJECT_LIMIT_PROCESS_TIME,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows::Win32::System::Threading::GetCurrentProcess;
    use windows::core::PCWSTR;

    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY
        | JOB_OBJECT_LIMIT_PROCESS_TIME
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    // In steps of a tenth of a microsecond, and only the time in which it really calculates. The app itself looks at the clock.
    limits.BasicLimitInformation.PerProcessUserTimeLimit = i64::from(order.seconds) * 10_000_000;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    limits.ProcessMemoryLimit = order.memory;
    let size = u32::try_from(size_of_val(&limits)).ok()?;
    // SAFETY: `limits` is the structure that belongs to this kind of information, and it lives until the call is over. The job
    // stays open on purpose until this process ends.
    unsafe {
        // No window of Windows about a program that has stopped working.
        SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
        let job = CreateJobObjectW(None, PCWSTR::null()).ok()?;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size).ok()?;
        AssignProcessToJobObject(job, GetCurrentProcess()).ok()
    }
}

/// For trying it on Linux, start it with `ulimit -v` and `ulimit -t`.
#[cfg(not(windows))]
fn limit_myself(order: &Order) -> Option<()> {
    (order.memory > 0 && order.seconds > 0).then_some(())
}
