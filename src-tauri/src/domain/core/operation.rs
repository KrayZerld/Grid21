use super::error::{GridError, GridResult};
use duckdb::{Connection, InterruptHandle};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, MutexGuard,
};
use uuid::Uuid;

// One managed registry per workspace. Cancellation and sealing share the same lock.
#[derive(Default, Clone)]
pub struct OperationRegistry(Arc<Mutex<Option<Running>>>);

struct Running {
    id: String,
    cancelled: Arc<AtomicBool>,
    handle: Option<Arc<InterruptHandle>>,
    sealed: bool,
}

pub struct OperationGuard {
    registry: OperationRegistry,
    id: String,
    cancelled: Arc<AtomicBool>,
}

impl OperationRegistry {
    fn slot(&self) -> MutexGuard<'_, Option<Running>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn register(&self, operation_id: Option<String>) -> GridResult<OperationGuard> {
        let mut slot = self.slot();
        if slot.is_some() {
            return Err(GridError::Conflict(
                "已有重型数据处理任务正在执行，请等待完成或先取消".into(),
            ));
        }
        let id = operation_id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let cancelled = Arc::new(AtomicBool::new(false));
        *slot = Some(Running {
            id: id.clone(),
            cancelled: cancelled.clone(),
            handle: None,
            sealed: false,
        });
        Ok(OperationGuard {
            registry: self.clone(),
            id,
            cancelled,
        })
    }
    pub fn cancel(&self, id: &str) -> bool {
        let mut slot = self.slot();
        let Some(task) = slot.as_mut().filter(|t| t.id == id && !t.sealed) else {
            return false;
        };
        task.cancelled.store(true, Ordering::Release);
        if let Some(handle) = task.handle.take() {
            handle.interrupt();
        }
        true
    }
}

impl OperationGuard {
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn check(&self) -> GridResult<()> {
        if self.cancelled.load(Ordering::Acquire) {
            Err(GridError::QueryInterrupted)
        } else {
            Ok(())
        }
    }
    /// Attach only a dedicated worker connection. Never interrupt the workspace connection.
    pub fn run_query<T>(
        &self,
        conn: &Connection,
        f: impl FnOnce() -> GridResult<T>,
    ) -> GridResult<T> {
        {
            let mut slot = self.registry.slot();
            self.check()?;
            let task = slot.as_mut().expect("registered guard");
            if task.sealed || task.handle.is_some() {
                return Err(GridError::Internal("任务已封存或正在执行查询".into()));
            }
            task.handle = Some(conn.interrupt_handle());
        }
        let result = f();
        self.registry
            .slot()
            .as_mut()
            .expect("registered guard")
            .handle = None;
        self.check()?;
        result
    }
    pub fn seal_for_commit(&self) -> GridResult<()> {
        let mut slot = self.registry.slot();
        self.check()?;
        let task = slot.as_mut().expect("registered guard");
        task.sealed = true;
        task.handle = None;
        Ok(())
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        *self.registry.slot() = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gate_cancel_and_seal() {
        let registry = OperationRegistry::default();
        let guard = registry.register(Some("a".into())).unwrap();
        assert!(matches!(
            registry.register(None),
            Err(GridError::Conflict(_))
        ));
        assert!(!registry.cancel("b"));
        assert!(registry.cancel("a"));
        assert!(matches!(
            guard.seal_for_commit(),
            Err(GridError::QueryInterrupted)
        ));
        assert!(registry.register(None).is_err());
        drop(guard);
        let guard = registry.register(None).unwrap();
        guard.seal_for_commit().unwrap();
        assert!(!registry.cancel(guard.id()));
        guard.check().unwrap();
    }
    #[test]
    fn simultaneous_registration_has_one_winner() {
        let registry = OperationRegistry::default();
        let barrier = std::sync::Barrier::new(4);
        std::thread::scope(|scope| {
            let threads: Vec<_> = (0..4)
                .map(|_| {
                    scope.spawn(|| {
                        barrier.wait();
                        let attempt = registry.register(None);
                        barrier.wait();
                        attempt.is_ok()
                    })
                })
                .collect();
            assert_eq!(
                threads
                    .into_iter()
                    .map(|t| t.join().unwrap())
                    .filter(|ok| *ok)
                    .count(),
                1
            );
        });
        assert!(registry.register(None).is_ok());
    }

    #[test]
    fn interrupt_persists_between_queries() {
        let registry = OperationRegistry::default();
        let guard = registry.register(None).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        let result = guard.run_query(&conn, || {
            assert!(registry.cancel(guard.id()));
            Ok(())
        });
        assert!(matches!(result, Err(GridError::QueryInterrupted)));
        assert!(matches!(
            guard.run_query(&conn, || Ok(())),
            Err(GridError::QueryInterrupted)
        ));
    }
}
