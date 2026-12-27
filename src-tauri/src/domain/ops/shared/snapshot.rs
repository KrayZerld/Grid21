use crate::domain::core::{
    error::{GridError, GridResult},
    types::SheetMeta,
    workspace::{WorkspaceInner, WorkspaceManager},
};
use duckdb::Connection;

pub struct Snapshot {
    pub conn: Connection,
    pub sheets: Vec<SheetMeta>,
    revisions: Vec<(String, u64)>,
}

impl Snapshot {
    pub fn capture(
        ws: &WorkspaceManager,
        ids: &[&str],
        block_view_for: Option<&str>,
    ) -> GridResult<Self> {
        let mut inner = ws
            .inner
            .lock()
            .map_err(|e| GridError::Internal(e.to_string()))?;
        let mut sheets = Vec::with_capacity(ids.len());
        let mut revisions = Vec::with_capacity(ids.len());
        for &id in ids {
            let meta = inner
                .sheets
                .iter()
                .find(|s| s.sheet_id == id)
                .ok_or_else(|| GridError::SheetNotFound(id.into()))?;
            if let Some(op) = block_view_for {
                WorkspaceManager::ensure_no_active_view(meta, op)?;
            }
            sheets.push(meta.clone());
        }
        for &id in ids {
            WorkspaceManager::flush_sheet_inner(&mut inner, id)?;
            revisions.push((id.to_owned(), inner.sheet_revision(id)));
        }
        Ok(Self {
            conn: inner.conn.try_clone()?,
            sheets,
            revisions,
        })
    }

    /// Keep the workspace locked from verification through publication.
    pub fn verify(&self, inner: &WorkspaceInner) -> GridResult<()> {
        for (id, rev) in &self.revisions {
            inner
                .verify_revision(id, *rev)
                .map_err(|_| GridError::Conflict("源表在计算期间已被修改或关闭，请重试".into()))?;
        }
        Ok(())
    }
}
