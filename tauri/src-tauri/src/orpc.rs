//! oRPC over Tauri's own IPC, the host side.
//!
//! This is the Rust half of the `orpc-tauri` package in `../orpc-tauri`, and it
//! implements the same wire: one command that answers once, one event channel
//! that only pushes, and two id namespaces so a call and a push can never be
//! confused.
//!
//!   call        invoke("orpc", { id: "c-1", path: ["greet"], input }) -> one answer
//!   stream      that answer may be { ok: true, stream: "s-1" } instead of a value
//!   frames      event "orpc:stream" { stream: "s-1", seq, frame } until { kind: "end" }
//!   cancel      invoke("orpc_cancel", { stream: "s-1" })
//!
//! A call id (`c-…`) never appears in an event payload and a stream id (`s-…`)
//! never appears in a command's return value; that is the rule the TypeScript
//! side enforces on receipt and this side enforces on send.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

/// The command a call travels on.
pub const CALL_COMMAND: &str = "orpc";
/// The command that stops a stream the page has given up on.
pub const CANCEL_COMMAND: &str = "orpc_cancel";
/// The event a stream's frames travel on.
pub const STREAM_EVENT: &str = "orpc:stream";

/// What the page sends for one call.
#[derive(Debug, Clone, Deserialize)]
pub struct CallRequest {
    pub id: String,
    pub path: Vec<String>,
    pub input: Value,
}

/// One error, in the shape both sides carry.
#[derive(Debug, Clone)]
pub struct WireError {
    pub code: String,
    pub message: String,
}

impl WireError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    fn to_json(&self) -> Value {
        json!({ "code": self.code, "message": self.message })
    }
}

/// What one procedure returns.
pub type ProcedureResult = Result<Value, WireError>;

/// An ordinary procedure: input in, value out.
pub type Procedure = Arc<dyn Fn(&Value) -> ProcedureResult + Send + Sync>;

/// A streaming procedure: input in, frames out through the sink.
pub type StreamProcedure = Arc<dyn Fn(&Value, FrameSink) -> ProcedureResult + Send + Sync>;

/// The write end of one stream.
///
/// Every frame goes out as an event carrying the stream's id and a sequence
/// number that only this sink increments, so the page can see a gap rather than
/// a reordering. The sink stops writing the moment the page cancels.
#[derive(Clone)]
pub struct FrameSink {
    app: AppHandle,
    stream: String,
    seq: Arc<AtomicU64>,
    cancelled: Arc<AtomicBool>,
}

impl FrameSink {
    fn emit(&self, frame: Value) {
        if self.cancelled.load(Ordering::Relaxed) {
            return;
        }
        let seq = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let payload = json!({ "stream": self.stream, "seq": seq, "frame": frame });
        let _ = self.app.emit(STREAM_EVENT, payload);
    }

    /// One value of the stream.
    pub fn value(&self, value: Value) {
        self.emit(json!({ "kind": "value", "value": value }));
    }

    /// The stream failed after it started; the page rejects with this.
    pub fn error(&self, error: WireError) {
        self.emit(json!({ "kind": "error", "error": error.to_json() }));
    }

    /// The stream finished normally.
    pub fn end(&self) {
        self.emit(json!({ "kind": "end" }));
    }

    /// The stream's id, for a handler that wants to name it in a log line.
    pub fn stream_id(&self) -> &str {
        &self.stream
    }

    /// True once the page has given up on this stream.
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }
}

/// The procedures the page may call, by dotted path.
#[derive(Default)]
pub struct Router {
    procedures: HashMap<String, Procedure>,
    streams: HashMap<String, StreamProcedure>,
}

impl Router {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a procedure that answers with one value.
    pub fn procedure(
        mut self,
        path: &str,
        handler: impl Fn(&Value) -> ProcedureResult + Send + Sync + 'static,
    ) -> Self {
        self.procedures.insert(path.to_string(), Arc::new(handler));
        self
    }

    /// Adds a procedure that answers with a stream of values.
    pub fn stream(
        mut self,
        path: &str,
        handler: impl Fn(&Value, FrameSink) -> ProcedureResult + Send + Sync + 'static,
    ) -> Self {
        self.streams.insert(path.to_string(), Arc::new(handler));
        self
    }
}

/// The router plus the streams that are still running, which is what the
/// commands need to hold.
pub struct OrpcState {
    router: Router,
    streams: Mutex<HashMap<String, Arc<AtomicBool>>>,
    next_stream: AtomicU64,
    ready: AtomicBool,
}

impl OrpcState {
    pub fn new(router: Router) -> Self {
        Self {
            router,
            streams: Mutex::new(HashMap::new()),
            next_stream: AtomicU64::new(0),
            ready: AtomicBool::new(false),
        }
    }

    /// The page has attached its listeners: anything held back for it (a file
    /// named on the command line, for instance) may be pushed now.
    pub fn mark_ready(&self) {
        self.ready.store(true, Ordering::Relaxed);
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::Relaxed)
    }

    fn cancel(&self, stream: &str) {
        if let Some(flag) = self.streams.lock().unwrap().remove(stream) {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

/// The command a call travels on.
///
/// It answers exactly once and always with the id it was given: the page refuses
/// an answer for any other id, so a host that mixed two calls up would be caught
/// rather than believed.
#[tauri::command]
pub fn orpc(
    app: AppHandle,
    state: State<'_, OrpcState>,
    id: String,
    path: Vec<String>,
    input: Value,
) -> Value {
    let name = path.join(".");
    let request = CallRequest { id: id.clone(), path, input };

    if let Some(procedure) = state.router.procedures.get(&name) {
        return match procedure(&request.input) {
            Ok(value) => json!({ "id": id, "ok": true, "value": value }),
            Err(error) => json!({ "id": id, "ok": false, "error": error.to_json() }),
        };
    }

    if let Some(stream) = state.router.streams.get(&name) {
        let n = state.next_stream.fetch_add(1, Ordering::Relaxed) + 1;
        let stream_id = format!("s-{n}");
        let cancelled = Arc::new(AtomicBool::new(false));
        state
            .streams
            .lock()
            .unwrap()
            .insert(stream_id.clone(), Arc::clone(&cancelled));

        let sink = FrameSink {
            app,
            stream: stream_id.clone(),
            seq: Arc::new(AtomicU64::new(0)),
            cancelled,
        };

        // The handler runs off the command's thread, so the command can answer
        // with the stream id at once and the frames follow on the event channel.
        // A handler that fails before it emits anything sends an error frame,
        // which is where a stream's failure belongs; the command itself succeeded
        // in opening the stream.
        let input = request.input;
        std::thread::spawn(move || {
            if let Err(error) = stream(&input, sink.clone()) {
                sink.error(error);
            }
        });

        json!({ "id": id, "ok": true, "stream": stream_id })
    } else {
        json!({
            "id": id,
            "ok": false,
            "error": WireError::new("NOT_FOUND", format!("no procedure {name}")).to_json(),
        })
    }
}

/// The page has attached its listeners.
///
/// Separate from the contract because it is not a call: it answers nothing the
/// page uses, it only marks a moment. The Rust side pushes what it was holding
/// back (a file named on the command line) once this has arrived, which is what
/// keeps a push from being sent into a page that is not listening yet.
#[tauri::command]
pub fn page_ready(state: State<'_, OrpcState>) {
    state.mark_ready();
}

/// Stops a stream the page has walked away from.
#[tauri::command]
pub fn orpc_cancel(state: State<'_, OrpcState>, stream: String) {
    state.cancel(&stream);
}
