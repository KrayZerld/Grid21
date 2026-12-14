mod cells;
mod columns;
mod rows;
mod search_replace;

use serde::{Deserialize, Serialize};

pub use cells::{clear_column_range, edit_cells, redo, undo};
pub use columns::{
    add_column, cast_column_apply, cast_column_preview, drop_column, rename_column, reorder_columns,
};
pub use rows::{delete_rows, paste_tsv};
pub use search_replace::{find_matches, replace_all};

use crate::domain::core::types::SheetMeta;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellEditInput {
    pub view_row: u64,
    pub col_id: String,
    pub value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellEditResult {
    pub revision: u64,
    pub sheet: SheetMeta,
    pub resolved_values: Vec<Option<String>>,
    pub formula_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearRangeResult {
    pub sheet: SheetMeta,
    pub cleared_rows: u64,
    pub used_vectorized_sql: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastPreviewResponse {
    pub total_non_null: u64,
    pub invalid_count: u64,
    pub invalid_samples: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindMatch {
    pub view_row: u64,
    pub col_index: usize,
    pub col_id: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceResult {
    pub sheet: SheetMeta,
    pub replaced_count: u64,
}
